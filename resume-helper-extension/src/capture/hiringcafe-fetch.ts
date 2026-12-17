/**
 * Fetching jobs from HiringCafe with your own search link, in your own Chrome (docs/PLAN-hiringcafe.md):
 * 1. a small HiringCafe window (not focused) opens on the search, newest first;
 * 2. the list is read from the page's own data, page after page (as its "next page" does), until `max` NEW jobs
 *    (jobs saved already, by HiringCafe's id or by the apply link of a job saved from Jobright, are skipped;
 *    expired jobs and reposts too);
 * 3. each new job's page is read (its description, the company's founded year and size), one every few seconds;
 * 4. each is saved on the server; the window closes.
 * Cloudflare's "are you human" check is never clicked here: it often passes by itself; still there after
 * HC.cfGraceMs, you are called (notification "HiringCafe: click the Cloudflare box", the window in front), and a
 * minute later the fetch stops if it is still there.
 */
import {
  AppError,
  hiringCafeCard,
  hiringCafeCompanyKeys,
  hiringCafeDescriptionLength,
  hiringCafeFetchUrl,
  hiringCafeJobUrl,
  hiringCafeMerge,
  hiringCafePageUrl,
  jobFromHiringCafe,
  toErrorInfo,
  type CapturedJob,
  type HcCard,
  type HcRecord,
  type HcSearchPage
} from 'resume-helper-shared';
import type { BatchProgress } from '../common/messages';
import type { HcJobAnswer, HcPageInfo, HcSearchAnswer } from './hiringcafe-page';

export const HC = {
  /** Between two job pages, and between two search pages: a person's pace. */
  politeMs: 3000,
  pageMs: 3000,
  /** Search pages read at most per fetch. */
  maxPages: 10,
  /** After the window loaded, before its page is read. */
  firstLookMs: 2500,
  /** Cloudflare's check often passes by itself; still there after this long, you are called… */
  cfGraceMs: 8000,
  /** …and get this long from then for the click. */
  cfWaitMs: 60_000,
  lookEveryMs: 2000,
  /** Jobs in a row that could not be read before the fetch stops. */
  failStop: 3
};

/** What the fetch needs from Chrome and the server (tests give their own). */
export interface HcIo {
  openWindow(url: string): Promise<{ windowId?: number; tabId: number }>;
  closeWindow(windowId: number): Promise<void>;
  /** The tab finished loading (throws when it was closed or took too long). */
  loaded(tabId: number): Promise<void>;
  navigate(tabId: number, url: string): Promise<void>;
  /** A message to the HiringCafe content script of the tab. */
  send<T>(tabId: number, msg: unknown): Promise<T>;
  toFront(windowId: number | undefined, tabId: number): Promise<void>;
  notify(title: string, message: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  known(ids: string[], applyUrls: string[]): Promise<{ knownIds: string[]; knownApply: string[] }>;
  save(job: CapturedJob): Promise<{ id: string; title: string; company: string; merged?: boolean }>;
  progress(p: BatchProgress): Promise<void>;
  stopped(): boolean;
}

export interface HcFetchOptions {
  skipUnknownCompany: boolean;
  /** Read jobs saved already again (their data refreshed). */
  refresh?: boolean;
  auto?: boolean;
}

export interface HcFetchResult {
  message: string;
  saved: number;
  /** login = a person is needed (Cloudflare's box not clicked); error = anything else. */
  problem?: 'login' | 'busy' | 'error';
}

type Win = { windowId?: number; tabId: number };
type Picked = { card: HcCard; hit: HcRecord | null };

const CF_STOP =
  "HiringCafe: Cloudflare's \"are you human\" box was not clicked (you were called for it). Click it once in a HiringCafe tab of this Chrome, then fetch again.";

/** A job known only by its page key (a list drawn without its data). */
function cardOfKey(key: string): HcCard {
  return { id: key, key, url: hiringCafeJobUrl(key), applyUrl: null, title: key, company: '', collapseKey: null, expired: false, hasDescription: false };
}

export async function fetchHiringCafe(io: HcIo, sourceUrl: string, max: number, opts: HcFetchOptions): Promise<HcFetchResult> {
  const url = hiringCafeFetchUrl(sourceUrl);
  const progress: BatchProgress = {
    mode: 'import',
    running: true,
    profileId: null,
    skippedKnown: 0,
    skippedUnknown: 0,
    auto: !!opts.auto,
    startedAt: io.now(),
    items: [],
    batchId: null,
    message: 'Opening HiringCafe in the background and reading your search…',
    duplicates: 0
  };
  const say = async (m: string) => {
    progress.message = m;
    await io.progress(progress);
  };
  const done = async (message: string, saved: number, problem?: HcFetchResult['problem']): Promise<HcFetchResult> => {
    for (const it of progress.items) if (it.status === 'pending' || it.status === 'capturing') it.status = 'skipped';
    progress.running = false;
    progress.message = message;
    await io.progress(progress);
    return { message, saved, ...(problem ? { problem } : {}) };
  };
  /** Cloudflare's box was not passed (or Stop was pressed while it waited). */
  const cfEnd = (before: number) =>
    io.stopped()
      ? done(`HiringCafe: stopped, ${before} new job(s) saved.`, before)
      : done(before ? `${CF_STOP} ${before} job(s) were saved before it.` : CF_STOP, before, before ? undefined : 'login');
  await say(progress.message);
  let win: Win | null = null;
  let saved = 0;
  try {
    win = await io.openWindow(url);
    const w = win;
    await io.loaded(w.tabId);
    await io.sleep(HC.firstLookMs);

    // 1) the search page: Cloudflare's check first; a page the proxy dropped is loaded once more
    let page = await ready(io, w, say);
    if (page === 'cf') return await cfEnd(0);
    if (!page?.search && !page?.links.length) {
      await io.navigate(w.tabId, url);
      await io.loaded(w.tabId);
      await io.sleep(HC.firstLookMs + 1000);
      page = await ready(io, w, say);
      if (page === 'cf') return await cfEnd(0);
    }
    if (!page || (!page.search && !page.links.length)) {
      return await done(
        'HiringCafe showed no job list for your search link. Open the link in Chrome to check it; if the jobs show there, save a page snapshot (Jobs tab, "Other source page / debug") so the reader can be fixed.',
        0,
        'error'
      );
    }

    // 2) new jobs, page after page, until `max` or the end of the list
    const picked: Picked[] = [];
    const seen = new Set<string>();
    let looked = 0;
    let known = 0;
    let expired = 0;
    let pageNo = 0;
    let listNote = '';
    // the page's own data; a list drawn without it: the job links on the page (that page only)
    let search: HcSearchPage | null = page.search && (page.search.hits.length || !page.links.length) ? page.search : null;
    const keys = search ? [] : page.links;
    for (;;) {
      const cards = (search ? search.hits.map((h) => ({ card: hiringCafeCard(h), hit: h as HcRecord | null })) : keys.map((k) => ({ card: cardOfKey(k), hit: null }))).filter(
        (x): x is Picked => !!x.card
      );
      looked += cards.length;
      const fresh = cards.filter(({ card }) => {
        if (card.expired) {
          expired += 1;
          return false;
        }
        const k = card.collapseKey ?? card.id;
        if (seen.has(k) || seen.has(card.id)) return false;
        seen.add(k);
        seen.add(card.id);
        return true;
      });
      let keep = fresh;
      if (fresh.length && !opts.refresh) {
        const r = await io.known(
          fresh.map((f) => f.card.id),
          fresh.map((f) => f.card.applyUrl).filter((u): u is string => !!u)
        );
        const ids = new Set(r.knownIds);
        const applies = new Set(r.knownApply);
        keep = fresh.filter((f) => !ids.has(f.card.id) && !(f.card.applyUrl && applies.has(f.card.applyUrl)));
        known += fresh.length - keep.length;
      }
      for (const f of keep) if (picked.length < max) picked.push(f);
      if (picked.length >= max || io.stopped() || !search || search.isLastPage || !search.hits.length || pageNo + 1 >= HC.maxPages) break;
      pageNo += 1;
      await say(`Reading your HiringCafe search: page ${pageNo + 1}, ${looked} job(s) looked at, ${picked.length} new so far…`);
      await io.sleep(HC.pageMs);
      let next = await io.send<HcSearchAnswer>(w.tabId, { type: 'hc-search-page', searchUrl: url, page: pageNo }).catch((e): HcSearchAnswer => ({ ok: false, message: toErrorInfo(e).message }));
      if (next.challenge) {
        // the page itself in the window: Cloudflare shows its box there, for you
        await io.navigate(w.tabId, hiringCafePageUrl(url, pageNo));
        await io.loaded(w.tabId);
        await io.sleep(HC.firstLookMs);
        const p = await ready(io, w, say);
        if (p === 'cf') {
          if (!io.stopped()) listNote = CF_STOP;
          break;
        }
        next = p?.search ? { ok: true, search: p.search } : { ok: false, message: `page ${pageNo + 1} showed no job list` };
      }
      if (!next.ok || !next.search) {
        listNote = next.message ?? '';
        break;
      }
      search = next.search;
    }

    progress.skippedKnown = known;
    progress.items = picked.map((p) => ({ url: p.card.url, status: 'pending' as const, title: p.card.title, company: p.card.company }));
    if (!picked.length) {
      if (listNote === CF_STOP) return await done(CF_STOP, 0, 'login');
      const m = looked
        ? `HiringCafe: ${looked} job(s) looked at, no new one${known ? ` (${known} already saved)` : ''}${expired ? `, ${expired} expired` : ''}.`
        : 'HiringCafe showed no jobs for your search right now.';
      return await done(m, 0);
    }
    await say(`Reading ${picked.length} new HiringCafe job(s)${known ? `, ${known} already saved (skipped)` : ''}…`);

    // 3) each new job: its page (the description, the company's facts), then saved
    let failsInARow = 0;
    let merged = 0;
    let lastError = '';
    let keysNoted = false;
    for (let i = 0; i < picked.length; i += 1) {
      if (io.stopped()) break;
      if (i > 0) await io.sleep(HC.politeMs);
      if (io.stopped()) break;
      const { card, hit } = picked[i]!;
      const item = progress.items[i]!;
      item.status = 'capturing';
      await io.progress(progress);
      try {
        let rec: HcRecord | null = hit;
        let pageUrl: string | undefined;
        if (!card.hasDescription) {
          let r = await io.send<HcJobAnswer>(w.tabId, { type: 'hc-job', key: card.key, id: card.id }).catch((e): HcJobAnswer => ({ ok: false, message: toErrorInfo(e).message }));
          if (r.challenge) {
            await io.navigate(w.tabId, card.url);
            await io.loaded(w.tabId);
            await io.sleep(1500);
            const p = await ready(io, w, say);
            if (p === 'cf') return await cfEnd(saved);
            r = p?.job ? { ok: true, job: p.job, url: p.url } : await io.send<HcJobAnswer>(w.tabId, { type: 'hc-job', key: card.key, id: card.id });
          }
          if (r.ok && r.job) {
            rec = hiringCafeMerge(hit, r.job);
            pageUrl = r.url;
          } else if (!hit) throw new AppError('NOT_A_JOB_PAGE', r.message || 'HiringCafe did not give this job.');
        }
        const job = rec ? jobFromHiringCafe(rec, pageUrl ?? card.url) : null;
        if (!job || hiringCafeDescriptionLength(rec) < 100) throw new AppError('NOT_A_JOB_PAGE', `HiringCafe gave no description for "${card.title}".`);
        failsInARow = 0;
        // a job known only by its page key: now that its id is known, a saved one is skipped
        if (!hit && !opts.refresh && job.sourceJobId) {
          const k = await io.known([job.sourceJobId], job.applyUrl ? [job.applyUrl] : []);
          if (k.knownIds.length || k.knownApply.length) {
            Object.assign(item, { status: 'skipped', title: job.title, company: job.company, note: 'already saved' });
            progress.skippedKnown += 1;
            await io.progress(progress);
            continue;
          }
        }
        const info = job.companyInfo;
        if (opts.skipUnknownCompany && (!info?.foundedYear || info.employeeMin == null)) {
          const fields = keysNoted ? '' : `; HiringCafe's company fields here: ${hiringCafeCompanyKeys(rec!).join(', ') || 'none'}`;
          keysNoted = true;
          Object.assign(item, { status: 'skipped', title: job.title, company: job.company, note: `unknown company data (founded year or size)${fields}` });
          progress.skippedUnknown = (progress.skippedUnknown ?? 0) + 1;
        } else {
          const s = await io.save(job);
          if (s.merged) {
            merged += 1;
            Object.assign(item, { status: 'skipped', jobId: s.id, title: s.title, company: s.company, note: 'the same job is saved already (from Jobright): what it lacked was added' });
          } else {
            saved += 1;
            Object.assign(item, { status: 'captured', jobId: s.id, title: s.title, company: s.company });
          }
        }
      } catch (err) {
        const e = toErrorInfo(err);
        lastError = e.message;
        Object.assign(item, { status: 'error', error: `${e.code}: ${e.message}` });
        failsInARow += 1;
      }
      await io.progress(progress);
      if (failsInARow >= HC.failStop) {
        progress.failStop = true;
        return await done(`HiringCafe: stopped after ${HC.failStop} jobs in a row could not be read (${lastError.replace(/[.\s]+$/, '')}). ${saved} new job(s) saved.`, saved, saved ? undefined : 'error');
      }
    }

    const unknown = progress.skippedUnknown ?? 0;
    let m =
      `HiringCafe: ${saved} new job(s) saved` +
      (merged ? `, ${merged} already saved from Jobright (completed)` : '') +
      (progress.skippedKnown ? `, ${progress.skippedKnown} already saved` : '') +
      (unknown ? `, ${unknown} skipped (unknown company data)` : '') +
      (expired ? `, ${expired} expired` : '') +
      '.';
    if (unknown && unknown === picked.length) {
      m += ' Every job lacked the company\'s founded year or size: HiringCafe may name them differently. Save a page snapshot of a HiringCafe job page (Jobs tab, "Other source page / debug"), or untick "skip jobs with unknown company data".';
    }
    if (listNote === CF_STOP) m += ` The rest of the list was not read: ${CF_STOP}`;
    if (io.stopped()) m = m.replace(/^HiringCafe: /, 'HiringCafe: stopped, ');
    return await done(m, saved);
  } catch (err) {
    return await done(`HiringCafe: ${toErrorInfo(err).message}`, saved, 'error');
  } finally {
    if (win?.windowId !== undefined) await io.closeWindow(win.windowId).catch(() => undefined);
  }
}

/** The page in the window once Cloudflare's check is gone: its data; 'cf' = the check was not passed; null = no answer. */
async function ready(io: HcIo, w: Win, say: (m: string) => Promise<void>): Promise<HcPageInfo | null | 'cf'> {
  const p = await look(io, w);
  if (!p?.challenge) return p;
  return (await passCloudflare(io, w, say)) ? look(io, w) : 'cf';
}

async function look(io: HcIo, w: Win): Promise<HcPageInfo | null> {
  return io.send<HcPageInfo>(w.tabId, { type: 'hc-page' }).catch(() => null);
}

/**
 * Cloudflare's "are you human" check on the page: it often passes by itself (its "Verifying…"); still there after
 * HC.cfGraceMs, you are called (the notification, the window in front) and get HC.cfWaitMs for the click. The
 * extension never clicks the box. True = gone (HiringCafe's page is there).
 */
async function passCloudflare(io: HcIo, w: Win, say: (m: string) => Promise<void>): Promise<boolean> {
  const start = io.now();
  let calledAt = 0;
  await say('HiringCafe shows Cloudflare\'s "are you human" check: waiting a few seconds (it often passes by itself)…');
  for (;;) {
    await io.sleep(HC.lookEveryMs);
    if (io.stopped()) return false;
    const p = await look(io, w);
    if (p && !p.challenge) return true; // gone (the page that came is checked by the caller)
    const now = io.now();
    if (!calledAt && now - start >= HC.cfGraceMs) {
      calledAt = now;
      io.notify('HiringCafe: click the Cloudflare box', 'Click the box in the HiringCafe window in front: the job fetch goes on by itself.');
      await io.toFront(w.windowId, w.tabId);
      await say(
        `Cloudflare's box is still there after ${HC.cfGraceMs / 1000} s: you are called (notification "HiringCafe: click the Cloudflare box", the window in front). Waiting up to ${HC.cfWaitMs / 60_000} min for the click…`
      );
    }
    if (calledAt && now - calledAt >= HC.cfWaitMs) return false;
  }
}
