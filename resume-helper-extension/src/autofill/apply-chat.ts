/**
 * APPLY CHAT: a second DeepSeek window (next to the resume runner window) used only for application
 * questions, so resume generation keeps running. One chat per job + profile, saved on the server
 * and reused: the first message is the context (job, company, applicant, resume, rules).
 */
import { AppError, extractJsonObject } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import { DS_URL } from '../deepseek/config';
import { noteDeepseek } from '../deepseek/health';
import { bringToFront, withDeepSeek } from '../deepseek/lock';
import { runChat, type Step } from '../deepseek/machine';
import type { AgentHub } from '../runner/agent-hub';
import { drawnWhile, getRunnerTab, isDeepSeekTab, keepShown } from '../runner/window';

const KEY = 'applyChatTab';
const CHAT_RE = /^https:\/\/chat\.deepseek\.com\/a\/chat\/s\/[\w-]+/;
/**
 * DeepSeek page problems a fresh page fixes: the connection dropped (the page reloaded, did not load, or loaded
 * without its chat box), it stopped answering, or it showed its own "network error".
 */
const PAGE_PROBLEMS = new Set(['PAGE_RELOADED', 'SELECTOR_MISSING', 'INPUT_NOT_FOUND', 'INPUT_FAILED', 'SEND_FAILED', 'AGENT_NOT_READY', 'AGENT_NOT_RESPONDING', 'NAVIGATED', 'NO_RESPONSE_START', 'NETWORK']);
/** Tries per question (the DeepSeek tab is loaded again between them). */
const ASK_TRIES = 3;

export interface ChatTab {
  windowId: number;
  tabId: number;
}

export interface AskOptions {
  jobId: string;
  profileId: string;
  /** Built only when a new chat is needed. */
  context: () => Promise<string>;
  question: string;
  signal?: AbortSignal;
  onStep?: (text: string) => void;
  onNeedHuman?: (kind: 'login' | 'captcha' | null) => void;
}

export class ApplyChat {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private hub: AgentHub) {}

  /** One question at a time (one DeepSeek tab). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  async getTab(): Promise<ChatTab | null> {
    const stored = (await chrome.storage.local.get(KEY))[KEY] as ChatTab | undefined;
    if (!stored) return null;
    try {
      const tab = await chrome.tabs.get(stored.tabId);
      // after a Chrome restart the saved number may be another page's tab: only a DeepSeek page counts
      if (!isDeepSeekTab(tab)) throw new Error('not DeepSeek any more');
      let ct: ChatTab = { windowId: tab.windowId, tabId: stored.tabId };
      // made by an older version as a hidden tab of the resume window: moved into a window of its own
      const runner = await getRunnerTab();
      if (runner && runner.windowId === tab.windowId && runner.tabId !== tab.id) {
        const win = await chrome.windows.create({ tabId: stored.tabId, focused: false, type: 'normal', width: 560, height: 860, left: 600, top: 24 });
        if (win?.id !== undefined) {
          ct = { windowId: win.id, tabId: stored.tabId };
          await chrome.storage.local.set({ [KEY]: ct });
        }
      }
      return ct;
    } catch {
      await chrome.storage.local.remove(KEY);
      return null;
    }
  }

  private async ensureTab(): Promise<ChatTab> {
    const have = await this.getTab();
    if (have) return have;
    // its OWN window, next to the resume window and not focused. Never a hidden tab inside the resume window: Chrome
    // hardly runs a tab it does not show, and the two would keep switching each other away
    const win = await chrome.windows.create({ url: DS_URL, focused: false, type: 'normal', width: 560, height: 860, left: 600, top: 24 });
    const tabId = win?.tabs?.[0]?.id;
    if (!win?.id || tabId === undefined) throw new AppError('AGENT_NOT_READY', 'Could not open the DeepSeek window for form answers.');
    const ct: ChatTab = { windowId: win.id, tabId };
    await chrome.tabs.update(ct.tabId, { autoDiscardable: false }).catch(() => undefined);
    await chrome.storage.local.set({ [KEY]: ct });
    return ct;
  }

  /** Window to print PDFs in (the DeepSeek apply window, never the bidder's window). */
  async printWindow(): Promise<number> {
    return (await this.ensureTab()).windowId;
  }

  /** Bring the apply chat to the front (login / human check). */
  async show(): Promise<void> {
    const ct = await this.ensureTab();
    await chrome.windows.update(ct.windowId, { focused: true, state: 'normal' });
    await chrome.tabs.update(ct.tabId, { active: true });
  }

  private async goto(tabId: number, url: string, reload = false): Promise<string> {
    const tab = await chrome.tabs.get(tabId);
    const norm = (u: string) => u.replace(/\/+$/, '');
    if (!reload && norm(tab.url ?? '') === norm(url) && this.hub.has(tabId)) return tab.url ?? url;
    this.hub.forget(tabId);
    if (norm(tab.url ?? '') === norm(url)) await chrome.tabs.reload(tabId);
    else await chrome.tabs.update(tabId, { url });
    await this.hub.waitFor(tabId, 45_000);
    if (CHAT_RE.test(url)) await this.waitHistory(tabId);
    return (await chrome.tabs.get(tabId)).url ?? url;
  }

  /** A saved chat loads its old messages after the page: wait until they stop appearing (max 12 s). */
  private async waitHistory(tabId: number) {
    const agent = this.hub.agentFor(tabId);
    let last = -1;
    let stableSince = Date.now();
    const end = Date.now() + 12_000;
    while (Date.now() < end) {
      const s = await agent.inspect(0).catch(() => null);
      const n = s?.assistantCount ?? 0;
      if (n !== last) {
        last = n;
        stableSince = Date.now();
      } else if (n > 0 && Date.now() - stableSince > 1200) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  private async chat(tabId: number, prompt: string, sameChat: boolean, o: AskOptions) {
    const agent = this.hub.agentFor(tabId);
    const before = await agent.readAnswer(-1).catch(() => ({ text: '', codeBlocks: [] }));
    const latest = async () => {
      const last = await this.hub.agentFor(tabId).readAnswer(-1).catch(() => null);
      return last && last.text.trim() && last.text !== before.text ? { text: last.text, codeBlocks: last.codeBlocks, durationMs: 0, continues: 0 } : null;
    };
    try {
      return await this.runOnce(tabId, prompt, sameChat, o);
    } catch (e) {
      if (!(e instanceof AppError && e.code === 'EMPTY_ANSWER') || o.signal?.aborted) throw e;
      // 1) DeepSeek shows an answer but it was not matched to this question: take the LAST answer if it changed
      const seen = await latest();
      if (seen) {
        o.onStep?.('Read the latest DeepSeek answer directly');
        return seen;
      }
      // 2) the page did not show it (not painted / stuck): reload the chat and look again
      const url = (await chrome.tabs.get(tabId).catch(() => null))?.url ?? '';
      if (CHAT_RE.test(url)) {
        o.onStep?.('Empty answer: showing the DeepSeek window and reloading the chat to read it');
        const after = await drawnWhile(
          tabId,
          async () => {
            await this.goto(tabId, url, true);
            return latest();
          },
          true
        );
        if (after) return after;
      }
      // 3) ask once more, with the DeepSeek window in front
      o.onStep?.('Empty answer: asking again with the DeepSeek window in front');
      await bringToFront(tabId);
      return this.runOnce(tabId, prompt, CHAT_RE.test(url) || sameChat, o, true);
    }
  }

  private async runOnce(tabId: number, prompt: string, sameChat: boolean, o: AskOptions, force = false) {
    await bringToFront(tabId);
    // a covered DeepSeek window is not drawn: its answer never shows on the page (EMPTY_ANSWER)
    return drawnWhile(tabId, () => runChat(this.hub.agentFor(tabId), {
      prompt,
      sameChat,
      timeoutMs: 180_000,
      modes: { thinking: false, search: false },
      signal: o.signal,
      onStep: (s: Step, m: string) => {
        if (s === 'check_page' || s === 'streaming' || s === 'done') return;
        if (m) o.onStep?.(m);
      },
      onNeedHuman: (kind) => {
        noteDeepseek({ kind: 'human', need: kind });
        o.onNeedHuman?.(kind);
      }
    }), force);
  }

  /** Ask one batch of questions in this job's apply chat. Returns the JSON reply (or null). */
  ask(o: AskOptions): Promise<{ reply: Record<string, unknown> | null; text: string }> {
    return this.serial(() =>
      withDeepSeek(`autofill questions`, () => this.askNow(o), { signal: o.signal, onWait: (h) => o.onStep?.(`DeepSeek is busy (${h}): waiting for it…`) })
    ).then(
      (r) => {
        noteDeepseek({ kind: 'ok' }); // DeepSeek answered (dashboard alert ends)
        return r;
      },
      (e) => {
        if (!o.signal?.aborted && e instanceof AppError) noteDeepseek({ kind: 'error', code: e.code });
        throw e;
      }
    );
  }

  /** The current apply chat link of a job (for "open the DeepSeek chat"). */
  async chatUrl(jobId: string, profileId: string): Promise<string | null> {
    const { session } = await apiCall<{ session: { chatUrl: string } | null }>(`/apply/session?jobId=${jobId}&profileId=${profileId}`);
    return session?.chatUrl ?? null;
  }

  /**
   * A page problem (the connection dropped: "The DeepSeek page reloaded during the answer", "chat box not found")
   * loads the DeepSeek tab again and asks again, up to 3 times. Still failing: NETWORK, so Auto bid pauses the run
   * (and tries again by itself) instead of failing job after job.
   */
  private async askNow(o: AskOptions): Promise<{ reply: Record<string, unknown> | null; text: string }> {
    for (let tryNo = 1; ; tryNo++) {
      try {
        return await this.askOnce(o);
      } catch (e) {
        const code = e instanceof AppError ? e.code : '';
        if (!PAGE_PROBLEMS.has(code) || o.signal?.aborted) throw e;
        const why = (e as Error).message.replace(/\.$/, '');
        if (tryNo >= ASK_TRIES) throw new AppError('NETWORK', `DeepSeek failed ${ASK_TRIES} times in a row (${why}): the internet connection or proxy may be down`);
        o.onStep?.(`DeepSeek: ${why}. Loading DeepSeek again and asking again (try ${tryNo + 1} of ${ASK_TRIES})…`);
        await this.reloadTab();
      }
    }
  }

  /** The DeepSeek apply tab, loaded fresh after a page problem (a moment first: the connection may come back). */
  private async reloadTab() {
    const ct = await this.getTab();
    if (!ct) return;
    await new Promise((r) => setTimeout(r, 3000));
    this.hub.forget(ct.tabId);
    await chrome.tabs.reload(ct.tabId).catch(() => undefined);
    await this.hub.waitFor(ct.tabId, 45_000).catch(() => undefined);
  }

  private askOnce(o: AskOptions): Promise<{ reply: Record<string, unknown> | null; text: string }> {
    return (async () => {
      const ct = await this.ensureTab();
      await keepShown(ct.windowId); // a minimized window would leave DeepSeek hardly running
      const { session } = await apiCall<{ session: { chatUrl: string } | null }>(`/apply/session?jobId=${o.jobId}&profileId=${o.profileId}`);
      let ready = false;
      let res: { text: string; codeBlocks: string[] } | null = null;
      if (session?.chatUrl) {
        o.onStep?.('Opening this job’s apply chat');
        const landed = await this.goto(ct.tabId, session.chatUrl);
        ready = CHAT_RE.test(landed);
        if (!ready) o.onStep?.('The saved chat is gone: starting a new one');
      }
      /** A new apply chat: the job, company and applicant data with these questions in ONE message; its link is kept. */
      const newChat = async () => {
        const context = await o.context();
        if (!context.trim()) throw new AppError('CONFLICT', 'The apply chat was lost; press Autofill page again.');
        await this.goto(ct.tabId, DS_URL);
        // ONE message: the data and the first questions together (one DeepSeek round less per job)
        const together = `${context.replace(/\s*Now reply only with \{"ready": true\}\.\s*$/, '')}\n\nMy first questions:\n${o.question}`;
        const r = await this.chat(ct.tabId, together, false, o);
        let url = '';
        for (let i = 0; i < 30 && !CHAT_RE.test(url); i++) {
          url = (await chrome.tabs.get(ct.tabId)).url ?? '';
          if (!CHAT_RE.test(url)) await new Promise((w) => setTimeout(w, 500));
        }
        if (CHAT_RE.test(url)) {
          await apiCall('/apply/session', { method: 'PUT', body: { jobId: o.jobId, profileId: o.profileId, chatUrl: url.match(CHAT_RE)![0] } }).catch(() => undefined);
        }
        return r;
      };
      if (!ready) {
        o.onStep?.('New apply chat: sending the job, company and applicant data with the questions');
        res = await newChat();
      }
      if (!res) {
        o.onStep?.('Asking DeepSeek');
        try {
          res = await this.chat(ct.tabId, o.question, true, o);
        } catch (e) {
          // the job's chat gives no answer any more, even after its retries (a long chat over many steps: CrowdStrike,
          // 2026-12-07, "DeepSeek returned an empty answer" twice): the questions go to a NEW chat with all the data
          if (!(e instanceof AppError && e.code === 'EMPTY_ANSWER') || o.signal?.aborted) throw e;
          o.onStep?.('No answer in this job’s chat: starting a new apply chat with the data and the questions');
          res = await newChat();
        }
      }
      let reply = extractJsonObject([res.text, ...res.codeBlocks].join('\n'));
      if (!reply) {
        o.onStep?.('No JSON in the answer: asking again');
        res = await this.chat(ct.tabId, 'Reply again ONLY with the JSON object {"<id>": answer}, no other text.', true, o);
        reply = extractJsonObject([res.text, ...res.codeBlocks].join('\n'));
      }
      return { reply, text: res.text };
    })();
  }
}
