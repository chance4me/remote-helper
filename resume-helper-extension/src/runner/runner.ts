/**
 * The runner: takes resume tasks from the server queue and runs them in DeepSeek chat.
 * One task at a time. Server decides fix round / retry / PDF; the runner only chats and prints.
 */
import { holdAwake } from '../common/keep-awake';
import { AppError, toErrorInfo, type ErrorCode, type TaskStatus } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import type { RunnerEvent, RunnerStatus } from '../common/messages';
import { getRunnerId, getSettings, type Settings } from '../common/settings';
import { BUSY_RETRIES, BUSY_WAIT_MS } from '../deepseek/config';
import { runChat, type Step } from '../deepseek/machine';
import type { AgentHub } from './agent-hub';
import { deepseekHealth, noteDeepseek } from '../deepseek/health';
import { bringToFront, withDeepSeek } from '../deepseek/lock';
import { countPdfPages } from 'resume-helper-shared/render/pdf';
import { base64ToBytes } from '../common/resume-files';
import { printHtmlToPdf } from './pdf';
import { drawnWhile, ensureRunnerTab, getRunnerTab, showRunnerWindow } from './window';

interface ClaimedTask {
  id: string;
  prompt: string;
  attempt: number;
  maxAttempts: number;
  timeoutMs: number;
  title: string;
  company: string;
  profileName: string;
}

type AnswerNext =
  | { next: 'pdf'; html: string }
  | { next: 'fix'; prompt: string }
  | { next: 'retry'; attempt: number }
  | { next: 'stop'; status: TaskStatus; error?: { code: ErrorCode; message: string } };

const NOTIFY_ID = 'deepseek-needs-you';

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AppError('ABORTED'));
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new AppError('ABORTED'));
    }, { once: true });
  });
}

export class Runner {
  private busy = false;
  /** Set after 3 failed tasks in a row; cleared by "Run queue now" (kick). */
  private paused = false;
  private abort: AbortController | null = null;
  private outbox: RunnerEvent[] = [];
  private registeredToken: string | null = null;
  private status: RunnerStatus = {
    enabled: true,
    loggedIn: false,
    phase: 'idle',
    deepseek: 'unknown',
    task: null,
    step: '',
    message: '',
    lastError: null,
    events: [],
    windowOpen: false
  };

  constructor(private readonly hub: AgentHub) {}

  async getStatus(): Promise<RunnerStatus> {
    const s = await getSettings();
    // always on: this Chrome's DeepSeek makes the resumes of the jobs queued on this computer
    this.status.enabled = true;
    this.status.loggedIn = !!s.token;
    if (!s.token) this.status.phase = 'logged_out';
    this.status.windowOpen = !!(await getRunnerTab());
    return { ...this.status, events: [...this.status.events] };
  }

  resetRegistration(): void {
    this.registeredToken = null;
  }

  stopCurrent(): void {
    this.abort?.abort();
  }

  private log(step: Step | string, message: string) {
    const e = { at: Date.now(), step: String(step).slice(0, 40), message: message.slice(0, 1000) };
    this.outbox.push(e);
    if (this.outbox.length > 150) this.outbox.splice(0, this.outbox.length - 150);
    this.status.events = [...this.status.events, e].slice(-80);
    this.status.step = e.step;
    this.status.message = e.message;
  }

  private takeEvents(): RunnerEvent[] {
    const list = this.outbox;
    this.outbox = [];
    return list;
  }

  private async ensureRegistered(s: Settings): Promise<boolean> {
    if (!s.token) {
      this.status.phase = 'logged_out';
      return false;
    }
    if (this.registeredToken === s.token) return true;
    const runnerId = await getRunnerId();
    await apiCall('/runner/register', { body: { runnerId, name: `Chrome runner (${s.user?.email ?? 'unknown user'})` } });
    this.registeredToken = s.token;
    return true;
  }

  private async heartbeat(taskId: string | null, state: string) {
    try {
      const runnerId = await getRunnerId();
      // the dashboard alert value (deepseek/health.ts); 'unknown' leaves the server's value as it is
      const health = deepseekHealth();
      const deepseek = health === 'unknown' ? undefined : health;
      const res = await apiCall<{ cancel: boolean }>('/runner/heartbeat', {
        body: { runnerId, taskId, state, deepseek, events: taskId ? this.takeEvents() : [] },
        timeoutMs: 20_000
      });
      if (taskId && res.cancel) {
        this.log('cancel', 'The task was cancelled (dashboard or side panel).');
        this.abort?.abort();
      }
    } catch {
      // offline: the lease keeps the task safe; the next heartbeat retries
    }
  }

  private needHuman(kind: 'login' | 'captcha' | null) {
    if (kind) {
      this.status.deepseek = kind === 'login' ? 'need_login' : 'captcha';
      this.status.phase = 'waiting_human';
      void chrome.action.setBadgeText({ text: '!' });
      void chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
      void chrome.notifications.create(NOTIFY_ID, {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('/icon/128.png'),
        title: kind === 'login' ? 'DeepSeek: please log in' : 'DeepSeek: human check',
        message:
          kind === 'login'
            ? 'Log in inside the DeepSeek window. The resume task waits up to 10 minutes.'
            : 'Solve the check inside the DeepSeek window. The resume task waits up to 10 minutes.',
        requireInteraction: true,
        buttons: [{ title: 'Show DeepSeek window' }],
        priority: 2
      });
    } else {
      if (this.status.deepseek !== 'ok' && this.status.deepseek !== 'unknown') this.status.deepseek = 'ok';
      if (this.status.phase === 'waiting_human') this.status.phase = 'working';
      void chrome.action.setBadgeText({ text: '' });
      void chrome.notifications.clear(NOTIFY_ID);
    }
  }

  /** Take tasks until the queue is empty. Safe to call often: only one loop runs at a time. */
  async poll(reason: string): Promise<void> {
    if (reason === 'kick') this.paused = false;
    if (this.busy || this.paused) return;
    const s = await getSettings();
    this.status.enabled = true;
    this.busy = true;
    try {
      if (!(await this.ensureRegistered(s))) return;
      const runnerId = await getRunnerId();
      // A failed task never stops the queue: the server puts it back (behind the tasks not tried yet)
      // or marks it Failed after its last attempt, and we go on with the next one. At the end only
      // Failed tasks are left, to retry by hand. After failures we wait a little (DeepSeek may be busy).
      let failsInARow = 0;
      for (let i = 0; i < 500; i += 1) {
        const { task } = await apiCall<{ task: ClaimedTask | null }>('/runner/claim', { body: { runnerId } });
        if (!task) break;
        const ok = await this.work(task, runnerId);
        failsInARow = ok ? 0 : failsInARow + 1;
        const latest = await getSettings();
        if (!latest.token) break;
        if (failsInARow) {
          const waitMs = Math.min(5_000 * failsInARow, 60_000);
          this.log('wait', `${failsInARow} failure(s) in a row: going on with the queue in ${waitMs / 1000} s`);
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
      if (failsInARow) this.status.lastError = `Queue finished; the last ${failsInARow} task(s) failed (${this.status.lastError ?? 'unknown'}). Retry them from the Todo tab.`;
      this.status.phase = 'idle';
      await this.heartbeat(null, 'idle');
    } catch (err) {
      const info = toErrorInfo(err);
      this.status.lastError = `${info.code}: ${info.message}`;
      if (info.code === 'UNAUTHORIZED' || info.code === 'FORBIDDEN') {
        this.registeredToken = null;
        this.status.phase = info.code === 'UNAUTHORIZED' ? 'logged_out' : 'error';
      } else {
        this.status.phase = 'error';
      }
    } finally {
      this.busy = false;
    }
  }

  /** true = finished normally (or the server stopped it); false = the runner failed. */
  private async work(task: ClaimedTask, runnerId: string): Promise<boolean> {
    const settings = await getSettings();
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.status.task = { id: task.id, title: task.title, company: task.company, profileName: task.profileName, attempt: task.attempt, maxAttempts: task.maxAttempts };
    this.status.phase = 'working';
    this.status.lastError = null;
    this.status.events = [];
    this.log('claimed', `${task.title} @ ${task.company} (${task.profileName}), attempt ${task.attempt}/${task.maxAttempts}`);
    holdAwake('runner', true);
    const hb = setInterval(() => void this.heartbeat(task.id, 'running'), 15_000);

    let prompt = task.prompt;
    let sameChat = false;
    let busyTries = 0;
    try {
      for (;;) {
        try {
          const { rt, result } = await withDeepSeek(
            `resume: ${task.title}`,
            async () => {
              const rt = await ensureRunnerTab(this.hub, !sameChat);
              this.status.deepseek = this.status.deepseek === 'unknown' ? 'ok' : this.status.deepseek;
              await bringToFront(rt.tabId);
              // a covered DeepSeek window is not drawn: its answer would never show on the page
              const result = await drawnWhile(rt.tabId, () => runChat(this.hub.agentFor(rt.tabId), {
                prompt,
                sameChat,
                timeoutMs: task.timeoutMs,
                modes: { thinking: settings.thinking, search: false },
                signal,
                onStep: (step, message) => this.log(step, message),
                onNeedHuman: (kind) => {
                  noteDeepseek({ kind: 'human', need: kind });
                  this.needHuman(kind);
                }
              }));
              // the chat of this resume, for looking at it later (Todo -> log)
              const url = (await chrome.tabs.get(rt.tabId).catch(() => null))?.url ?? '';
              if (/\/a\/chat\/s\//.test(url)) this.log('chat', `DeepSeek chat: ${url}`);
              return { rt, result };
            },
            { signal, onWait: (h) => this.log('wait', `DeepSeek is busy (${h}): waiting for it`) }
          );
          this.status.deepseek = 'ok';
          noteDeepseek({ kind: 'ok' });
          this.log('answer', 'Sending the answer to the server for checking');
          const next = await apiCall<AnswerNext>(`/runner/tasks/${task.id}/answer`, {
            body: { runnerId, text: result.text, codeBlocks: result.codeBlocks, isFix: sameChat, format: settings.resumeFormat, durationMs: result.durationMs, events: this.takeEvents() },
            timeoutMs: 120_000
          });
          if (next.next === 'fix') {
            this.log('fix', 'No usable JSON: asking DeepSeek to fix it in the same chat');
            prompt = next.prompt;
            sameChat = true;
            continue;
          }
          if (next.next === 'retry') {
            this.log('retry', `Trying again in a new chat (attempt ${next.attempt})`);
            if (this.status.task) this.status.task.attempt = next.attempt;
            prompt = task.prompt;
            sameChat = false;
            continue;
          }
          if (next.next === 'pdf') {
            this.log('pdf', 'Printing the PDF');
            const pdfBase64 = await printHtmlToPdf(rt.windowId, next.html);
            // only the page count goes to the server (it keeps the JSON; the PDF is made again when needed)
            const pageCount = countPdfPages(base64ToBytes(pdfBase64));
            if (pageCount < 1) throw new AppError('PRINT_FAILED', 'Chrome printed a PDF without pages.');
            this.log('upload', `PDF printed: ${pageCount} page(s). Saving on the server`);
            const saved = await this.uploadPdf(task.id, runnerId, pageCount);
            this.log('done', `Saved on the server: ${saved.status}${saved.warnings?.length ? ` (${saved.warnings.length} warning(s))` : ''}`);
            return true;
          }
          this.log('stopped', `Server: task is ${next.status}${next.error ? ` (${next.error.code}: ${next.error.message})` : ''}`);
          if (next.error) this.status.lastError = `${next.error.code}: ${next.error.message}`;
          return true;
        } catch (err) {
          const info = toErrorInfo(err);
          if (info.code === 'SERVER_BUSY' && busyTries < BUSY_RETRIES && !signal.aborted) {
            busyTries += 1;
            this.status.phase = 'busy_wait';
            this.log('busy', `DeepSeek is busy: waiting ${BUSY_WAIT_MS / 1000} s, then a new chat (${busyTries}/${BUSY_RETRIES})`);
            try {
              await sleepAbortable(BUSY_WAIT_MS, signal);
            } catch {
              // aborted while waiting -> handled below as ABORTED
            }
            this.status.phase = 'working';
            if (!signal.aborted) {
              prompt = task.prompt;
              sameChat = false;
              continue;
            }
          }
          const code: ErrorCode = signal.aborted ? 'ABORTED' : info.code;
          noteDeepseek({ kind: 'error', code });
          if (code === 'CONFLICT' || code === 'NOT_FOUND') {
            this.log('stopped', `The task is no longer ours: ${info.message}`);
            return true;
          }
          if (code === 'SERVER_OFFLINE') {
            this.log('error', 'The server is offline. The task goes back to the queue automatically when its lease ends.');
            this.status.lastError = `${code}: ${info.message}`;
            return false;
          }
          this.log('error', `${code}: ${info.message}`);
          this.status.lastError = `${code}: ${info.message}`;
          await apiCall(`/runner/tasks/${task.id}/fail`, { body: { runnerId, code, message: info.message, events: this.takeEvents() } }).catch(() => undefined);
          return code === 'ABORTED';
        }
      }
    } finally {
      clearInterval(hb);
      this.abort = null;
      this.status.task = null;
      this.needHuman(null);
      holdAwake('runner', false);
    }
  }

  private async uploadPdf(taskId: string, runnerId: string, pageCount: number) {
    let lastErr: unknown;
    for (let i = 0; i < 3; i += 1) {
      try {
        return await apiCall<{ status: string; warnings?: string[] }>(`/runner/tasks/${taskId}/pdf`, { body: { runnerId, pageCount }, timeoutMs: 60_000 });
      } catch (err) {
        lastErr = err;
        const info = toErrorInfo(err);
        if (info.code !== 'SERVER_OFFLINE' && info.code !== 'UNKNOWN') throw err;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    throw new AppError('UPLOAD_FAILED', toErrorInfo(lastErr).message);
  }

  showWindow(): Promise<void> {
    return showRunnerWindow();
  }
}
