/*
 * The same job on two job boards (Jobright and HiringCafe both list the jobs of Greenhouse, Lever, Workday…): its
 * apply link is the same, give or take tracking parameters. These keys find it, so a job is saved (and bid) once.
 */

/** Query parameters that only say where the click came from (never which job it is). */
const TRACKING_RE = /^(utm_.*|ref|referrer|referer|source|src|gh_src|lever-source|lever-origin|iis|iisn|fbclid|gclid|msclkid|trk|jobright.*|hiringcafe.*)$/i;

/** The end of an apply link that is the form, not the job ("…/123/apply", Workday's "…/apply/autofillWithResume"). */
const FORM_TAIL_RE = /\/(apply(\/(autofillwithresume|applymanually|useMyLastApplication))?|application|applynow)$/i;

/**
 * The job an apply link points at, the same for the same job whatever board it came from:
 * "https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x" and "https://boards.greenhouse.io/acme/jobs/123" →
 * "greenhouse.io/acme/jobs/123"; "https://jobs.lever.co/acme/5f1c…/apply?lever-source=Jobright" →
 * "jobs.lever.co/acme/5f1c…". Null = no web link.
 */
export function applyUrlKey(url: string | null | undefined): string | null {
  try {
    const u = new URL(String(url ?? '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    let host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (/(^|\.)greenhouse\.io$/.test(host)) host = 'greenhouse.io';
    let path = safeDecode(u.pathname).toLowerCase().replace(/\/+$/, '');
    path = path.replace(FORM_TAIL_RE, '').replace(/\/+$/, '');
    const query = [...u.searchParams.entries()]
      .filter(([k]) => !TRACKING_RE.test(k))
      .map(([k, v]) => `${k.toLowerCase()}=${v}`)
      .sort()
      .join('&');
    return `${host}${path}${query ? `?${query}` : ''}`;
  } catch {
    return null;
  }
}

/**
 * The most telling piece of an apply link (its job id parameter, or the last part of its path), to look the link up
 * in the database before the keys are compared. Null = nothing long enough to tell jobs apart.
 */
export function applyUrlNeedle(url: string | null | undefined): string | null {
  const key = applyUrlKey(url);
  if (!key) return null;
  let u: URL;
  try {
    u = new URL(`https://${key}`);
  } catch {
    return null;
  }
  const param = ['gh_jid', 'token', 'jobid', 'job_id', 'jobreqid', 'job', 'id', 'reqid', 'requisitionid']
    .map((k) => [...u.searchParams.entries()].find(([n]) => n === k)?.[1] ?? null)
    .find((v): v is string => !!v && v.length >= 4);
  const seg = u.pathname.split('/').filter(Boolean).pop() ?? '';
  const best = [param, seg].filter((x): x is string => !!x && x.length >= 4).sort((a, b) => b.length - a.length)[0];
  return best ?? null;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
