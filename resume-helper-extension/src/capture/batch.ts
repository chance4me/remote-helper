/**
 * Background job capture (no tab needed when possible) and batch import:
 * URLs -> capture each job politely -> save on the server -> queue resume tasks.
 */
import { AppError, LIMITS, isHiringCafeHost, isJobrightJobUrl, jobFromNextData, nextDataFromHtml, toErrorInfo, type CapturedJob, queueSummary, type QueueResult } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import type { BatchItem, BatchProgress, JobrightCaptureResult } from '../common/messages';
import { fetchSources, type Settings } from '../common/settings';
import { fetchHiringCafe, type HcIo } from './hiringcafe-fetch';

const PROGRESS_KEY = 'batchProgress';
const POLITE_DELAY_MS = 3000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitTabComplete(tabId: number, timeoutMs: number, site = 'Jobright'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new AppError('TAB_CLOSED', `The ${site} tab was closed.`);
    if (tab.status === 'complete') return;
    await sleep(400);
  }
  throw new AppError('TIMEOUT', `The ${site} page took too long to load.`);
}

async function sendToTab<T>(tabId: number, message: unknown, tries = 5, site = 'Jobright'): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i += 1) {
    try {
      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch (err) {
      lastErr = err;
      await sleep(800);
    }
  }
  throw new AppError('NOT_A_JOB_PAGE', `The ${site} page did not answer (${(lastErr as Error)?.message ?? 'no response'}). Reload the tab.`);
}

/** Capture one Jobright job URL: first by downloading the HTML, then with a background tab. */
export async function captureUrl(url: string): Promise<CapturedJob> {
  try {
    const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(20_000) });
    if (res.ok) {
      const job = jobFromNextData(nextDataFromHtml(await res.text()), url);
      if (job?.description) return job;
    }
  } catch {
    // fall back to a tab
  }
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitTabComplete(tab.id!, 45_000);
    await sleep(1500);
    const r = await sendToTab<JobrightCaptureResult>(tab.id!, { type: 'jobright-capture' });
    if (!r.ok) throw new AppError(r.code, r.message);
    return r.job;
  } finally {
    await chrome.tabs.remove(tab.id!).catch(() => undefined);
  }
}

/** Job links from a Jobright list page (opened in a background tab). */
async function expandListUrl(url: string): Promise<string[]> {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitTabComplete(tab.id!, 45_000);
    await sleep(2500);
    const r = await sendToTab<{ ok: boolean; urls: string[] }>(tab.id!, { type: 'jobright-links' });
    return r.urls ?? [];
  } finally {
    await chrome.tabs.remove(tab.id!).catch(() => undefined);
  }
}

/** Saved on the server. merged = the same job (its apply link) was saved from another board: only what it lacked was added. */
export async function saveCapturedJob(job: CapturedJob): Promise<{ id: string; title: string; company: string; merged?: boolean }> {
  const r = await apiCall<{ job: { id: string; title: string; company: string }; merged?: boolean }>('/jobs/capture', { body: job });
  return { ...r.job, merged: !!r.merged };
}

/** Results of several boards' fetches as one: the jobs saved added up; a problem only when every board had it. */
export function combineFetches(parts: Array<{ name: string; r: FetchResult }>): FetchResult {
  if (!parts.length) return { message: 'No job board is switched on.', saved: 0, problem: 'error' };
  if (parts.length === 1) return parts[0]!.r;
  const saved = parts.reduce((n, p) => n + p.r.saved, 0);
  const message = parts.map((p) => (p.r.message.startsWith(p.name) ? p.r.message : `${p.name}: ${p.r.message}`)).join(' ');
  const problems = parts.map((p) => p.r.problem);
  const problem = problems.every((x) => x === 'login') ? 'login' : problems.every((x) => x === 'busy') ? 'busy' : !saved && problems.every((x) => !!x) ? 'error' : undefined;
  return { message, saved, ...(problem ? { problem } : {}) };
}

export class BatchImporter {
  private stopRequested = false;
  private running = false;
  /** The window of a HiringCafe fetch that is open (brought to the front when its Cloudflare notification is clicked). */
  private fetchWindow: { windowId?: number; tabId: number } | null = null;

  constructor(private readonly onQueued: () => void) {}

  async getProgress(): Promise<BatchProgress | null> {
    return ((await chrome.storage.session.get(PROGRESS_KEY))[PROGRESS_KEY] as BatchProgress | undefined) ?? null;
  }

  private async save(p: BatchProgress) {
    await chrome.storage.session.set({ [PROGRESS_KEY]: p });
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    const p = await this.getProgress();
    if (p?.batchId) await apiCall('/tasks/cancel-batch', { body: { batchId: p.batchId } }).catch(() => undefined);
    if (p) await this.save({ ...p, running: false, message: 'Stopped.' });
  }

  /**
   * mode "batch": capture (max 50) and queue resumes for the profile.
   * mode "import": capture into the job pool only (max 200), skip jobs already saved unless refresh.
   */
  async start(
    urls: string[],
    profileId: string | null,
    opts: { mode?: 'batch' | 'import'; refresh?: boolean; skipUnknownCompany?: boolean; auto?: boolean } = {}
  ): Promise<void> {
    const mode = opts.mode ?? 'batch';
    if (this.running) throw new AppError('CONFLICT', 'An import or batch is already running. Stop it first.');
    if (mode === 'batch' && !profileId) throw new AppError('VALIDATION', 'Choose a profile first.');
    const limit = mode === 'batch' ? LIMITS.batchMax : 200;
    this.running = true;
    this.stopRequested = false;
    const progress: BatchProgress = {
      mode,
      running: true,
      profileId,
      skippedKnown: 0,
      skippedUnknown: 0,
      auto: !!opts.auto,
      startedAt: Date.now(),
      items: [],
      batchId: null,
      message: 'Reading the URLs…',
      duplicates: 0
    };
    try {
      // 1) expand list pages, dedupe, cap
      const jobUrls: string[] = [];
      for (const url of urls) {
        if (isJobrightJobUrl(url)) jobUrls.push(url);
        else {
          progress.message = `Reading job links from ${url}`;
          await this.save(progress);
          jobUrls.push(...(await expandListUrl(url).catch(() => [])));
        }
      }
      let unique = [...new Set(jobUrls)];
      if (mode === 'import' && !opts.refresh && unique.length) {
        const { known } = await apiCall<{ known: string[] }>('/jobs/known', { body: { urls: unique } });
        const knownSet = new Set(known);
        progress.skippedKnown = unique.filter((u) => knownSet.has(u)).length;
        unique = unique.filter((u) => !knownSet.has(u));
      }
      const overLimit = Math.max(0, unique.length - limit);
      progress.items = unique.slice(0, limit).map<BatchItem>((url) => ({ url, status: 'pending' }));
      progress.message =
        `Reading ${progress.items.length} job(s)` +
        (progress.skippedKnown ? `, ${progress.skippedKnown} already saved (skipped)` : '') +
        (overLimit ? `, ${overLimit} over the limit of ${limit}` : '');
      await this.save(progress);

      // 2) capture each job politely and save it on the server
      let failsInARow = 0;
      for (const item of progress.items) {
        if (this.stopRequested) break;
        item.status = 'capturing';
        await this.save(progress);
        try {
          const job = await captureUrl(item.url);
          failsInARow = 0;
          const info = job.companyInfo;
          if (mode === 'import' && opts.skipUnknownCompany && (!info?.foundedYear || info.employeeMin == null)) {
            Object.assign(item, { status: 'skipped', title: job.title, company: job.company, note: 'unknown company data (founded year or size)' });
            progress.skippedUnknown = (progress.skippedUnknown ?? 0) + 1;
          } else {
            const saved = await saveCapturedJob(job);
            if (saved.merged) Object.assign(item, { status: 'skipped', jobId: saved.id, title: saved.title, company: saved.company, note: 'the same job is saved already (from HiringCafe): what it lacked was added' });
            else Object.assign(item, { status: 'captured', jobId: saved.id, title: saved.title, company: saved.company });
          }
        } catch (err) {
          const info = toErrorInfo(err);
          Object.assign(item, { status: 'error', error: `${info.code}: ${info.message}` });
          failsInARow += 1;
        }
        await this.save(progress);
        if (failsInARow >= 3) {
          for (const rest of progress.items) if (rest.status === 'pending') rest.status = 'skipped';
          progress.message = 'Stopped after 3 failures in a row. Check that you are logged in to Jobright (the free account may have a daily limit).';
          progress.failStop = true;
          return;
        }
        await sleep(POLITE_DELAY_MS);
      }
      const captured = progress.items.filter((i) => i.jobId);
      const fresh = progress.items.filter((i) => i.status === 'captured').length;
      if (this.stopRequested) {
        progress.message = `Stopped. ${captured.length} job(s) saved.`;
        return;
      }
      if (mode === 'import') {
        const twins = captured.length - fresh;
        progress.message =
          `Done: ${fresh} new job(s) saved` +
          (twins ? `, ${twins} already saved from HiringCafe (completed)` : '') +
          (progress.skippedKnown ? `, ${progress.skippedKnown} already saved` : '') +
          (progress.skippedUnknown ? `, ${progress.skippedUnknown} skipped (unknown company data)` : '') +
          '.';
        return;
      }

      // 3) batch mode: queue resume tasks
      const jobIds = captured.map((i) => i.jobId!);
      if (!jobIds.length) {
        progress.message = 'No job could be captured.';
        return;
      }
      const r = await apiCall<QueueResult>('/tasks', { body: { profileId, jobIds } });
      progress.batchId = r.batchId ?? null;
      progress.duplicates = r.duplicates.length + (r.skipped?.length ?? 0);
      progress.message = `${queueSummary(r)}${r.created.length ? ' The runner works through them now.' : ''}`;
      this.onQueued();
    } catch (err) {
      const info = toErrorInfo(err);
      progress.message = `${info.code}: ${info.message}`;
    } finally {
      progress.running = false;
      await this.save(progress);
      this.running = false;
    }
  }

  /**
   * Collect "APPLY WITH AUTOFILL" job links from a Jobright tab (scrolls a list page; a job page = that one job).
   * No links: `cardsSeen` 0 = Jobright showed no jobs at all (logged out); more = every job shown is saved already.
   */
  private async linksFromTab(tabId: number, url: string, max: number, skipKnown: boolean): Promise<{ urls: string[]; note: string; cardsSeen: number }> {
    if (isJobrightJobUrl(url)) return { urls: [url], note: '', cardsSeen: 1 };
    const r = await sendToTab<{ ok: boolean; urls?: string[]; cardsSeen?: number; keptOut?: number; reason?: string; message?: string }>(tabId, {
      type: 'jobright-scroll-links',
      max,
      autofillOnly: true,
      mostRecent: true,
      skipKnown
    });
    if (!r.ok) throw new AppError('NOT_A_JOB_PAGE', r.message || 'Could not read the Jobright page.');
    const cardsSeen = r.cardsSeen ?? 0;
    if (!r.urls?.length) {
      const note =
        cardsSeen > 0
          ? `Jobright shows ${cardsSeen} job(s), but no new one with "APPLY WITH AUTOFILL" right now${r.keptOut ? ` (${r.keptOut} already saved)` : ''}.`
          : 'Jobright showed no jobs. Check that you are logged in to Jobright in this Chrome.';
      return { urls: [], note, cardsSeen };
    }
    const short = r.urls.length < max;
    const note =
      `Jobright list: ${cardsSeen} job(s) looked at, ${r.urls.length} new with "APPLY WITH AUTOFILL"` +
      (r.keptOut ? `, ${r.keptOut} already saved` : '') +
      (short ? ` — fewer than ${max}: ${r.reason === 'time limit' ? 'stopped after 6 minutes' : 'Jobright has no more jobs in this list'}` : '') +
      '.';
    return { urls: r.urls, note, cardsSeen };
  }

  private async saveIdle(message: string, auto = false) {
    await this.save({ mode: 'import', running: false, profileId: null, skippedKnown: 0, skippedUnknown: 0, auto, startedAt: Date.now(), items: [], batchId: null, message, duplicates: 0 });
  }

  /**
   * Fetch jobs in the background: open the Jobright source page in its own small window
   * (not focused), read the newest "APPLY WITH AUTOFILL" jobs, close the window, save only new ones.
   * Used by the "Fetch now" button and by the automatic timer. No Jobright tab needs to be open.
   */
  async fetchFromSource(url: string, max: number, opts: { skipUnknownCompany: boolean; refresh?: boolean; auto?: boolean }): Promise<string> {
    return (await this.fetchJobs(url, max, opts)).message;
  }

  /**
   * The same fetch, with what happened (for the Auto agent, docs/PLAN-v6-agent.md): how many new jobs were saved,
   * and a problem: `login` = Jobright showed no jobs at all or 3 captures failed in a row (logged out / daily
   * limit), `busy` = an import was running (no fetch), `error` = anything else (window closed, page too slow…).
   * Every job shown already saved is no problem (saved 0).
   */
  async fetchJobs(url: string, max: number, opts: { skipUnknownCompany: boolean; refresh?: boolean; auto?: boolean }): Promise<FetchResult> {
    if (isHiringCafeHost(url)) return this.fetchHiringCafe(url, max, opts);
    if (this.running) {
      if (opts.auto) return { message: 'Skipped: an import or batch was running.', saved: 0, problem: 'busy' };
      throw new AppError('CONFLICT', 'An import or batch is already running. Stop it first.');
    }
    let windowId: number | undefined;
    await this.save({ mode: 'import', running: true, profileId: null, skippedKnown: 0, skippedUnknown: 0, auto: !!opts.auto, startedAt: Date.now(), items: [], batchId: null, message: 'Opening Jobright in the background and loading jobs…', duplicates: 0 });
    try {
      const win = await chrome.windows.create({ url, focused: false, type: 'normal', width: 900, height: 900, left: 60, top: 40 });
      windowId = win?.id;
      const tabId = win?.tabs?.[0]?.id;
      if (tabId === undefined) throw new AppError('TAB_CLOSED', 'Could not open the Jobright window.');
      await waitTabComplete(tabId, 60_000);
      await sleep(3000);
      const { urls, note, cardsSeen } = await this.linksFromTab(tabId, url, max, !opts.refresh);
      if (windowId !== undefined) await chrome.windows.remove(windowId).catch(() => undefined);
      windowId = undefined;
      if (!urls.length) {
        await this.saveIdle(note, !!opts.auto);
        return { message: note, saved: 0, ...(cardsSeen > 0 ? {} : { problem: 'login' as const }) };
      }
      await this.start(urls, null, { mode: 'import', skipUnknownCompany: opts.skipUnknownCompany, refresh: opts.refresh, auto: opts.auto });
      const done = await this.getProgress();
      if (done && note) {
        done.message = `${done.message} ${note}`;
        await this.save(done);
      }
      const saved = done?.items.filter((i) => i.status === 'captured').length ?? 0;
      return { message: done?.message ?? 'Done.', saved, ...(done?.failStop && !saved ? { problem: 'login' as const } : {}) };
    } catch (err) {
      const msg = toErrorInfo(err).message;
      await this.saveIdle(msg, !!opts.auto);
      return { message: msg, saved: 0, problem: 'error' };
    } finally {
      if (windowId !== undefined) await chrome.windows.remove(windowId).catch(() => undefined);
    }
  }

  /**
   * Every board switched on in the settings (Jobright, then HiringCafe), one after the other ("Fetch now", the
   * timer). A Stop pressed during the first skips the next.
   */
  async fetchAll(s: Pick<Settings, 'autoFetch'>, max: number, opts: { skipUnknownCompany: boolean; refresh?: boolean; auto?: boolean }): Promise<FetchResult> {
    const sources = fetchSources(s);
    if (!sources.length) return { message: 'No job board is switched on (Jobs tab: Jobright / HiringCafe).', saved: 0, problem: 'error' };
    const parts: Array<{ name: string; r: FetchResult }> = [];
    for (const src of sources) {
      if (parts.length && this.stopRequested) break;
      parts.push({ name: src.name, r: await this.fetchJobs(src.url, max, opts) });
    }
    const all = combineFetches(parts);
    if (parts.length > 1) {
      const p = await this.getProgress();
      if (p && !p.running) await this.save({ ...p, message: all.message });
    }
    return all;
  }

  /** HiringCafe (your search link): see src/capture/hiringcafe-fetch.ts. */
  async fetchHiringCafe(url: string, max: number, opts: { skipUnknownCompany: boolean; refresh?: boolean; auto?: boolean }): Promise<FetchResult> {
    if (this.running) {
      if (opts.auto) return { message: 'HiringCafe skipped: an import or batch was running.', saved: 0, problem: 'busy' };
      throw new AppError('CONFLICT', 'An import or batch is already running. Stop it first.');
    }
    this.running = true;
    this.stopRequested = false;
    try {
      return await fetchHiringCafe(this.hcIo(), url, Math.min(Math.max(max, 1), 200), opts);
    } finally {
      this.running = false;
      this.fetchWindow = null;
    }
  }

  /** The HiringCafe fetch window to the front (its "click the Cloudflare box" notification was clicked). */
  async showFetchWindow(): Promise<void> {
    const w = this.fetchWindow;
    if (!w) return;
    if (w.windowId !== undefined) await chrome.windows.update(w.windowId, { focused: true, state: 'normal' }).catch(() => undefined);
    await chrome.tabs.update(w.tabId, { active: true }).catch(() => undefined);
  }

  private hcIo(): HcIo {
    return {
      openWindow: async (url) => {
        const win = await chrome.windows.create({ url, focused: false, type: 'normal', width: 1000, height: 900, left: 60, top: 40 });
        const tabId = win?.tabs?.[0]?.id;
        if (tabId === undefined) throw new AppError('TAB_CLOSED', 'Could not open the HiringCafe window.');
        this.fetchWindow = { windowId: win?.id, tabId };
        return this.fetchWindow;
      },
      closeWindow: async (windowId) => {
        this.fetchWindow = null;
        await chrome.windows.remove(windowId).catch(() => undefined);
      },
      loaded: (tabId) => waitTabComplete(tabId, 60_000, 'HiringCafe'),
      navigate: async (tabId, url) => {
        await chrome.tabs.update(tabId, { url });
        await sleep(600); // the tab starts loading (its old "complete" is not taken)
      },
      send: (tabId, msg) => sendToTab(tabId, msg, 5, 'HiringCafe'),
      toFront: async (windowId, tabId) => {
        if (windowId !== undefined) await chrome.windows.update(windowId, { focused: true, state: 'normal' }).catch(() => undefined);
        await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      },
      notify: (title, message) => {
        try {
          void Promise.resolve(
            chrome.notifications.create(`fetch-cf-${Date.now()}`, { type: 'basic', iconUrl: chrome.runtime.getURL('/icon/128.png'), title, message, priority: 2 })
          ).catch(() => undefined);
        } catch {
          // notifications are only a help
        }
      },
      sleep,
      now: () => Date.now(),
      known: (ids, applyUrls) =>
        apiCall<{ knownIds: string[]; knownApply: string[] }>('/jobs/known', { body: { hiringCafeIds: ids.slice(0, 1000), applyUrls: applyUrls.slice(0, 1000) } }).then((r) => ({
          knownIds: r.knownIds ?? [],
          knownApply: r.knownApply ?? []
        })),
      save: (job) => saveCapturedJob(job),
      progress: (p) => this.save(p),
      stopped: () => this.stopRequested
    };
  }
}

export interface FetchResult {
  message: string;
  /** New jobs saved on the server. */
  saved: number;
  problem?: 'login' | 'busy' | 'error';
}
