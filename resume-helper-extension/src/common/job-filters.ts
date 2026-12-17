/**
 * The Jobs tab filters as server parameters (GET /jobs). Used by the Jobs tab ("Filter") and by the Auto agent,
 * which keeps its own copy of the filters taken when Start was pressed (docs/PLAN-v6-agent.md).
 */

export interface JobFilters {
  q: string;
  /** Application site (greenhouse, ashby…). */
  site: string;
  postedWithinDays: string;
  foundedMin: string;
  size: string;
}

export const DEFAULT_FILTERS: JobFilters = { q: '', site: '', postedWithinDays: '', foundedMin: '', size: '' };

export const SIZES: Record<string, [number | undefined, number | undefined]> = {
  '': [undefined, undefined],
  '1-50': [1, 50],
  '1-500': [1, 500],
  '51-200': [51, 200],
  '201-500': [201, 500],
  '501-1000': [501, 1000],
  '1000+': [1000, undefined]
};

/**
 * Always on (no checkboxes): remote jobs only, jobs with unknown company data included, and for the chosen profile
 * hidden: jobs applied to (also before), every job of a company applied to, jobs with a resume (made, queued, being
 * made, or made before and deleted) and deleted jobs. What is left are the jobs still to do.
 */
export function fixedJobParams(p: URLSearchParams, withProfile: boolean, deleted = false): URLSearchParams {
  p.set('workModel', 'remote');
  p.set('includeUnknown', '1');
  // "Show deleted": only the jobs deleted for this profile (to show them again)
  if (withProfile && deleted) {
    p.set('onlyDeleted', '1');
    return p;
  }
  if (withProfile) {
    p.set('hideApplied', '1');
    p.set('hideAppliedCompany', '1');
    p.set('hideGenerated', '1');
    p.set('hideResumeDeleted', '1');
  }
  return p;
}

/** The query of GET /jobs for these filters (what pressing "Filter" asks for). */
export function jobListParams(f: JobFilters, profileId: string | null | undefined, limit = 300, deleted = false): URLSearchParams {
  const [eMin, eMax] = SIZES[f.size] ?? [undefined, undefined];
  const p = new URLSearchParams({ limit: String(limit) });
  if (profileId) p.set('profileId', profileId);
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.site.trim()) p.set('site', f.site.trim());
  if (f.postedWithinDays) p.set('postedWithinDays', f.postedWithinDays);
  if (f.foundedMin) p.set('foundedMin', f.foundedMin);
  if (eMin !== undefined) p.set('employeesMin', String(eMin));
  if (eMax !== undefined) p.set('employeesMax', String(eMax));
  return fixedJobParams(p, !!profileId, deleted);
}

/** "site greenhouse · posted 3 days · founded ≥ 2015 · 1-500 employees" ("no filters" when none). */
export function filtersText(f: JobFilters): string {
  const parts = [
    f.q.trim() ? `"${f.q.trim()}"` : '',
    f.site.trim() ? `site ${f.site.trim()}` : '',
    f.postedWithinDays ? `posted within ${f.postedWithinDays} day(s)` : '',
    f.foundedMin ? `founded ≥ ${f.foundedMin}` : '',
    f.size ? `${f.size} employees` : ''
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'no filters';
}
