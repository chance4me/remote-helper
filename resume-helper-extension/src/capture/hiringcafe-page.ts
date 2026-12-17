/**
 * Reading HiringCafe inside its own tab (the HiringCafe content script). Everything comes from the site's own data
 * in your browser's session: the page's Next.js data (__NEXT_DATA__), the next search pages through the site's own
 * data address (what its "next page" loads), and the job pages (/job/<id>, the whole job record). Cloudflare's "are
 * you human" check is only recognized here, never clicked: a person clicks it (the fetch calls you for it).
 */
import { hiringCafeDataUrl, hiringCafeJobKey, hiringCafeJobRecord, hiringCafePageUrl, hiringCafeSearchPage, nextDataFromHtml, type HcRecord, type HcSearchPage } from 'resume-helper-shared';

export interface HcPageInfo {
  ok: true;
  url: string;
  /** Cloudflare's "are you human" check is on the page instead of HiringCafe. */
  challenge: boolean;
  /** The site's build (its data addresses need it). */
  buildId: string | null;
  /** A search page: its jobs. */
  search: HcSearchPage | null;
  /** A job page: its record. */
  job: HcRecord | null;
  /** Job page keys linked from the page (a list drawn without its data: the fallback). */
  links: string[];
}

export interface HcSearchAnswer {
  ok: boolean;
  challenge?: boolean;
  search?: HcSearchPage | null;
  message?: string;
}

export interface HcJobAnswer {
  ok: boolean;
  challenge?: boolean;
  job?: HcRecord | null;
  /** The job page's own address (after its redirect to the address with the job's name). */
  url?: string;
  message?: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** The page's Next.js data (#__NEXT_DATA__). */
export function readNextData(doc: Document): HcRecord | null {
  const el = doc.querySelector('#__NEXT_DATA__');
  if (!el?.textContent) return null;
  try {
    const v: unknown = JSON.parse(el.textContent);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as HcRecord) : null;
  } catch {
    return null;
  }
}

const CHALLENGE_TITLE_RE = /just a moment|attention required|verify(ing)? (that )?you are (a )?human|security check|one more step/i;
const CHALLENGE_TEXT_RE =
  /verify(ing)? (that )?you are (a )?human|needs to review the security of your connection|performing security verification|checking (if the site connection is secure|your browser)|enable javascript and cookies to continue/i;
const CHALLENGE_SELECTOR =
  '#challenge-form, #challenge-stage, #challenge-running, #cf-challenge-running, .cf-browser-verification, iframe[src*="challenges.cloudflare.com"], script[src*="/cdn-cgi/challenge-platform/"]';

/** Cloudflare's full-page "are you human" check instead of HiringCafe's page (HiringCafe's own pages carry their data). */
export function isChallengePage(doc: Document): boolean {
  if (doc.querySelector('#__NEXT_DATA__')) return false;
  if (CHALLENGE_TITLE_RE.test(doc.title || '')) return true;
  if (doc.querySelector(CHALLENGE_SELECTOR)) return true;
  const body = doc.body as HTMLElement | null;
  return CHALLENGE_TEXT_RE.test((body?.innerText || body?.textContent || '').slice(0, 3000));
}

/** An answer of the site that is Cloudflare's check (403 "cf-mitigated: challenge", its "Just a moment…" page). */
export function isChallengeAnswer(status: number, text: string, headers?: Headers | null): boolean {
  if (headers?.get('cf-mitigated')?.toLowerCase() === 'challenge') return true;
  if (status !== 403 && status !== 429 && status !== 503) return false;
  return /<title>\s*(just a moment|attention required)|\/cdn-cgi\/challenge-platform\/|_cf_chl_opt|cf-chl-|challenges\.cloudflare\.com/i.test(text.slice(0, 20000));
}

/** Job page keys of the links on the page (/job/<key>, /viewjob/<key>). */
export function jobLinks(doc: Document): string[] {
  const keys = new Set<string>();
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/job/"], a[href*="/viewjob/"]')) {
    try {
      const key = hiringCafeJobKey(new URL(a.getAttribute('href') ?? '', doc.location.href).toString());
      if (key) keys.add(key);
    } catch {
      // not a link
    }
  }
  return [...keys];
}

export function hcPageInfo(doc: Document): HcPageInfo {
  const next = readNextData(doc);
  const buildId = typeof next?.buildId === 'string' ? next.buildId : null;
  return { ok: true, url: doc.location.href, challenge: isChallengePage(doc), buildId, search: hiringCafeSearchPage(next), job: hiringCafeJobRecord(next), links: jobLinks(doc) };
}

/**
 * Page N of the search (0 = the first): through the site's own data address (as its "next page" does), else the
 * page itself with "&page=N".
 */
export async function hcSearchPageAt(searchUrl: string, buildId: string | null, page: number, f: FetchLike = fetch): Promise<HcSearchAnswer> {
  if (buildId) {
    try {
      const res = await f(hiringCafeDataUrl(searchUrl, buildId, page), { credentials: 'include', headers: { 'x-nextjs-data': '1', accept: 'application/json' } });
      const text = await res.text();
      if (isChallengeAnswer(res.status, text, res.headers)) return { ok: false, challenge: true };
      if (res.ok) {
        const search = hiringCafeSearchPage(parseJson(text));
        if (search) return { ok: true, search };
      }
    } catch {
      // the page itself next
    }
  }
  try {
    const res = await f(hiringCafePageUrl(searchUrl, page), { credentials: 'include' });
    const html = await res.text();
    if (isChallengeAnswer(res.status, html, res.headers)) return { ok: false, challenge: true };
    const search = hiringCafeSearchPage(nextDataFromHtml(html));
    return search ? { ok: true, search } : { ok: false, message: `HiringCafe's page ${page + 1} of your search has no job list (HTTP ${res.status}).` };
  } catch (err) {
    return { ok: false, message: `HiringCafe's page ${page + 1} of your search did not load (${(err as Error)?.message ?? err}).` };
  }
}

/**
 * One job's whole record: its job page (/job/<key>: the description, the company's facts), else the site's own
 * description answer (/api/job-description?id=…), else the page's JobPosting block (title + description).
 */
export async function hcJobRecord(origin: string, key: string, id: string, f: FetchLike = fetch): Promise<HcJobAnswer> {
  let why = '';
  let ld: HcRecord | null = null;
  let pageUrl: string | undefined;
  try {
    const res = await f(`${origin}/job/${encodeURIComponent(key)}`, { credentials: 'include' });
    const html = await res.text();
    if (isChallengeAnswer(res.status, html, res.headers)) return { ok: false, challenge: true };
    pageUrl = res.url || undefined;
    if (res.ok) {
      const job = hiringCafeJobRecord(nextDataFromHtml(html));
      if (job) return { ok: true, job, url: pageUrl };
      ld = ldJobRecord(html);
    }
    why = `its page answered HTTP ${res.status}`;
  } catch (err) {
    why = `its page did not load (${(err as Error)?.message ?? err})`;
  }
  try {
    const res = await f(`${origin}/api/job-description?id=${encodeURIComponent(id)}`, { credentials: 'include', headers: { accept: 'application/json' } });
    const text = await res.text();
    if (isChallengeAnswer(res.status, text, res.headers)) return { ok: false, challenge: true };
    if (res.ok) {
      const job = hiringCafeJobRecord(parseJson(text));
      if (job) return { ok: true, job, url: pageUrl };
    }
  } catch {
    // the JobPosting block, if any
  }
  if (ld) return { ok: true, job: ld, url: pageUrl };
  return { ok: false, message: `HiringCafe did not give job ${key}: ${why}.` };
}

/** The page's JobPosting block (schema.org) as a record: its title and description. */
export function ldJobRecord(html: string): HcRecord | null {
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const data = parseJson(m[1] ?? '');
    for (const node of Array.isArray(data) ? data : [data]) {
      const n = node as HcRecord | null;
      if (!n || n['@type'] !== 'JobPosting') continue;
      const title = typeof n.title === 'string' ? n.title : '';
      const description = typeof n.description === 'string' ? n.description : '';
      if (title && description) return { job_information: { title, description } };
    }
  }
  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
