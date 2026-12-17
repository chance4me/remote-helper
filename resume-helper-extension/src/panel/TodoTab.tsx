import { useEffect, useState } from 'react';
import { SITE_NAMES, TASK_STATUS_LABELS, onSite, siteOf, toErrorInfo, type TaskStatus } from 'resume-helper-shared';
import { apiCall, openServerFile } from '../common/api';
import { bg, timeAgo, useInterval } from './hooks';
import { siteColor } from './JobsTab';

export interface TodoRow {
  id: string;
  status: TaskStatus;
  step: string;
  title: string;
  company: string;
  jobId: string;
  jobUrl: string;
  applyUrl: string | null;
  profileId: string;
  profileName: string;
  profileColor: string;
  resumeVersionId: string | null;
  pdfFileId: string | null;
  docxFileId: string | null;
  lastErrorCode: string | null;
  lastError: string | null;
  applicationStatus: string | null;
  createdAt: string;
  /** Its resume files are gone from the server's storage folder (deleted by hand): it is made again. */
  resumeMissing?: boolean;
  /** This profile already applied to this company with another job: the newest one and how many. Null = none. */
  companyApplied?: { jobId: string; title: string; status: string; appliedAt: string | null; count: number } | null;
}

/** The words of the "company applied" mark: 'Pat Lee already applied to Acme: "Data Analyst" (applied, 3d ago).' */
export function companyAppliedText(r: Pick<TodoRow, 'company' | 'profileName' | 'companyApplied'>): string | null {
  const c = r.companyApplied;
  if (!c) return null;
  const when = c.appliedAt ? `, ${timeAgo(c.appliedAt)}` : '';
  const more = c.count > 1 ? ` and ${c.count - 1} more job(s)` : '';
  return `${r.profileName} already applied to ${r.company}: "${c.title}" (${c.status}${when})${more}.`;
}

interface TaskEvent {
  id: number;
  at: string;
  step: string;
  message: string;
}

/** Keep only the newest task for each job + profile (rows come newest first). */
export function latestPerJob<T extends { jobId: string; profileId: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = `${r.jobId}:${r.profileId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const isOpen = (s: TaskStatus) => s === 'queued' || s === 'running';

/** Progress log of one task, like the Generate tab; refreshes while the task runs. */
function TaskLog({ id, status }: { id: string; status: TaskStatus }) {
  const [events, setEvents] = useState<TaskEvent[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () =>
    apiCall<{ task: { events: TaskEvent[] } }>(`/tasks/${id}`)
      .then((r) => {
        setEvents(r.task.events);
        setErr(null);
      })
      .catch((e) => setErr(toErrorInfo(e).message));
  useInterval(load, isOpen(status) ? 2000 : 30000);
  if (err) return <div className="error small">{err}</div>;
  if (!events) return <div className="small muted">Loading log…</div>;
  if (!events.length) return <div className="small muted">No log yet.</div>;
  return (
    <ul className="events">
      {events.map((e) => (
        <li key={e.id}>
          <span className="t">{new Date(e.at).toLocaleTimeString()}</span>
          <b>{e.step}</b> {e.message}
        </li>
      ))}
    </ul>
  );
}

/** Not-applied first (newest first), then the ones applied today. */
export function todoOrder<T extends { applicationStatus: string | null }>(rows: T[]): T[] {
  return [...rows.filter((r) => !r.applicationStatus), ...rows.filter((r) => r.applicationStatus)];
}

/** Jobs to apply to: resumes being made or ready, not yet applied (applied jobs are not listed). */
export function TodoTab({ onAutoBid }: { onAutoBid?: () => void } = {}) {
  const [rows, setRows] = useState<TodoRow[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [openLogs, setOpenLogs] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  /** Only jobs applied on this site (greenhouse, ashby… or any part of the apply link); '' = all. */
  const [site, setSiteState] = useState('');
  useEffect(() => {
    void chrome.storage.local.get('todoSite').then((r) => typeof r.todoSite === 'string' && setSiteState(r.todoSite));
  }, []);
  const setSite = (v: string) => {
    setSiteState(v);
    void chrome.storage.local.set({ todoSite: v });
  };

  const load = () =>
    apiCall<{ tasks: TodoRow[] }>('/tasks?mine=1&todo=1&limit=200')
      .then((r) => {
        // applied jobs are done: not listed (Applications page / dashboard has them, also to undo)
        setRows(latestPerJob(r.tasks).filter((t) => !t.applicationStatus));
        setError(null);
      })
      .catch((e) => setError(toErrorInfo(e).message));
  useInterval(load, 5000);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      void load();
    } catch (e) {
      setError(toErrorInfo(e).message);
    }
  }
  async function discard(r: TodoRow) {
    if (
      !confirm(
        `Delete "${r.title}" @ ${r.company} from your Todo for ${r.profileName}?\n\nIts resume (PDF + DOCX), resume tasks and cover letter are deleted. The job is marked deleted: fetching jobs does not bring it back (tick "hide resume deleted" in the Jobs tab). This cannot be undone.`
      )
    )
      return;
    setBusy(r.id);
    try {
      const res = await apiCall<{ resumes: number }>(`/tasks/${r.id}/discard`, { body: {} });
      setRows((list) => list.filter((x) => !(x.jobId === r.jobId && x.profileId === r.profileId)));
      setInfo(`Deleted "${r.title}": ${res.resumes} resume(s); the job is marked deleted.`);
      void load();
    } catch (e) {
      setError(toErrorInfo(e).message);
    }
    setBusy(null);
  }

  /** Delete every selected job (not applied, not being made) at once. */
  async function discardSelected() {
    const list = toDelete;
    if (!list.length) return setError('Select jobs to delete first (applied jobs and resumes being made cannot be deleted).');
    if (!confirm(`Delete ${list.length} job(s) from your Todo?\n\nTheir resumes (PDF + DOCX), resume tasks and cover letters are deleted, and the jobs are marked deleted (they do not come back when jobs are fetched). This cannot be undone.`)) return;
    setBusy('bulk');
    setError(null);
    setInfo(null);
    try {
      const res = await apiCall<{ deleted: number; resumes: number; failed: Array<{ taskId: string; message: string }> }>('/tasks/discard-bulk', { body: { ids: list.map((r) => r.id) } });
      const gone = new Set(list.filter((r) => !res.failed.some((f) => f.taskId === r.id)).map((r) => `${r.jobId}:${r.profileId}`));
      setRows((all) => all.filter((x) => !gone.has(`${x.jobId}:${x.profileId}`)));
      setPicked(new Set());
      setInfo(`Deleted ${res.deleted} job(s) (${res.resumes} resume(s)); they are marked deleted.`);
      if (res.failed.length) setError(`${res.failed.length} not deleted: ${res.failed.map((f) => f.message).filter((m, i, a) => a.indexOf(m) === i).join(' ')}`);
      void load();
    } catch (e) {
      setError(toErrorInfo(e).message);
    }
    setBusy(null);
  }

  const toggleLog = (id: string) =>
    setOpenLogs((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function toggleApplied(r: TodoRow) {
    setBusy(r.id);
    await act(() =>
      r.applicationStatus
        ? apiCall('/applications/unapply', { body: { jobId: r.jobId, profileId: r.profileId } })
        : apiCall('/applications', { body: { jobId: r.jobId, profileId: r.profileId, status: 'applied', resumeVersionId: r.resumeVersionId } })
    );
    setBusy(null);
  }

  /** The rows shown (the site search): selecting, Auto bid and Delete act only on these. */
  const shown = site.trim() ? rows.filter((r) => onSite(r.applyUrl, site)) : rows;
  const todo = shown.filter((r) => !r.applicationStatus);
  const ready = todo.filter((r) => r.pdfFileId).length;
  /**
   * Rows Auto bid can take: a ready resume (also applied ones: they are done once more), or a resume whose files are
   * gone (Auto bid makes it again). Not while the resume is being made.
   */
  const canBid = (r: TodoRow) => (!!r.pdfFileId || !!r.resumeMissing) && !isOpen(r.status);
  /** Rows that can be deleted: not applied, not being made right now. */
  const canDelete = (r: TodoRow) => !r.applicationStatus && r.status !== 'running';
  const selectable = (r: TodoRow) => canBid(r) || canDelete(r);
  const chosen = shown.filter((r) => picked.has(r.id) && canBid(r));
  /** At a company this profile already applied to (one application per company). */
  const orange = shown.filter((r) => r.companyApplied && !r.applicationStatus);
  const toDelete = shown.filter((r) => picked.has(r.id) && canDelete(r));
  const allSelectable = shown.filter(selectable);
  const togglePick = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  /** Auto bid the selected jobs with the resumes they already have (one profile per run). */
  async function autoBid() {
    setInfo(null);
    setError(null);
    const profiles = [...new Set(chosen.map((r) => r.profileId))];
    if (!chosen.length) return setError('Select jobs with a ready resume first.');
    if (profiles.length > 1) return setError('Auto bid runs one profile at a time: select jobs of one profile.');
    const p = chosen[0]!;
    const skipsCompany = chosen.filter((x) => x.companyApplied && !x.applicationStatus).length;
    try {
      const r = await bg<{ added: number; already: number; total: number; appended: boolean; warnings: string[] }>({
        type: 'bid-start',
        profileId: p.profileId,
        profileName: p.profileName,
        jobs: chosen.map((x) => ({
          jobId: x.jobId,
          title: x.title,
          company: x.company,
          url: x.applyUrl || x.jobUrl,
          // resume files gone: no resume is passed, so Auto bid makes it again
          ...(x.pdfFileId ? { taskId: x.id, pdfFileId: x.pdfFileId, docxFileId: x.docxFileId, resumeVersionId: x.resumeVersionId } : {}),
          // applied already: you chose it, so it is done once more
          ...(x.applicationStatus ? { force: true } : {})
        }))
      });
      setPicked(new Set());
      setInfo(
        (r.appended ? `Added ${r.added} job(s) to the Auto bid line` : `Auto bid started with ${r.added} job(s)`) +
          (r.already ? `; ${r.already} already in the list` : '') +
          ' (their resumes are reused).' +
          (skipsCompany ? ` ${skipsCompany} of them are at a company already applied to (orange): Auto bid skips and deletes them (one application per company).` : '') +
          (r.warnings.length ? ` ${r.warnings.join(' ')}` : '')
      );
      onAutoBid?.();
    } catch (e) {
      setError(toErrorInfo(e).message);
    }
  }
  return (
    <>
      {error && <div className="error">{error}</div>}
      {info && <div className="ok">{info}</div>}
      <div className="small muted">
        {todo.length} to do · {ready} with a resume ready
        {orange.length ? (
          <>
            {' · '}
            {orange.length} at a company already applied to (orange: one application per company, Auto bid skips them){' '}
            {orange.some(canDelete) && (
              <button
                className="small"
                title="Select the orange jobs (then press Delete selected to remove them from your Todo)"
                onClick={() => setPicked(new Set(orange.filter(canDelete).map((r) => r.id)))}
              >
                Select them
              </button>
            )}
          </>
        ) : (
          ''
        )}
        {site.trim() ? ` (only ${site.trim()} jobs; ${rows.length} in all)` : ''}. Click a title to open the job site (then use the Apply tab or click a field to autofill); after applying
        press <b>Mark applied</b>: applied jobs leave this list.
      </div>
      <div className="row">
        <input
          list="todo-sites"
          placeholder="Site: greenhouse, ashby… (empty = all sites)"
          title="Show only the jobs applied on this site (Greenhouse, Ashby, Lever, Workday…, or any part of the apply link). Select all / Auto bid then take only these."
          value={site}
          onChange={(e) => {
            setSite(e.target.value);
            setPicked(new Set());
          }}
          style={{ flex: 1 }}
        />
        <datalist id="todo-sites">
          {[...new Set([...rows.map((r) => siteOf(r.applyUrl)).filter(Boolean), ...SITE_NAMES])].map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {site && (
          <button
            className="small"
            onClick={() => {
              setSite('');
              setPicked(new Set());
            }}
          >
            All sites
          </button>
        )}
      </div>
      {allSelectable.length > 0 && (
        <div className="row small" style={{ flexWrap: 'wrap', gap: 6 }}>
          <label className="row">
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={picked.size > 0 && allSelectable.every((r) => picked.has(r.id))}
              onChange={(e) => setPicked(e.target.checked ? new Set(allSelectable.map((r) => r.id)) : new Set())}
            />{' '}
            select all
          </label>
          <button className="small" onClick={() => setPicked(new Set(shown.filter((r) => canBid(r) && !r.applicationStatus).map((r) => r.id)))} title="Select the jobs whose resume is ready and that are not applied">
            select ready
          </button>
          <div className="grow" />
          <button className="danger" disabled={!toDelete.length || busy === 'bulk'} onClick={() => void discardSelected()} title="Not bidding these jobs: delete their resumes; the jobs are marked deleted">
            Delete selected ({toDelete.length})
          </button>
          <button className="primary" disabled={!chosen.length} onClick={() => void autoBid()} title="Apply automatically with the resumes already made (one job at a time, stops before Submit). Applied jobs are done once more.">
            Auto bid selected ({chosen.length})
          </button>
        </div>
      )}
      {!rows.length && !error && <div className="muted">Nothing to do. Generate resumes from the Jobs or Generate tab.</div>}
      {rows.length > 0 && !shown.length && <div className="muted">No job in your Todo is applied on "{site}".</div>}
      <ul className="list">
        {shown.map((r) => (
          <li key={r.id} className={r.companyApplied ? 'company-applied' : undefined} style={r.applicationStatus ? { opacity: 0.7 } : undefined}>
            <div className="row">
              {selectable(r) && <input type="checkbox" style={{ width: 'auto' }} checked={picked.has(r.id)} onChange={() => togglePick(r.id)} title="Select (Auto bid / Delete)" />}
              {r.applicationStatus ? (
                <span className="badge ready">Applied ✓</span>
              ) : r.resumeMissing ? (
                <span className="badge failed" title="The resume files were deleted from the server folder: Auto bid or Make again makes a new one">
                  Resume files missing
                </span>
              ) : (
                <span className={`badge ${r.status}`}>{TASK_STATUS_LABELS[r.status]}</span>
              )}
              <a
                className="title-line grow"
                href={r.applyUrl || r.jobUrl}
                target="_blank"
                rel="noreferrer"
                title="Open the job site (linked for autofill)"
                onClick={(e) => {
                  e.preventDefault();
                  void act(() =>
                    bg({ type: 'af-open', jobId: r.jobId, profileId: r.profileId, url: r.applyUrl || r.jobUrl, title: r.title, company: r.company, profileName: r.profileName })
                  );
                }}
              >
                {r.title}
              </a>
              {r.companyApplied && (
                <span className="badge company-applied" title={companyAppliedText(r) ?? ''}>
                  Company applied{r.companyApplied.count > 1 ? ` ×${r.companyApplied.count}` : ''}
                </span>
              )}
              <span className="small muted">{timeAgo(r.createdAt)}</span>
            </div>
            {r.companyApplied && <div className="small company-applied-note">⚠ {companyAppliedText(r)}</div>}
            <div className="small muted">
              <span className="site-chip" style={siteColor(siteOf(r.applyUrl))} title={r.applyUrl ? `Applied on: ${r.applyUrl} (click: only this site)` : 'Apply link not known yet'} onClick={() => siteOf(r.applyUrl) && setSite(siteOf(r.applyUrl))}>
                {siteOf(r.applyUrl) || 'site ?'}
              </span>{' '}
              {r.company} · <span style={{ color: r.profileColor }}>●</span> {r.profileName}
              {isOpen(r.status) && r.step ? ` · ${r.step}` : ''}
              {r.status === 'failed' && (r.lastError || r.lastErrorCode) ? ` · ${r.lastError || r.lastErrorCode}` : ''}
            </div>
            <div className="row">
              {r.pdfFileId && (
                <button className="small" onClick={() => act(() => openServerFile(r.pdfFileId!))}>
                  PDF
                </button>
              )}
              {r.docxFileId && (
                <button className="small" onClick={() => act(() => openServerFile(r.docxFileId!))}>
                  DOCX
                </button>
              )}
              {r.status === 'failed' && (
                <button className="small" onClick={() => act(() => apiCall(`/tasks/${r.id}/retry`, { body: {} }))}>
                  Retry
                </button>
              )}
              {r.resumeMissing && (
                <button className="small primary" onClick={() => act(() => apiCall('/tasks', { body: { profileId: r.profileId, jobIds: [r.jobId] } }))} title="Make the resume again (its files are gone)">
                  Make again
                </button>
              )}
              {isOpen(r.status) && (
                <button className="small danger" onClick={() => act(() => apiCall(`/tasks/${r.id}/cancel`, { body: {} }))}>
                  Cancel
                </button>
              )}
              <button className="small" onClick={() => toggleLog(r.id)}>
                {openLogs.has(r.id) ? 'Hide log' : 'Log'}
              </button>
              {!r.applicationStatus && (
                <button className="small danger" disabled={busy === r.id || r.status === 'running'} title={r.status === 'running' ? 'Cancel it first' : 'Not bidding this job: delete it with its resume'} onClick={() => void discard(r)}>
                  Delete
                </button>
              )}
              <div className="grow" />
              {(r.pdfFileId || r.applicationStatus) && (
                <button className={r.applicationStatus ? 'small danger' : 'small primary'} disabled={busy === r.id} onClick={() => void toggleApplied(r)}>
                  {r.applicationStatus ? 'Cancel applied' : 'Mark applied'}
                </button>
              )}
            </div>
            {openLogs.has(r.id) && <TaskLog id={r.id} status={r.status} />}
          </li>
        ))}
      </ul>
    </>
  );
}
