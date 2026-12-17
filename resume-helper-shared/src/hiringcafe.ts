/*
 * HiringCafe (hiringcafe.com, formerly hiring.cafe): pure functions that read its job data. The extension reads the
 * pages in the user's own Chrome (docs/PLAN-hiringcafe.md); these turn what the pages carry into our jobs.
 *
 * What the site carries (Next.js, read from the pages' own data):
 * - a search page ("/classic?searchState=…", "/?searchState=…"): __NEXT_DATA__ props.pageProps.ssrHits (the jobs),
 *   ssrIsLastPage, ssrTotalCount; the next pages: /_next/data/<buildId>/classic.json?searchState=…&page=N;
 * - a job page ("/job/<id>"): props.pageProps.job, the whole job record.
 * A job record: id, requisition_id, apply_url (the employer's own form: Greenhouse, Lever, Workday…), source (the
 * ATS), board_token, is_expired, collapse_key (reposts share it), job_information {title, description (HTML)},
 * v5_processed_job_data {formatted_workplace_location, workplace_type, commitment, seniority_level,
 * estimated_publish_date, is_compensation_transparent, listed_compensation_currency, yearly_min_compensation,
 * yearly_max_compensation, …}, enriched_company_data {name, …}, attributed_org {name}.
 */
import { normalizeJobUrl, parseCompanySize, type CapturedJob, type CompanyInfo } from './jobright';
import { decodeEntities } from './resume';

export const HIRINGCAFE_ORIGIN = 'https://hiringcafe.com';

export type HcRecord = Record<string, unknown>;

export function isHiringCafeHost(url: string | null | undefined): boolean {
  try {
    return /^(www\.)?(hiringcafe\.com|hiring\.cafe)$/i.test(new URL(String(url ?? '')).hostname);
  } catch {
    return false;
  }
}

/** A HiringCafe job page ("/job/<id or name>", the old "/viewjob/<id>"): its key (the last part of the path). */
export function hiringCafeJobKey(url: string | null | undefined): string | null {
  if (!isHiringCafeHost(url)) return null;
  try {
    const m = new URL(String(url)).pathname.match(/^\/(?:job|viewjob)\/([^/?#]+)\/?$/i);
    return m ? safeDecode(m[1]!) : null;
  } catch {
    return null;
  }
}

/** A HiringCafe search page with its filters ("…/classic?searchState=…"). */
export function isHiringCafeSearchUrl(url: string | null | undefined): boolean {
  if (!isHiringCafeHost(url) || hiringCafeJobKey(url)) return false;
  try {
    return new URL(String(url)).searchParams.has('searchState');
  } catch {
    return false;
  }
}

export function hiringCafeJobUrl(key: string): string {
  return `${HIRINGCAFE_ORIGIN}/job/${encodeURIComponent(key)}`;
}

/** The filters of a search link (its searchState JSON). Null = none, or not readable. */
export function hiringCafeSearchState(url: string): Record<string, unknown> | null {
  try {
    const raw = new URL(url).searchParams.get('searchState');
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The search link a fetch opens: the user's filters untouched, the newest jobs first (searchState.sortBy "date"
 * when it has no sort of its own), from the first page.
 */
export function hiringCafeFetchUrl(url: string): string {
  try {
    const u = new URL(url);
    const state = hiringCafeSearchState(url);
    if (state && (!state.sortBy || state.sortBy === 'default')) u.searchParams.set('searchState', JSON.stringify({ ...state, sortBy: 'date' }));
    u.searchParams.delete('page');
    u.hash = '';
    return u.toString();
  } catch {
    return url;
  }
}

/** Page N of a search as the site's own data address (what its "next page" loads): /_next/data/<build>/<page>.json?… */
export function hiringCafeDataUrl(pageUrl: string, buildId: string, page: number): string {
  const u = new URL(pageUrl);
  const path = u.pathname.replace(/\/+$/, '') || '/index';
  const q = new URLSearchParams(u.search);
  if (page > 0) q.set('page', String(page));
  else q.delete('page');
  const qs = q.toString();
  return `${u.origin}/_next/data/${encodeURIComponent(buildId)}${path}.json${qs ? `?${qs}` : ''}`;
}

/** Page N of a search as a page address ("…&page=N"): when the data address is refused. */
export function hiringCafePageUrl(pageUrl: string, page: number): string {
  const u = new URL(pageUrl);
  if (page > 0) u.searchParams.set('page', String(page));
  else u.searchParams.delete('page');
  return u.toString();
}

// ---------------------------------------------------------------- the pages' data

export interface HcSearchPage {
  hits: HcRecord[];
  isLastPage: boolean;
  /** How many jobs the search has in all (when the page says). */
  total: number | null;
  /** The site's own error for this search (ssrError). */
  error: string | null;
}

/** pageProps of a whole __NEXT_DATA__ ({props: {pageProps}}), of a data address' JSON ({pageProps}), or itself. */
function pagePropsOf(data: unknown): HcRecord | null {
  const o = asObj(data);
  if (!o) return null;
  return asObj(asObj(o.props)?.pageProps) ?? asObj(o.pageProps) ?? o;
}

/** The jobs of a search page (from its __NEXT_DATA__, or the JSON of its data address). Null = no search data. */
export function hiringCafeSearchPage(data: unknown): HcSearchPage | null {
  const pp = pagePropsOf(data);
  if (!pp || !Array.isArray(pp.ssrHits)) return null;
  const err = pp.ssrError;
  return {
    hits: pp.ssrHits.filter(isObj),
    isLastPage: pp.ssrIsLastPage === true,
    total: typeof pp.ssrTotalCount === 'number' ? pp.ssrTotalCount : null,
    error: err ? (typeof err === 'string' ? err : JSON.stringify(err)).slice(0, 300) : null
  };
}

/** The job record of a job page (props.pageProps.job), or of the site's description answer ({job: {…}}). */
export function hiringCafeJobRecord(data: unknown): HcRecord | null {
  const pp = pagePropsOf(data);
  if (!pp) return null;
  const job = asObj(pp.job) ?? (asObj(pp.job_information) ? pp : null);
  return job && asObj(job.job_information) ? job : null;
}

/** A search hit and the job page's record together (the page's record wins; the hit fills what it lacks). */
export function hiringCafeMerge(hit: HcRecord | null, full: HcRecord | null): HcRecord | null {
  if (!hit) return full;
  if (!full) return hit;
  const merged: HcRecord = { ...hit, ...full };
  for (const k of ['job_information', 'v5_processed_job_data', 'enriched_company_data', 'v5_processed_company_data']) {
    const a = asObj(hit[k]);
    const b = asObj(full[k]);
    if (a || b) merged[k] = { ...(a ?? {}), ...dropEmpty(b ?? {}) };
  }
  return merged;
}

// ---------------------------------------------------------------- one job

/** What a search hit says in short: enough to skip known, expired and reposted jobs before reading the job page. */
export interface HcCard {
  /** HiringCafe's id of the job (our sourceJobId). */
  id: string;
  /** The key of its job page (/job/<key>). */
  key: string;
  url: string;
  applyUrl: string | null;
  title: string;
  company: string;
  /** Reposts of a job share it. */
  collapseKey: string | null;
  expired: boolean;
  /** The hit carries the description already (no job page to read). */
  hasDescription: boolean;
}

export function hiringCafeCard(hit: HcRecord): HcCard | null {
  const id = str(hit.id) ?? str(hit.requisition_id);
  const key = str(hit.requisition_id) ?? id;
  const info = asObj(hit.job_information) ?? {};
  const title = str(info.title) ?? str(asObj(hit.v5_processed_job_data)?.core_job_title);
  if (!id || !key || !title) return null;
  return {
    id,
    key,
    url: hiringCafeJobUrl(key),
    applyUrl: webUrl(hit.apply_url),
    title,
    company: companyName(hit) ?? 'Unknown company',
    collapseKey: str(hit.collapse_key),
    expired: hit.is_expired === true,
    hasDescription: htmlToText(str(info.description) ?? '').length >= 200
  };
}

/** The job's company: its enriched data's name (the company whose facts come with the job), else the attributed one. */
function companyName(rec: HcRecord): string | null {
  return str(asObj(rec.enriched_company_data)?.name) ?? str(asObj(rec.attributed_org)?.name) ?? str(asObj(rec.v5_processed_company_data)?.name) ?? str(asObj(rec.v5_processed_job_data)?.company_name);
}

/** A HiringCafe job record → our job. Null = no title. The description may be short (a search hit): check it. */
export function jobFromHiringCafe(rec: HcRecord, url?: string | null): CapturedJob | null {
  const info = asObj(rec.job_information) ?? {};
  const v5 = asObj(rec.v5_processed_job_data) ?? {};
  const title = str(info.title) ?? str(v5.core_job_title);
  if (!title) return null;
  const id = str(rec.id) ?? str(rec.requisition_id);
  const key = str(rec.requisition_id) ?? id;
  const company = companyName(rec) ?? 'Unknown company';
  const salaryText = hiringCafeSalaryText(v5);
  const location = str(v5.formatted_workplace_location) ?? (joinList([v5.workplace_cities, v5.workplace_states, v5.workplace_countries]) || null);
  const workModel = str(v5.workplace_type);
  const employmentType = joinList([v5.commitment]) || str(info.employment_type) || null;
  const seniority = str(v5.seniority_level);
  const companyInfo = companyInfoOf(rec, company);

  const companyBlock = companyInfo
    ? [
        companyInfo.name,
        companyInfo.description,
        companyInfo.foundedYear ? `Founded in ${companyInfo.foundedYear}` : null,
        companyInfo.hqLocation,
        companyInfo.sizeRaw ? `${companyInfo.sizeRaw} employees` : null,
        companyInfo.industry ? `Industry: ${companyInfo.industry}` : null,
        companyInfo.fundingStage ? `Funding stage: ${companyInfo.fundingStage}` : null
      ].filter(Boolean)
    : [];
  const tools = textList(v5.technical_tools);
  const description = [
    [location, employmentType, workModel, seniority, salaryText].filter(Boolean).join('\n'),
    htmlToText(str(info.description) ?? ''),
    str(v5.requirements_summary) ? `Requirements summary\n${str(v5.requirements_summary)}` : '',
    tools.length ? `Tools\n${tools.join(', ')}` : '',
    companyBlock.length ? `Company\n${companyBlock.join('\n')}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    source: 'hiringcafe',
    sourceJobId: id,
    url: url && isHiringCafeHost(url) ? normalizeJobUrl(url) : key ? hiringCafeJobUrl(key) : HIRINGCAFE_ORIGIN,
    applyUrl: webUrl(rec.apply_url),
    title,
    company,
    description,
    location,
    workModel,
    employmentType,
    seniority,
    salaryText,
    postedAt: toIso(v5.estimated_publish_date ?? rec.estimated_publish_date ?? info.date_posted ?? info.posted_at),
    companyInfo
  };
}

/** Length of the job's own description text (a search hit may carry none). */
export function hiringCafeDescriptionLength(rec: HcRecord | null): number {
  return htmlToText(str(asObj(rec?.job_information)?.description) ?? '').length;
}

// ---------------------------------------------------------------- salary

const CURRENCY_SIGN: Record<string, string> = { USD: '$', CAD: 'CA$', AUD: 'A$', GBP: '£', EUR: '€', INR: '₹' };

/**
 * The salary the job lists, written like Jobright's ("$120K/yr - $150K/yr", "$50/hr - $60/hr", "$8,000/mo"), so the
 * salary rule reads both the same way. In the period the job lists it (hourly / monthly), else yearly. Only a
 * salary the posting states (is_compensation_transparent), never an estimate. Null = none.
 */
export function hiringCafeSalaryText(v5: HcRecord): string | null {
  if (v5.is_compensation_transparent === false) return null;
  const cur = (str(v5.listed_compensation_currency) ?? 'USD').toUpperCase();
  const sign = CURRENCY_SIGN[cur] ?? `${cur} `;
  const freq = (str(v5.listed_compensation_frequency) ?? '').toLowerCase();
  const pair = (p: string) => [num(v5[`${p}_min_compensation`]), num(v5[`${p}_max_compensation`])] as const;
  const ways: Array<{ p: string; unit: 'hr' | 'mo' | 'yr' }> = [];
  if (/hour/.test(freq)) ways.push({ p: 'hourly', unit: 'hr' });
  if (/month/.test(freq)) ways.push({ p: 'monthly', unit: 'mo' });
  ways.push({ p: 'yearly', unit: 'yr' }, { p: 'hourly', unit: 'hr' }, { p: 'monthly', unit: 'mo' });
  for (const w of ways) {
    const [lo, hi] = pair(w.p);
    const a = lo ?? hi;
    const b = hi ?? lo;
    if (a === null || b === null || a <= 0) continue;
    const fmt = (n: number) => `${sign}${money(n, w.unit)}/${w.unit}`;
    return Math.round(a) === Math.round(b) ? fmt(a) : `${fmt(Math.min(a, b))} - ${fmt(Math.max(a, b))}`;
  }
  return null;
}

function money(n: number, unit: 'hr' | 'mo' | 'yr'): string {
  if (unit === 'yr' && n >= 1000) {
    const k = Math.round(n / 100) / 10;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  if (unit === 'hr') return String(Math.round(n * 100) / 100);
  return Math.round(n).toLocaleString('en-US');
}

// ---------------------------------------------------------------- the company

/** Facts about the company, where HiringCafe keeps them (key names differ between its data versions). */
const COMPANY_OBJECTS = ['enriched_company_data', 'v5_processed_company_data', 'company_data', 'company', 'attributed_org'];
const FOUNDED_RE = /^(company)?(yearfounded|foundedyear|founded|foundingyear|yearoffounding|foundedon|foundeddate|yearestablished|established)$/;
const EMPLOYEES_RE = /^(company)?(numemployees|numberofemployees|employeecount|employeescount|employees|employeerange|employeesrange|headcount|staffcount|size|sizerange|companysize)$/;
const WEBSITE_RE = /^(company)?(website|websiteurl|homepage|homepageurl|domain|url)$/;
const INDUSTRY_RE = /^(company)?(industries|industry|sector|sectors|sectorandindustry)$/;
const HQ_RE = /^(company)?(hqcountry|hqlocation|hqcity|headquarters|headquarterscountry|headquarterslocation|hq)$/;
const FUNDING_RE = /^(company)?(latestinvestmentseries|fundingstage|lastfundingtype|latestfundingtype|latestfundinground|lastfundinground|fundingstatus)$/;
const ABOUT_RE = /^(company)?(tagline|shortdescription|description|about|summary|overview)$/;

const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');

function present(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** Other companies inside a company's data (its parent, subsidiaries, investors…): their facts are not this company's. */
const OTHER_COMPANY_RE = /parent|subsidiar|investor|acqui|competitor|similar|sibling|portfolio/;

function findIn(o: HcRecord, re: RegExp, depth: number): unknown {
  for (const [k, v] of Object.entries(o)) if (re.test(normKey(k)) && present(v)) return v;
  if (depth > 1) {
    for (const [k, v] of Object.entries(o)) {
      if (!isObj(v) || OTHER_COMPANY_RE.test(normKey(k))) continue;
      const r = findIn(v, re, depth - 1);
      if (present(r)) return r;
    }
  }
  return null;
}

function companyValue(rec: HcRecord, re: RegExp): unknown {
  for (const name of COMPANY_OBJECTS) {
    const o = asObj(rec[name]);
    if (!o) continue;
    const v = findIn(o, re, 2);
    if (present(v)) return v;
  }
  // the job's processed data carries some company facts too ("company_…" keys)
  const v5 = asObj(rec.v5_processed_job_data);
  if (v5) for (const [k, v] of Object.entries(v5)) if (normKey(k).startsWith('company') && re.test(normKey(k)) && present(v)) return v;
  return null;
}

/** The key names of the company data a record carries (to see what HiringCafe calls them when a fact is missing). */
export function hiringCafeCompanyKeys(rec: HcRecord): string[] {
  const keys: string[] = [];
  for (const name of COMPANY_OBJECTS) {
    const o = asObj(rec[name]);
    if (o) keys.push(...Object.keys(o).map((k) => `${name}.${k}`));
  }
  const v5 = asObj(rec.v5_processed_job_data);
  if (v5) keys.push(...Object.keys(v5).filter((k) => normKey(k).startsWith('company')).map((k) => `v5_processed_job_data.${k}`));
  return keys.slice(0, 60);
}

function sizeOf(v: unknown): { min: number | null; max: number | null; raw: string | null } {
  if (Array.isArray(v)) {
    const nums = v.map((x) => num(x)).filter((x): x is number => x !== null);
    if (nums.length) return { min: Math.min(...nums), max: nums.length > 1 ? Math.max(...nums) : nums[0]!, raw: nums.length > 1 ? `${Math.min(...nums)}-${Math.max(...nums)}` : String(nums[0]) };
    return { min: null, max: null, raw: null };
  }
  if (isObj(v)) {
    const lo = num(v.min ?? v.lower ?? v.from ?? v.gte ?? v.start);
    const hi = num(v.max ?? v.upper ?? v.to ?? v.lte ?? v.end);
    if (lo !== null || hi !== null) return { min: lo, max: hi, raw: hi !== null ? `${lo ?? 0}-${hi}` : `${lo}+` };
    return { min: null, max: null, raw: null };
  }
  const s = parseCompanySize(typeof v === 'number' ? v : str(v));
  return { min: s.min, max: s.max, raw: s.min !== null || s.max !== null ? (typeof v === 'number' ? String(Math.round(v)) : str(v)) : null };
}

function companyInfoOf(rec: HcRecord, name: string): CompanyInfo | null {
  if (!name || /^unknown company$/i.test(name)) return null;
  const size = sizeOf(companyValue(rec, EMPLOYEES_RE));
  const site = firstText(companyValue(rec, WEBSITE_RE));
  return {
    name,
    foundedYear: toYear(firstText(companyValue(rec, FOUNDED_RE)) ?? companyValue(rec, FOUNDED_RE)),
    employeeMin: size.min,
    employeeMax: size.max,
    sizeRaw: size.raw,
    fundingStage: firstText(companyValue(rec, FUNDING_RE)),
    industry: firstText(companyValue(rec, INDUSTRY_RE)),
    hqLocation: placeText(companyValue(rec, HQ_RE)),
    website: site && !/linkedin\.com|crunchbase\.com|hiringcafe\.com|hiring\.cafe/i.test(site) ? (/^https?:\/\//i.test(site) ? site : `https://${site.replace(/^\/+/, '')}`) : null,
    description: firstText(companyValue(rec, ABOUT_RE))?.slice(0, 2000) ?? null
  };
}

// ---------------------------------------------------------------- text

/** A job description in HTML as plain text: paragraphs and list items on their own lines ("• " before items). */
export function htmlToText(html: string): string {
  let t = String(html ?? '').replace(/\r\n?/g, '\n');
  // plain text (no tag, no entity; "<5 years" is no tag): only its spaces and blank lines tidied
  if (!/<[a-z/!][^>]*>|&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(t)) return t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  t = t.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<li\b[^>]*>/gi, '\n• ');
  t = t.replace(/<\/?(p|div|ul|ol|li|h[1-6]|tr|table|section|article|blockquote|header|footer)\b[^>]*>/gi, '\n');
  t = t.replace(/<[a-z/!][^>]*>/gi, '');
  t = decodeEntities(t.replace(/&nbsp;/gi, ' '));
  return t
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    // one line per paragraph / item (the blocks' own breaks would leave blank lines between list items)
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// ---------------------------------------------------------------- small helpers

function isObj(v: unknown): v is HcRecord {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function asObj(v: unknown): HcRecord | null {
  return isObj(v) ? v : null;
}

function dropEmpty(o: HcRecord): HcRecord {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => present(v)));
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim();
  return s ? s : null;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** The first text of a string, number, list ("Software", {name: "Software"}) or object with a name. */
function firstText(v: unknown): string | null {
  if (Array.isArray(v)) {
    for (const x of v) {
      const t = firstText(x);
      if (t) return t;
    }
    return null;
  }
  if (isObj(v)) return str(v.name) ?? str(v.label) ?? str(v.value) ?? str(v.title);
  return str(v);
}

/** A place as text: "Austin, TX, US" from {city, state, country}; a string as it is. */
function placeText(v: unknown): string | null {
  if (isObj(v)) {
    const parts = [v.city, v.state ?? v.region, v.country].map((x) => str(x)).filter((x): x is string => !!x);
    return parts.length ? parts.join(', ') : firstText(v);
  }
  return firstText(v);
}

function textList(v: unknown): string[] {
  if (!Array.isArray(v)) return str(v) ? [str(v)!] : [];
  return v.map((x) => firstText(x)).filter((x): x is string => !!x);
}

function joinList(values: unknown[]): string {
  return values
    .flatMap((v) => textList(v))
    .filter((x, i, a) => a.indexOf(x) === i)
    .join(', ');
}

function webUrl(v: unknown): string | null {
  const s = str(v);
  return s && /^https?:\/\//i.test(s) && !isHiringCafeHost(s) ? s : null;
}

function toYear(v: unknown): number | null {
  const m = String(v ?? '').match(/\b(18|19|20)\d{2}\b/);
  return m ? Number(m[0]) : null;
}

function toIso(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  const d = Number.isFinite(n) && n > 1e9 ? new Date(n > 1e12 ? n : n * 1000) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
