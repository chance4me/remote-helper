/* Pure functions to read Jobright job data (used by the content script and the background). */

export interface CompanyInfo {
  name: string;
  foundedYear: number | null;
  employeeMin: number | null;
  employeeMax: number | null;
  sizeRaw: string | null;
  fundingStage: string | null;
  industry: string | null;
  hqLocation: string | null;
  website: string | null;
  description: string | null;
}

export interface CapturedJob {
  source: 'jobright' | 'hiringcafe' | 'manual';
  sourceJobId: string | null;
  url: string;
  applyUrl: string | null;
  title: string;
  company: string;
  description: string;
  location: string | null;
  workModel: string | null;
  employmentType: string | null;
  seniority: string | null;
  salaryText: string | null;
  postedAt: string | null;
  companyInfo: CompanyInfo | null;
}

const JOB_PATH_RE = /^\/jobs\/info\/([A-Za-z0-9_-]+)/i;

export function isJobrightHost(url: string): boolean {
  try {
    return /^(www\.)?jobright\.ai$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function jobrightJobId(url: string): string | null {
  try {
    const u = new URL(url);
    if (!isJobrightHost(url)) return null;
    return u.pathname.match(JOB_PATH_RE)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function isJobrightJobUrl(url: string): boolean {
  return jobrightJobId(url) !== null;
}

/** Remove tracking params and hash so the same job always has the same URL. */
export function normalizeJobUrl(url: string): string {
  try {
    const u = new URL(url.trim());
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_|^ref$|^source$/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return url.trim();
  }
}

/** Read URLs from pasted text (one per line, commas or spaces), keep only Jobright job/list URLs, no duplicates. */
export function parseUrlList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of String(text ?? '').matchAll(/https?:\/\/[^\s<>"',]+/gi)) {
    const url = normalizeJobUrl(m[0]);
    if (!isJobrightHost(url)) continue;
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

/** "51-200" -> 51/200, "10,001+" -> 10001/null, "1-10 employees" -> 1/10, 250 -> 250/250. */
export function parseCompanySize(raw: unknown): { min: number | null; max: number | null } {
  if (typeof raw === 'number' && Number.isFinite(raw)) return { min: Math.round(raw), max: Math.round(raw) };
  const s = String(raw ?? '').replace(/,/g, '').trim();
  if (!s) return { min: null, max: null };
  const range = s.match(/(\d+)\s*(?:-|–|—|to)\s*(\d+)/i);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const plus = s.match(/(\d+)\s*\+/);
  if (plus) return { min: Number(plus[1]), max: null };
  const single = s.match(/^(\d+)(\s*employees?)?$/i);
  if (single) return { min: Number(single[1]), max: Number(single[1]) };
  return { min: null, max: null };
}

function asList(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const o = item as Record<string, unknown>;
          return String(o.skill ?? o.text ?? o.description ?? o.displayName ?? o.name ?? '').trim();
        }
        return String(item).trim();
      })
      .filter(Boolean);
  }
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).flatMap(asList);
  return [];
}

function section(title: string, lines: unknown): string {
  const items = asList(lines);
  return items.length ? `${title}\n${items.join('\n')}` : '';
}

function str(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function toYear(value: unknown): number | null {
  const m = String(value ?? '').match(/(18|19|20)\d{2}/);
  return m ? Number(m[0]) : null;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  const d = Number.isFinite(n) && n > 1e9 ? new Date(n > 1e12 ? n : n * 1000) : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function firstExternalUrl(...values: unknown[]): string | null {
  for (const v of values) {
    const s = str(v);
    if (s && /^https?:\/\//i.test(s) && !isJobrightHost(s)) return s;
  }
  return null;
}

/** Find __NEXT_DATA__ JSON inside a full HTML string (for background fetch without a tab). */
export function nextDataFromHtml(html: string): unknown | null {
  const m = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!);
  } catch {
    return null;
  }
}

/** Build a CapturedJob from Jobright's Next.js page data. Returns null when the job data is missing. */
export function jobFromNextData(next: unknown, url: string): CapturedJob | null {
  const root = next as { props?: { pageProps?: { dataSource?: Record<string, unknown> } } } | null;
  const ds = root?.props?.pageProps?.dataSource;
  if (!ds) return null;
  const job = (ds.jobResult ?? {}) as Record<string, unknown>;
  const company = (ds.companyResult ?? job.company ?? {}) as Record<string, unknown>;
  const title = str(job.jobTitle);
  const companyName = str(company.companyName) ?? str(job.companyName);
  if (!title) return null;

  const quals = (job.qualifications ?? {}) as Record<string, unknown>;
  const detail = (job.detailQualifications ?? {}) as Record<string, unknown>;
  const skills = asList(((job.jdCoreSkills as unknown[]) ?? []).map((s) => (typeof s === 'string' ? s : (s as { skill?: string })?.skill)));
  const meta = [job.jobLocation, job.employmentType, job.workModel, job.jobSeniority, job.salaryDesc].map(str).filter(Boolean);
  const size = parseCompanySize(company.companySize);
  const companyDesc = str(company.gptShortDescription) ?? str(company.companyDesc);

  const companyBlock = [
    companyName,
    companyDesc,
    company.companyFoundYear ? `Founded in ${company.companyFoundYear}` : null,
    str(company.companyLocation),
    company.companySize ? `${company.companySize} employees` : null,
    str(company.fundraisingCurrentStage) ? `Funding stage: ${company.fundraisingCurrentStage}` : null
  ].filter(Boolean);

  const description = [
    meta.join('\n'),
    str(job.jobSummary) ?? '',
    section('Responsibilities', job.coreResponsibilities),
    skills.length ? `Qualification\n${skills.join('\n')}` : '',
    section('Required', quals.mustHave ?? job.skillSummaries ?? detail.mustHave),
    section('Preferred', quals.preferredHave ?? detail.preferredHave),
    section('Benefits', job.benefitsSummaries),
    companyBlock.length ? `Company\n${companyBlock.join('\n')}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const industryList = asList(job.firstTaxonomy ?? job.jobTaxonomyV3);

  return {
    source: 'jobright',
    sourceJobId: jobrightJobId(url) ?? str(job.jobId),
    url: normalizeJobUrl(url),
    applyUrl: firstExternalUrl(job.applyLink, job.applyUrl, job.originalUrl, job.jobUrl, job.sourceUrl, job.url),
    title,
    company: companyName ?? 'Unknown company',
    description,
    location: str(job.jobLocation),
    workModel: str(job.workModel),
    employmentType: str(job.employmentType),
    seniority: str(job.jobSeniority),
    salaryText: str(job.salaryDesc),
    postedAt: toIso(job.publishTime ?? job.publishDate ?? job.postedTime),
    companyInfo: companyName
      ? {
          name: companyName,
          foundedYear: toYear(company.companyFoundYear),
          employeeMin: size.min,
          employeeMax: size.max,
          sizeRaw: str(company.companySize),
          fundingStage: str(company.fundraisingCurrentStage),
          industry: industryList[0] ?? null,
          hqLocation: str(company.companyLocation),
          website: str(company.companyURL),
          description: companyDesc
        }
      : null
  };
}
