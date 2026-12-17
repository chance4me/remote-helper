/** Read a Jobright job from the open page (runs inside the Jobright content script). */
import { isJobrightJobUrl, jobFromNextData, nextDataFromHtml, normalizeJobUrl, type CapturedJob } from 'resume-helper-shared';
import type { JobrightCaptureResult } from '../common/messages';

function readNextDataScript(doc: Document): unknown | null {
  const el = doc.querySelector('#__NEXT_DATA__');
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent);
  } catch {
    return null;
  }
}

function stripHtml(html: string, doc: Document): string {
  const div = doc.createElement('div');
  div.innerHTML = html;
  return (div.textContent ?? '').replace(/\s+\n/g, '\n').trim();
}

function fromJsonLd(doc: Document, url: string): CapturedJob | null {
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(script.textContent ?? '');
      for (const node of Array.isArray(data) ? data : [data]) {
        if (!node || node['@type'] !== 'JobPosting') continue;
        const title = String(node.title ?? '').replace(/^\[Remote\]\s*/i, '').trim();
        const description = stripHtml(String(node.description ?? ''), doc);
        if (!title || !description) continue;
        const company = String(node.hiringOrganization?.name ?? '').trim() || 'Unknown company';
        return {
          source: 'jobright',
          sourceJobId: null,
          url: normalizeJobUrl(url),
          applyUrl: null,
          title,
          company,
          description,
          location: null,
          workModel: null,
          employmentType: node.employmentType ? String(node.employmentType) : null,
          seniority: null,
          salaryText: null,
          postedAt: node.datePosted ? new Date(node.datePosted).toISOString() : null,
          companyInfo: null
        };
      }
    } catch {
      // try the next script
    }
  }
  return null;
}

function fromDom(doc: Document, url: string): CapturedJob | null {
  const title = (doc.querySelector('h1')?.textContent ?? '').trim();
  if (!title) return null;
  const heading = [...doc.querySelectorAll('h2')].map((h) => (h.textContent ?? '').trim()).find(Boolean) ?? '';
  const company = heading.split('·')[0]?.trim() || 'Unknown company';
  const main = doc.querySelector('main') ?? doc.body;
  const description = ((main as HTMLElement)?.innerText ?? '').trim().slice(0, 20000);
  if (description.length < 200) return null;
  return {
    source: 'jobright',
    sourceJobId: null,
    url: normalizeJobUrl(url),
    applyUrl: null,
    title,
    company,
    description,
    location: null,
    workModel: null,
    employmentType: null,
    seniority: null,
    salaryText: null,
    postedAt: null,
    companyInfo: null
  };
}

function looksLikeLoginOrLimit(doc: Document): boolean {
  const text = (doc.body?.innerText ?? '').slice(0, 4000);
  return /sign in|log in|sign up|upgrade|subscribe|unlock|turbo|limit/i.test(text);
}

/**
 * initialPath = the page path when the script started. Jobright is a single-page app: after
 * clicking to another job, __NEXT_DATA__ still describes the FIRST job, so we fetch the new page.
 */
export async function captureCurrentPage(doc: Document, initialPath: string): Promise<JobrightCaptureResult> {
  const url = doc.location.href;
  if (!isJobrightJobUrl(url)) return { ok: false, code: 'NOT_A_JOB_PAGE', message: 'Open a Jobright job page (jobright.ai/jobs/info/...) first.' };

  let job: CapturedJob | null = null;
  if (doc.location.pathname === initialPath) job = jobFromNextData(readNextDataScript(doc), url);
  if (!job) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) job = jobFromNextData(nextDataFromHtml(await res.text()), url);
    } catch {
      // fall back to the page itself
    }
  }
  job ??= fromJsonLd(doc, url) ?? fromDom(doc, url);
  if (!job || !job.description.trim()) {
    return looksLikeLoginOrLimit(doc)
      ? { ok: false, code: 'JOBRIGHT_LOGIN_OR_LIMIT', message: 'Jobright did not show the job. Log in to Jobright, or the free-account limit may be reached.' }
      : { ok: false, code: 'NOT_A_JOB_PAGE', message: 'Could not read the job from this page. Paste the job by hand.' };
  }
  return { ok: true, job };
}

/** Job links on a Jobright list / recommendation page. */
export function collectJobLinks(doc: Document): string[] {
  const found = new Set<string>();
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    try {
      const u = new URL(a.href, doc.location.href);
      if (isJobrightJobUrl(u.toString())) found.add(normalizeJobUrl(u.toString()));
    } catch {
      // ignore
    }
  }
  const next = doc.querySelector('#__NEXT_DATA__')?.textContent ?? '';
  for (const m of next.matchAll(/\/jobs\/info\/[A-Za-z0-9_-]+/g)) {
    found.add(normalizeJobUrl(new URL(m[0], 'https://jobright.ai').toString()));
  }
  return [...found];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The element that scrolls the job list (Jobright lists often scroll inside a div, not the window). */
function scrollTarget(doc: Document): HTMLElement {
  const w = doc.defaultView!;
  // Jobright's own list box
  const list = doc.querySelector<HTMLElement>('[class*="jobs-list-scrollable"]');
  if (list && list.scrollHeight > list.clientHeight + 50) return list;
  let best: HTMLElement | null = null;
  let bestLinks = 0;
  for (const el of doc.querySelectorAll<HTMLElement>('div, main, section, ul')) {
    if (el.scrollHeight <= el.clientHeight + 50) continue;
    const oy = w.getComputedStyle(el).overflowY;
    if (oy !== 'auto' && oy !== 'scroll') continue;
    const links = el.querySelectorAll('a[href*="/jobs/info/"]').length;
    if (links > bestLinks) {
      best = el;
      bestLinks = links;
    }
  }
  return best ?? ((doc.scrollingElement as HTMLElement) || doc.documentElement);
}

export type ApplyKind = 'autofill' | 'apply' | 'unknown';

const APPLY_RE = /^\s*apply\s+(now|with\s+autofill)\s*$/i;

function jobIdsIn(el: Element): Set<string> {
  const ids = new Set<string>();
  for (const a of el.querySelectorAll<HTMLAnchorElement>('a[href*="/jobs/info/"]')) {
    const m = a.getAttribute('href')?.match(/\/jobs\/info\/([A-Za-z0-9_-]+)/);
    if (m) ids.add(m[1]!);
  }
  return ids;
}

function applyButtonIn(el: Element): Element | null {
  for (const b of el.querySelectorAll('button, a, [role="button"], div, span')) {
    if (b.children.length > 2) continue;
    if (APPLY_RE.test(b.textContent ?? '')) return b;
  }
  return null;
}

/** The job card around a job link: the smallest parent that holds an Apply button and only this job. */
function cardOf(link: Element): Element | null {
  let node: Element | null = link.parentElement;
  for (let i = 0; node && i < 14; i += 1) {
    if (jobIdsIn(node).size > 1) return null; // went past the card into the list
    if (applyButtonIn(node)) return node;
    node = node.parentElement;
  }
  return null;
}

/** Job cards on a Jobright list page with the kind of their green button. */
export function collectJobCards(doc: Document): Array<{ url: string; kind: ApplyKind }> {
  const byUrl = new Map<string, ApplyKind>();
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/jobs/info/"]')) {
    let url: string;
    try {
      url = normalizeJobUrl(new URL(a.href, doc.location.href).toString());
    } catch {
      continue;
    }
    if (!isJobrightJobUrl(url)) continue;
    const card = cardOf(a);
    const text = card ? (applyButtonIn(card)?.textContent ?? '') : '';
    const kind: ApplyKind = /autofill/i.test(text) ? 'autofill' : text ? 'apply' : 'unknown';
    const prev = byUrl.get(url);
    if (!prev || prev === 'unknown') byUrl.set(url, kind);
  }
  return [...byUrl.entries()].map(([url, kind]) => ({ url, kind }));
}

function matching(doc: Document, autofillOnly: boolean): string[] {
  if (!autofillOnly) return collectJobLinks(doc);
  return collectJobCards(doc)
    .filter((c) => c.kind === 'autofill')
    .map((c) => c.url);
}

export interface ScrollOptions {
  /** Keep only these of the new links (e.g. drop jobs already saved on the server). Returns the ones to keep. */
  keep?: (urls: string[]) => Promise<string[]>;
  /** Wait after each scroll step (ms). */
  stepMs?: number;
  /** Wait at the bottom of the list for Jobright to load the next page (ms). */
  loadMs?: number;
  /** Stop after this long in total (ms). */
  maxMs?: number;
  /** Bottom checks with nothing new before giving up. */
  quietTries?: number;
}

export interface ScrollResult {
  urls: string[];
  reason: string;
  /** Every job card seen while scrolling (any button). */
  cardsSeen: number;
  /** Matching jobs left out by `keep` (already saved). */
  keptOut: number;
}

/**
 * Scroll through the Jobright list and collect up to `max` matching job links.
 *
 * Jobright's list is VIRTUAL: only the ~10 cards on screen exist in the page; the others are drawn when
 * they scroll into view and removed again. So the list is walked step by step (most of a screen at a
 * time) and the links are read at every step; jumping straight to the bottom would skip every card in
 * between. At the bottom it waits for Jobright to load the next page; it stops when `max` is reached,
 * when the list stops growing (`quietTries` times), or after `maxMs`.
 * autofillOnly = only cards with "APPLY WITH AUTOFILL".
 */
export async function autoScrollCollect(doc: Document, max: number, autofillOnly = false, opts: ScrollOptions = {}): Promise<ScrollResult> {
  const { stepMs = 350, loadMs = 1800, maxMs = 6 * 60_000, quietTries = 4 } = opts;
  const w = doc.defaultView!;
  const all = new Set<string>();
  const checked = new Set<string>();
  const found: string[] = [];
  let keptOut = 0;

  const harvest = async () => {
    for (const c of collectJobCards(doc)) all.add(c.url);
    const fresh = matching(doc, autofillOnly).filter((u) => !checked.has(u));
    if (!fresh.length) return;
    fresh.forEach((u) => checked.add(u));
    const kept = opts.keep ? await opts.keep(fresh).catch(() => fresh) : fresh;
    keptOut += fresh.length - kept.length;
    for (const u of kept) if (found.length < max && !found.includes(u)) found.push(u);
  };
  const result = (reason: string): ScrollResult => ({ urls: found.slice(0, max), reason, cardsSeen: all.size, keptOut });

  await harvest();
  const started = Date.now();
  let quiet = 0;
  while (found.length < max) {
    if (Date.now() - started > maxMs) return result('time limit');
    const target = scrollTarget(doc);
    const isPage = target === doc.scrollingElement || target === doc.documentElement || target === doc.body;
    const view = (isPage ? w.innerHeight : target.clientHeight) || 800;
    const heightBefore = target.scrollHeight;
    const seenBefore = all.size;
    const step = Math.max(200, Math.round(view * 0.8));
    if (isPage) w.scrollBy(0, step);
    else target.scrollTop += step;
    target.dispatchEvent(new Event('scroll', { bubbles: true }));
    await sleep(stepMs);
    await harvest();
    const pos = isPage ? w.scrollY : target.scrollTop;
    if (pos + view < target.scrollHeight - 4) continue; // not at the bottom yet: keep walking
    // at the bottom: give Jobright time to load the next page
    await sleep(loadMs);
    await harvest();
    if (target.scrollHeight > heightBefore || all.size > seenBefore) quiet = 0;
    else if (++quiet >= quietTries) return result('no more jobs loaded');
  }
  return result('limit reached');
}

export type SortResult = 'already' | 'changed' | 'none' | 'failed';

const MOST_RECENT = /^\s*most\s+recent\s*$/i;
const SORT_LABEL = /^\s*(recommended|most\s+recent)\s*$/i;

/** The "Recommended / Most Recent" sort box above the Jobright Recommended list. */
function sortBox(doc: Document): HTMLElement | null {
  const named = doc.querySelector<HTMLElement>('.ant-select[class*="recommend-sorter"], [class*="recommend-sorter"] .ant-select');
  if (named) return named;
  for (const el of doc.querySelectorAll<HTMLElement>('.ant-select')) {
    if (SORT_LABEL.test(el.querySelector('.ant-select-selection-item')?.textContent ?? '')) return el;
  }
  return null;
}

function press(el: Element) {
  const w = el.ownerDocument.defaultView!;
  const P = w.PointerEvent ?? w.MouseEvent;
  el.dispatchEvent(new P('pointerdown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new P('pointerup', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
}

async function waitFor<T>(get: () => T | null | undefined | false, ms: number, step = 150): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(step);
  }
}

const firstJob = (doc: Document) => collectJobCards(doc)[0]?.url ?? collectJobLinks(doc)[0] ?? '';

/**
 * Switch the Jobright list to "Most Recent" (Jobright opens it on "Recommended"), then wait for the
 * list to reload. 'none' = this page has no sort box (Liked, Applied, a job page…).
 */
export async function sortMostRecent(doc: Document, timing = { find: 6000, open: 2000, pick: 3000, reload: 8000, settle: 1500 }): Promise<SortResult> {
  // the box may render a moment after the list; only the Recommended list has one
  const box = /\/jobs\/recommend/.test(doc.location?.pathname ?? '') ? await waitFor(() => sortBox(doc), timing.find) : sortBox(doc);
  if (!box) return 'none';
  const shown = () => box.querySelector('.ant-select-selection-item')?.textContent ?? '';
  if (MOST_RECENT.test(shown())) return 'already';
  const before = firstJob(doc);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    press(box.querySelector('.ant-select-selector') ?? box);
    const option = await waitFor(
      () =>
        [...doc.querySelectorAll<HTMLElement>('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((o) =>
          MOST_RECENT.test(o.getAttribute('title') || o.textContent || '')
        ),
      timing.open
    );
    if (!option) continue;
    press(option.querySelector('.ant-select-item-option-content') ?? option);
    if (await waitFor(() => MOST_RECENT.test(shown()), timing.pick)) {
      await waitFor(() => before && firstJob(doc) && firstJob(doc) !== before, timing.reload);
      await sleep(timing.settle);
      return 'changed';
    }
  }
  return 'failed';
}

/** Page HTML without scripts, for checking selectors (Jobs tab -> Save page snapshot). */
export function pageSnapshot(doc: Document): string {
  const clone = doc.documentElement.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('script:not(#__NEXT_DATA__), noscript').forEach((n) => n.remove());
  return `<!DOCTYPE html>
${clone.outerHTML}`.slice(0, 7_500_000);
}
