import { useEffect, useMemo, useRef, useState } from 'react';
import { LIMITS, SITE_NAMES, isHiringCafeSearchUrl, siteOf, toErrorInfo, queueSummary, type QueueResult } from 'resume-helper-shared';
import type { ProfileLite } from '../../entrypoints/sidepanel/App';
import { apiCall } from '../common/api';
import type { BatchProgress } from '../common/messages';
import { AGENT_EVERY_MIN, AUTO_FETCH_EVERY_MIN, AUTO_FETCH_MAX, DEFAULT_SOURCE_URL, type Settings } from '../common/settings';
import { bg, timeAgo, useInterval } from './hooks';
import { DEFAULT_FILTERS, SIZES, fixedJobParams, jobListParams, type JobFilters } from '../common/job-filters';
import { AgentCard } from './AgentCard';

interface PoolJob {
  id: string;
  url: string;
  title: string;
  company: string;
  location: string | null;
  workModel: string | null;
  /** The link the application is made on (Greenhouse, Ashby… or the company's own site). */
  applyUrl?: string | null;
  salaryText: string | null;
  postedAt: string | null;
  createdAt: string;
  foundedYear: number | null;
  employeeMin: number | null;
  employeeMax: number | null;
  sizeRaw: string | null;
  taskStatus: string | null;
  applicationStatus: string | null;
  /** Its resume for this profile was deleted (and no new one was made). */
  resumeDeleted?: boolean;
  /** Done before with this profile (also when the resume / application was deleted since). */
  resumedBefore?: boolean;
  appliedBefore?: boolean;
  /** This profile applied to the job's company with another job (one application per company): the newest one. */
  companyApplied?: { jobId: string; title: string; status: string; appliedAt: string | null; count: number } | null;
  /** The Auto agent gave up on it (back from the Auto bid tab): the reason. No agent picks it again. */
  autoBidFailed?: string | null;
}

type Filters = JobFilters;

export { fixedJobParams };

/** A color per application site (the same site always looks the same). */
const SITE_COLORS: Record<string, [string, string]> = {
  greenhouse: ['#dcfce7', '#166534'],
  ashby: ['#ede9fe', '#5b21b6'],
  lever: ['#dbeafe', '#1e40af'],
  workday: ['#ffedd5', '#9a3412'],
  bamboohr: ['#ecfccb', '#3f6212'],
  rippling: ['#fef3c7', '#92400e'],
  smartrecruiters: ['#e0f2fe', '#075985'],
  icims: ['#fce7f3', '#9d174d'],
  jobvite: ['#ccfbf1', '#115e59'],
  successfactors: ['#e0e7ff', '#3730a3']
};
export function siteColor(site: string): { background: string; color: string } {
  const known = SITE_COLORS[site];
  if (known) return { background: known[0], color: known[1] };
  if (!site) return { background: '#f1f5f9', color: '#64748b' };
  let h = 0;
  for (const c of site) h = (h * 31 + c.charCodeAt(0)) % 360;
  return { background: `hsl(${h} 70% 92%)`, color: `hsl(${h} 60% 28%)` };
}

const SORTS = {
  posted: 'Newest posted',
  company: 'Company A-Z',
  salary: 'Salary (high first)',
  title: 'Job title A-Z',
  employees: 'Employees (small first)',
  founded: 'Founded (newest first)',
  status: 'Status (New first)'
} as const;
type SortKey = keyof typeof SORTS;

/** "$117K/yr - $216K/yr" -> 117000; "$50/hr" -> 104000 (yearly); unknown -> null */
export function salaryValue(text: string | null): number | null {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/\$?\s*(\d+(?:\.\d+)?)\s*([kKmM])?/);
  if (!m) return null;
  let n = Number(m[1]);
  if (/k/i.test(m[2] ?? '')) n *= 1000;
  if (/m/i.test(m[2] ?? '')) n *= 1_000_000;
  if (/\/\s*h(ou)?r/i.test(text)) n *= 2080;
  else if (/\/\s*mo/i.test(text)) n *= 12;
  return Number.isFinite(n) ? n : null;
}

function statusOf(j: PoolJob): { label: string; cls: string; order: number } {
  if (j.applicationStatus) return { label: j.applicationStatus === 'applied' ? 'Applied' : j.applicationStatus, cls: 'ready', order: 4 };
  if (j.taskStatus === 'ready' || j.taskStatus === 'needs_review') return { label: 'Resume ready', cls: j.taskStatus, order: 3 };
  if (j.taskStatus === 'running') return { label: 'Generating', cls: 'running', order: 2 };
  if (j.taskStatus === 'queued') return { label: 'Queued', cls: 'queued', order: 1 };
  if (j.taskStatus === 'failed') return { label: 'Failed', cls: 'failed', order: 0.5 };
  if (j.appliedBefore) return { label: 'Applied before', cls: 'deleted', order: 0.3 };
  if (j.resumeDeleted) return { label: 'Deleted', cls: 'deleted', order: 0.25 };
  if (j.resumedBefore) return { label: 'Resumed before', cls: 'deleted', order: 0.2 };
  return { label: 'New', cls: 'new', order: 0 };
}

function sizeText(j: PoolJob): string | null {
  if (j.sizeRaw) return j.sizeRaw.replace(/\s*employees?/i, '');
  if (j.employeeMin != null) return `${j.employeeMin}${j.employeeMax ? `-${j.employeeMax}` : '+'}`;
  return null;
}

const postedTime = (j: PoolJob) => new Date(j.postedAt ?? j.createdAt).getTime();

function sortJobs(list: PoolJob[], key: SortKey): PoolJob[] {
  const by = [...list];
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const nullLast = (a: number | null, b: number | null, dir: 1 | -1) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : (a - b) * dir);
  by.sort((a, b) => {
    switch (key) {
      case 'company':
        return text(a.company, b.company) || postedTime(b) - postedTime(a);
      case 'title':
        return text(a.title, b.title);
      case 'salary':
        return nullLast(salaryValue(a.salaryText), salaryValue(b.salaryText), -1);
      case 'employees':
        return nullLast(a.employeeMax ?? a.employeeMin, b.employeeMax ?? b.employeeMin, 1);
      case 'founded':
        return nullLast(a.foundedYear, b.foundedYear, -1);
      case 'status':
        return statusOf(a).order - statusOf(b).order || postedTime(b) - postedTime(a);
      default:
        return postedTime(b) - postedTime(a);
    }
  });
  return by;
}

export function JobsTab({
  profile,
  progress,
  settings,
  update
}: {
  profile: ProfileLite | null;
  progress: BatchProgress | null;
  settings: Settings;
  update: (p: Partial<Settings>) => Promise<void>;
}) {
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [sort, setSort] = useState<SortKey>('posted');
  const [jobs, setJobs] = useState<PoolJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [max, setMax] = useState(100);
  /** The HiringCafe search link being typed (saved with its Save button). */
  const [hcDraft, setHcDraft] = useState(settings.autoFetch.hcUrl);
  useEffect(() => setHcDraft(settings.autoFetch.hcUrl), [settings.autoFetch.hcUrl]);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  /** Jobs skipped because their resume is already made / they are applied: "Make again anyway" makes new versions. */
  const [again, setAgain] = useState<string[]>([]);
  const importing = progress?.mode === 'import' && progress.running;
  const [agentOn, setAgentOn] = useState(false);
  /** "Show deleted": the list shows only the jobs deleted for this profile ("Show again" brings them back). */
  const [deletedView, setDeletedView] = useState(false);
  const deletedRef = useRef(deletedView);
  deletedRef.current = deletedView;
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  useEffect(() => {
    void chrome.storage.local.get(['jobFilters', 'jobSort']).then((r) => {
      if (r.jobFilters) setFilters({ ...DEFAULT_FILTERS, ...(r.jobFilters as Partial<Filters>) });
      if (typeof r.jobSort === 'string' && r.jobSort in SORTS) setSort(r.jobSort as SortKey);
    });
  }, []);

  async function load(f = filtersRef.current, quiet = false) {
    if (!quiet) setLoading(true);
    try {
      const p = jobListParams(f, profile?.id ?? null, 300, deletedRef.current && !!profile);
      const r = await apiCall<{ jobs: PoolJob[] }>(`/jobs?${p.toString()}`);
      setJobs(r.jobs);
      // jobs deleted on the server disappear here too
      setSelected((s) => new Set([...s].filter((id) => r.jobs.some((j) => j.id === id))));
    } catch (e) {
      if (!quiet) setMsg({ kind: 'error', text: toErrorInfo(e).message });
    } finally {
      if (!quiet) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [profile?.id, deletedView]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Delete the selected jobs for this profile (like the Todo tab's Delete): gone from this list, not fetched as new again. */
  async function deleteSelected() {
    setMsg(null);
    if (!profile) return setMsg({ kind: 'error', text: 'Choose a profile at the top first.' });
    const ids = [...selected];
    if (!ids.length) return;
    if (
      !confirm(
        `Delete ${ids.length} job(s) for ${profile.name}?

They leave this list (and the Todo tab), with any resume made for them, and a fetch does not bring them back as new. Other jobs of the same companies still show. "Show deleted" lists them, and "Show again" brings them back.`
      )
    )
      return;
    await act(async () => {
      const r = await apiCall<{ deleted: number; resumes: number; failed: Array<{ jobId: string; message: string }> }>('/jobs/dismiss-bulk', { body: { profileId: profile.id, ids } });
      const failedWhy = [...new Set(r.failed.map((f) => f.message))].join(' ');
      setMsg({
        kind: r.failed.length ? 'warn' : 'ok',
        text: `Deleted ${r.deleted} job(s)${r.resumes ? ` (${r.resumes} resume(s) removed)` : ''}.${r.failed.length ? ` ${r.failed.length} not deleted: ${failedWhy}` : ''}`
      });
      setSelected(new Set());
      void load();
    });
  }

  /** "Show again": the selected deleted jobs lose their mark for this profile and are listed again. */
  async function restoreSelected() {
    setMsg(null);
    if (!profile) return;
    const ids = [...selected];
    if (!ids.length) return;
    await act(async () => {
      const r = await apiCall<{ restored: number }>('/jobs/restore-bulk', { body: { profileId: profile.id, ids } });
      setMsg({ kind: 'ok', text: `${r.restored} job(s) shown again: they are back in the job list.` });
      setSelected(new Set());
      void load();
    });
  }
  // stay in sync with the server (new imports, deleted jobs, status changes)
  useInterval(() => void load(undefined, true), 30_000);
  const wasImporting = useRef(false);
  useEffect(() => {
    if (wasImporting.current && !importing) void load();
    wasImporting.current = !!importing;
  }, [importing]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    const next = { ...filters, [k]: v };
    setFilters(next);
    void chrome.storage.local.set({ jobFilters: next });
  };

  /** Applies right away (no need to press Filter). */
  const setNow = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    const next = { ...filters, [k]: v };
    setFilters(next);
    void chrome.storage.local.set({ jobFilters: next });
    void load(next);
  };

  function clearFilters() {
    setFilters(DEFAULT_FILTERS);
    void chrome.storage.local.set({ jobFilters: DEFAULT_FILTERS });
    void load(DEFAULT_FILTERS);
  }

  const sorted = useMemo(() => sortJobs(jobs, sort), [jobs, sort]);

  function changeSort(k: SortKey) {
    setSort(k);
    void chrome.storage.local.set({ jobSort: k });
  }

  function toggle(id: string) {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ kind: 'ok', text: ok });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    }
  }

  async function generate(force = false, only?: string[]) {
    setMsg(null);
    setAgain([]);
    if (!profile) return setMsg({ kind: 'error', text: 'Choose a profile at the top first.' });
    if (!profile.hasPrompt) return setMsg({ kind: 'error', text: 'This profile has no prompt. Add it in the dashboard.' });
    const ids = only ?? [...selected];
    if (ids.length > LIMITS.batchMax) return setMsg({ kind: 'error', text: `Select at most ${LIMITS.batchMax} jobs at a time.` });
    await act(async () => {
      const r = await apiCall<QueueResult>('/tasks', { body: { profileId: profile.id, jobIds: ids, force } });
      if (r.created.length) await bg({ type: 'runner-kick' });
      const skipped = r.skipped ?? [];
      const company = skipped.filter((x) => x.reason === 'company_applied');
      setMsg({
        kind: r.duplicates.length || skipped.length ? 'warn' : 'ok',
        text:
          `${queueSummary(r)}${r.created.length ? ' Progress: Runner tab.' : ''}` +
          (skipped.some((x) => x.reason === 'ready') ? ' Ready resumes are in the Todo tab.' : '') +
          (company.length
            ? ` Already applied to: ${company
                .slice(0, 3)
                .map((x) => `${x.company} ("${x.appliedTitle}")`)
                .join(', ')}${company.length > 3 ? '…' : ''}.`
            : '')
      });
      setAgain(skipped.map((s) => s.jobId));
      setSelected(new Set());
      void load();
    });
  }

  /** Auto bid: resumes first, then each job is opened and filled up to its Submit button (Bid tab shows progress). */
  async function autoBid() {
    setMsg(null);
    if (!profile) return setMsg({ kind: 'error', text: 'Choose a profile at the top first.' });
    if (!profile.hasPrompt) return setMsg({ kind: 'error', text: 'This profile has no prompt. Add it in the dashboard.' });
    const chosen = jobs.filter((j) => selected.has(j.id));
    if (chosen.length > LIMITS.batchMax) return setMsg({ kind: 'error', text: `Select at most ${LIMITS.batchMax} jobs at a time.` });
    await act(async () => {
      const r = await bg<{ added: number; already: number; total: number; appended: boolean; warnings: string[] }>({
        type: 'bid-start',
        profileId: profile.id,
        profileName: profile.name,
        jobs: chosen.map((j) => ({ jobId: j.id, title: j.title, company: j.company, url: j.url }))
      });
      setMsg({
        kind: r.warnings.length || r.already ? 'warn' : 'ok',
        text:
          `Moved ${r.added} job(s) to the Auto bid tab (${r.total} in it)` +
          (r.already ? `; ${r.already} already there (use "Again" there)` : '') +
          '. They are done one at a time: the resume, then the site. They leave this list (× in the Auto bid tab brings a job back).' +
          (r.warnings.length ? ` ${r.warnings.join(' ')}` : '')
      });
      setSelected(new Set());
      void load(filtersRef.current, true); // they are in the Auto bid tab now
    });
  }

  async function useThisPageForAutoFetch() {
    await act(async () => {
      const r = await bg<{ url: string }>({ type: 'active-tab-url' });
      if (!/jobright\.ai/i.test(r.url)) throw new Error('Open a Jobright job list page in this window first.');
      await update({ autoFetch: { ...settings.autoFetch, url: r.url } });
    }, 'This page is now the source for fetching.');
  }

  /** The HiringCafe search (the link of your filtered search): saved and switched on. An empty link switches it off. */
  async function saveHcUrl(raw: string) {
    let url = raw.trim();
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    await act(
      async () => {
        if (url && !isHiringCafeSearchUrl(url)) {
          throw new Error('This is not a HiringCafe search link. Open hiringcafe.com, set your filters, then copy the address of that page (it has "searchState=" in it).');
        }
        setHcDraft(url);
        await update({ autoFetch: { ...settings.autoFetch, hcUrl: url, hcOn: !!url } });
      },
      url ? 'HiringCafe search saved and switched on: "Fetch now", the Auto-fetch timer and the Auto agent read it too.' : 'HiringCafe link removed (HiringCafe is off).'
    );
  }

  async function useThisHcSearch() {
    const r = await bg<{ url: string }>({ type: 'active-tab-url' }).catch(() => ({ url: '' }));
    if (!isHiringCafeSearchUrl(r.url)) return setMsg({ kind: 'error', text: 'Open your HiringCafe search (with your filters) in this window first.' });
    await saveHcUrl(r.url);
  }

  const af = settings.autoFetch;
  const opts = settings.importOptions;
  const items = progress?.mode === 'import' ? progress.items : [];
  const saved = items.filter((i) => i.status === 'captured').length;
  const failed = items.filter((i) => i.status === 'error').length;
  const skipped = items.filter((i) => i.status === 'skipped').length;

  return (
    <>
      <AgentCard profile={profile} filters={filters} settings={settings} onChange={setAgentOn} />

      <div className="card">
        <b>Fetch jobs (Jobright, HiringCafe)</b>
        <div className="small muted">
          Runs in the background, one board after the other: a small window opens, the newest jobs are read and saved, and the window closes. You don't need to open or refresh the
          boards. Only stay logged in to Jobright in this Chrome. A job on both boards is saved once.
        </div>
        <label className="row small">
          <input type="checkbox" style={{ width: 'auto' }} checked={af.jobright !== false} onChange={(e) => void update({ autoFetch: { ...af, jobright: e.target.checked } })} />
          <b>Jobright</b> "APPLY WITH AUTOFILL" jobs (the list switched to "Most Recent")
        </label>
        <div className="small" style={{ wordBreak: 'break-all' }}>
          Source page: <a href={af.url} target="_blank" rel="noreferrer">{af.url}</a>
          {af.url !== DEFAULT_SOURCE_URL && (
            <>
              {' '}
              <button className="small" onClick={() => void update({ autoFetch: { ...af, url: DEFAULT_SOURCE_URL } })}>
                use Recommended
              </button>
            </>
          )}
        </div>
        <label className="row small" title={af.hcUrl ? '' : 'Save your HiringCafe search link first'}>
          <input type="checkbox" style={{ width: 'auto' }} checked={!!af.hcOn && !!af.hcUrl} disabled={!af.hcUrl} onChange={(e) => void update({ autoFetch: { ...af, hcOn: e.target.checked } })} />
          <b>HiringCafe</b> your search, newest first (its filters are kept as they are)
        </label>
        <div className="row">
          <input
            placeholder="Paste your HiringCafe search link (hiringcafe.com/...?searchState=...)"
            value={hcDraft}
            onChange={(e) => setHcDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveHcUrl(hcDraft)}
            style={{ flex: 1 }}
          />
          <button className="small" onClick={() => void saveHcUrl(hcDraft)} disabled={hcDraft.trim() === af.hcUrl}>
            Save
          </button>
        </div>
        <div className="small muted">
          HiringCafe is read at a person's pace (a few seconds per job). If Cloudflare's "are you human" box shows, you are called: a notification, and the HiringCafe window comes to
          the front. Click the box yourself; the fetch waits 1 min for it and then goes on (or stops, and tries again next time).
        </div>
        <div className="row">
          <select value={max} onChange={(e) => setMax(Number(e.target.value))} style={{ width: 'auto' }}>
            {[25, 50, 100, 200].map((n) => (
              <option key={n} value={n}>
                up to {n} jobs per board
              </option>
            ))}
          </select>
          <button className="primary" onClick={() => void act(() => bg({ type: 'import-from-active', max }))} disabled={!!importing}>
            {importing ? 'Fetching…' : 'Fetch now'}
          </button>
          {importing && (
            <button className="danger" onClick={() => void bg({ type: 'batch-stop' })}>
              Stop
            </button>
          )}
        </div>
        <div className="row small">
          <label className="row">
            <input type="checkbox" style={{ width: 'auto' }} checked={opts.skipUnknownCompany} onChange={(e) => void update({ importOptions: { ...opts, skipUnknownCompany: e.target.checked } })} />
            skip jobs with unknown company data
          </label>
        </div>
        <div className="row">
          <label className="row small grow">
            <input type="checkbox" style={{ width: 'auto' }} checked={af.enabled} onChange={(e) => void update({ autoFetch: { ...af, enabled: e.target.checked } })} />
            <b>Auto-fetch {af.enabled ? 'ON' : 'off'}</b>
          </label>
          <select value={af.everyMin} onChange={(e) => void update({ autoFetch: { ...af, everyMin: Number(e.target.value) } })} style={{ width: 'auto' }}>
            {AUTO_FETCH_EVERY_MIN.map((m) => (
              <option key={m} value={m}>
                every {m} min
              </option>
            ))}
          </select>
          <select value={af.max} onChange={(e) => void update({ autoFetch: { ...af, max: Number(e.target.value) } })} style={{ width: 'auto' }}>
            {AUTO_FETCH_MAX.map((m) => (
              <option key={m} value={m}>
                {m} jobs per board
              </option>
            ))}
          </select>
        </div>
        {progress?.mode === 'import' && (
          <div className="small">
            {progress.auto ? '(auto) ' : ''}
            {progress.message}
            {items.length > 0 && (
              <div className="muted">
                {saved} saved · {skipped} skipped · {failed} failed · {items.length - saved - failed - skipped} left
              </div>
            )}
          </div>
        )}
        <div className="row small">
          <span className="grow" title="The Auto agent does not fetch: it looks at this Jobs list (the jobs Auto-fetch brings) and moves the ones it may bid on to the Auto bid tab">
            Auto agent looks at the Jobs list
          </span>
          <select value={settings.agent.everyMin} onChange={(e) => void update({ agent: { ...settings.agent, everyMin: Number(e.target.value) } })} style={{ width: 'auto' }}>
            {AGENT_EVERY_MIN.map((m) => (
              <option key={m} value={m}>
                every {m} min
              </option>
            ))}
          </select>
        </div>
        {agentOn && !af.enabled && <div className="small warn">The Auto agent is on but Auto-fetch is off: no new jobs come into the list for it. Switch Auto-fetch on.</div>}
        {af.lastRunAt && (
          <div className="small muted">
            Last auto-fetch {timeAgo(af.lastRunAt)}: {af.lastResult}
          </div>
        )}
        <details className="small">
          <summary className="muted">Other source page / debug</summary>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="small" onClick={useThisPageForAutoFetch}>
              Use the Jobright page open in this window as source
            </button>
            <button className="small" onClick={() => void useThisHcSearch()}>
              Use the HiringCafe search open in this window
            </button>
          </div>
        </details>
      </div>

      <div className="card">
        <div className="row">
          <input placeholder="Search title, company, description" value={filters.q} onChange={(e) => set('q', e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void load()} style={{ flex: 1 }} />
          <input
            list="job-sites"
            placeholder="Site: greenhouse, ashby…"
            title="Only jobs applied on this site (Greenhouse, Ashby, Lever, Workday…, or any part of the apply link)"
            value={filters.site}
            onChange={(e) => set('site', e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load()}
            style={{ width: 150 }}
          />
          <datalist id="job-sites">
            {SITE_NAMES.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <button onClick={() => void load()} disabled={loading}>
            {loading ? '…' : 'Filter'}
          </button>
          <button onClick={clearFilters} title="Reset all filters and show all jobs">
            Clear filters
          </button>
        </div>
        <div className="row">
          <select value={filters.postedWithinDays} onChange={(e) => set('postedWithinDays', e.target.value)} style={{ width: 'auto' }} title="Posted within">
            <option value="">Any date</option>
            <option value="1">Last 24 h</option>
            <option value="3">Last 3 days</option>
            <option value="7">Last 7 days</option>
          </select>
          <input type="number" placeholder="Founded ≥" value={filters.foundedMin} onChange={(e) => set('foundedMin', e.target.value)} style={{ width: 95 }} />
          <select value={filters.size} onChange={(e) => set('size', e.target.value)} style={{ width: 'auto' }} title="Employees">
            {Object.keys(SIZES).map((k) => (
              <option key={k} value={k}>
                {k ? `${k} employees` : 'Any size'}
              </option>
            ))}
          </select>
        </div>
        <div className="row small">
          <span className="muted grow">
            {deletedView
              ? 'Shown: the jobs you deleted for this profile. Select them and press "Show again" to bring them back.'
              : 'Shown: remote jobs not done yet for this profile (applied, applied companies, resumed and deleted jobs are hidden).'}
          </span>
          <label className="row small" title="List the jobs deleted for this profile (to show them again)">
            <input type="checkbox" style={{ width: 'auto' }} checked={deletedView} disabled={!profile} onChange={(e) => (setSelected(new Set()), setDeletedView(e.target.checked))} />
            Show deleted
          </label>
        </div>
        <div className="row">
          <span className="small muted">Sort</span>
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as SortKey);
              void chrome.storage.local.set({ jobSort: e.target.value });
            }}
            style={{ width: 'auto', flex: 1 }}
          >
            {Object.entries(SORTS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <label className="row small grow">
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={sorted.length > 0 && selected.size === Math.min(sorted.length, LIMITS.batchMax)}
              onChange={(e) => setSelected(e.target.checked ? new Set(sorted.slice(0, LIMITS.batchMax).map((j) => j.id)) : new Set())}
            />
            {sorted.length} job(s){selected.size ? `, ${selected.size} selected` : ''}
          </label>
          {deletedView ? (
            <button className="primary" onClick={() => void restoreSelected()} disabled={!selected.size || !profile} title="Bring the selected jobs back into the job list">
              Show again ({selected.size})
            </button>
          ) : (
            <>
              <button className="primary" onClick={() => void generate()} disabled={!selected.size || !profile}>
                Generate ({selected.size})
              </button>
              <button onClick={autoBid} disabled={!selected.size || !profile} title="Make the resumes, then open each job and fill the application up to its Submit button">
                Auto bid ({selected.size})
              </button>
              <button
                className="danger"
                onClick={() => void deleteSelected()}
                disabled={!selected.size || !profile}
                title="Delete the selected jobs for this profile: they leave this list and are not fetched as new again (Show deleted brings them back)"
              >
                Delete ({selected.size})
              </button>
            </>
          )}
        </div>
        {msg && <div className={msg.kind}>{msg.text}</div>}
        {again.length > 0 && (
          <div className="row">
            <button
              className="small"
              onClick={() => void generate(true, again)}
              title="Make a NEW resume version for the skipped jobs (for example after you changed the profile prompt)"
            >
              Make again anyway ({again.length})
            </button>
          </div>
        )}
      </div>

      {sorted.length ? (
        <div className="jobs-table-wrap">
          <table className="jobs-table">
            <thead>
              <tr>
                <th />
                <SortHead k="title" label="Job" sort={sort} setSort={changeSort} />
                <SortHead k="company" label="Company" sort={sort} setSort={changeSort} />
                <th>Site</th>
                <th>Location</th>
                <SortHead k="salary" label="Salary" sort={sort} setSort={changeSort} />
                <SortHead k="employees" label="Size" sort={sort} setSort={changeSort} />
                <SortHead k="founded" label="Founded" sort={sort} setSort={changeSort} />
                <SortHead k="posted" label="Posted" sort={sort} setSort={changeSort} />
                <SortHead k="status" label="Status" sort={sort} setSort={changeSort} />
              </tr>
            </thead>
            <tbody>
              {sorted.map((j) => {
                const st = statusOf(j);
                const size = sizeText(j);
                const site = siteOf(j.applyUrl);
                const on = selected.has(j.id);
                const age = Date.now() - postedTime(j);
                return (
                  <tr key={j.id} className={on ? 'on' : undefined} onClick={(e) => (e.target as HTMLElement).closest('a, .site-chip, input') || toggle(j.id)}>
                    <td>
                      <input type="checkbox" style={{ width: 'auto' }} checked={on} onChange={() => toggle(j.id)} />
                    </td>
                    <td className="c-title">
                      {j.url ? (
                        <a href={j.url} target="_blank" rel="noreferrer" title={j.title}>
                          {j.title}
                        </a>
                      ) : (
                        j.title
                      )}
                    </td>
                    <td className="c-company" title={j.company}>
                      {j.company}
                    </td>
                    <td>
                      <span
                        className="site-chip"
                        style={siteColor(site)}
                        title={j.applyUrl ? `Applied on: ${j.applyUrl} (click: only this site)` : 'Apply link not known yet'}
                        onClick={() => site && setNow('site', site)}
                      >
                        {site || '?'}
                      </span>
                    </td>
                    <td className="c-where" title={[j.workModel, j.location].filter(Boolean).join(' · ')}>
                      {j.location || j.workModel || '—'}
                    </td>
                    <td className="c-salary">{j.salaryText || '—'}</td>
                    <td className="c-size">{size ?? '?'}</td>
                    <td className="c-founded">{j.foundedYear ?? '?'}</td>
                    <td className={age < 86_400_000 ? 'c-posted fresh' : age < 3 * 86_400_000 ? 'c-posted recent' : 'c-posted'} title={j.postedAt ? 'Posted' : 'Saved (posted date unknown)'}>
                      {timeAgo(j.postedAt ?? j.createdAt)}
                    </td>
                    <td>
                      <span className={`badge ${st.cls}`}>{st.label}</span>
                      {j.autoBidFailed && (
                        <span className="badge failed" title={`${j.autoBidFailed} The Auto agent will not pick it again; select it and press Auto bid to try it yourself.`}>
                          Auto bid failed
                        </span>
                      )}
                      {j.companyApplied && !j.applicationStatus && (
                        <span
                          className="badge company-applied"
                          title={`${profile?.name ?? 'This profile'} already applied to ${j.company}: "${j.companyApplied.title}" (${j.companyApplied.status}${j.companyApplied.appliedAt ? `, ${timeAgo(j.companyApplied.appliedAt)}` : ''})${j.companyApplied.count > 1 ? ` and ${j.companyApplied.count - 1} more job(s)` : ''}. One application per company: no resume is made for it and Auto bid skips it.`}
                        >
                          Company applied
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        !loading && <div className="card muted">No jobs match. Import some from Jobright, or click Clear filters.</div>
      )}
    </>
  );
}

/** A column title that sorts the table by it (the current sort is underlined). */
function SortHead({ k, label, sort, setSort }: { k: SortKey; label: string; sort: SortKey; setSort: (k: SortKey) => void }) {
  return (
    <th className={sort === k ? 'sorted' : undefined} title={`Sort: ${SORTS[k]}`} onClick={() => setSort(k)}>
      {label}
    </th>
  );
}
