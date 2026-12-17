'use client';

import Link from 'next/link';
import { useState } from 'react';
import { queueSummary, type QueueResult } from 'resume-helper-shared';
import { ErrorBox, Field, ProfileSelect, useMe } from '@/components/ui';
import { api, fmtDate, qs, useApi } from '@/lib/api';

interface JobRow {
  id: string;
  source: string;
  url: string;
  title: string;
  company: string;
  location: string | null;
  workModel: string | null;
  salaryText: string | null;
  createdAt: string;
  foundedYear: number | null;
  employeeMin: number | null;
  employeeMax: number | null;
  sizeRaw: string | null;
}

const SIZE_PRESETS: Record<string, [string, string]> = {
  '': ['', ''],
  '1-50': ['1', '50'],
  '1-500': ['1', '500'],
  '51-200': ['51', '200'],
  '201-500': ['201', '500'],
  '501-1000': ['501', '1000'],
  '1000+': ['1000', '']
};

const EMPTY_FILTERS = { q: '', company: '', foundedMin: '', foundedMax: '', employeesMin: '', employeesMax: '', includeUnknown: false, workModel: '' };

export default function JobsPage() {
  const me = useMe();
  const [f, setF] = useState(EMPTY_FILTERS);
  const [applied, setApplied] = useState(f);
  const { data, error, loading, reload } = useApi<{ jobs: JobRow[] }>(`/jobs${qs({ ...applied, limit: 300 })}`);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [profileId, setProfileId] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [manual, setManual] = useState({ title: '', company: '', url: '', description: '' });
  const [showManual, setShowManual] = useState(false);
  const [withResumes, setWithResumes] = useState(false);
  /** Jobs skipped because their resume is already made / they are applied ("Make again anyway"). */
  const [again, setAgain] = useState<string[]>([]);

  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const jobs = data?.jobs ?? [];
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function generate(ids: string[], force = false) {
    setMsg(null);
    setAgain([]);
    if (!profileId) return setMsg({ kind: 'error', text: 'Choose a profile first.' });
    if (!ids.length) return setMsg({ kind: 'error', text: 'Select at least one job.' });
    if (ids.length > 50) return setMsg({ kind: 'error', text: 'A batch can have at most 50 jobs.' });
    try {
      const r = await api<QueueResult>('/tasks', { body: { profileId, jobIds: ids, force } });
      const skipped = r.skipped ?? [];
      setMsg({
        kind: r.duplicates.length || skipped.length ? 'warn' : 'ok',
        text:
          `${queueSummary(r)}${r.created.length ? ' The extension runner picks them up.' : ''}` +
          (skipped.some((x) => x.reason === 'ready') ? ' Ready resumes are on the Resumes page.' : '') +
          (skipped.some((x) => x.reason === 'company_applied')
            ? ` Already applied to: ${skipped
                .filter((x) => x.reason === 'company_applied')
                .slice(0, 3)
                .map((x) => `${x.company} ("${x.appliedTitle}")`)
                .join(', ')}.`
            : '')
      });
      setAgain(skipped.map((s) => s.jobId));
      setSelected(new Set());
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    }
  }

  async function deleteSelected() {
    const ids = [...selected];
    if (!ids.length) return;
    const warning = withResumes
      ? `Delete ${ids.length} job(s) AND their resumes (PDF/DOCX)? This cannot be undone. Jobs with an active application or a resume being made are kept.`
      : `Delete ${ids.length} job(s)? Jobs that have a resume, a queued resume or an active application are kept.`;
    if (!confirm(warning)) return;
    setMsg(null);
    try {
      const r = await api<{ deleted: number; keptWithResume: number; keptWithApplication: number; keptRunning: number }>('/jobs/bulk-delete', {
        body: { ids, withResumes }
      });
      const parts = [
        r.keptWithResume ? `${r.keptWithResume} with a resume` : '',
        r.keptWithApplication ? `${r.keptWithApplication} applied (delete the application first, on the Applications page)` : '',
        r.keptRunning ? `${r.keptRunning} with a resume being made` : ''
      ].filter(Boolean);
      setMsg({ kind: parts.length ? 'warn' : 'ok', text: `Deleted ${r.deleted} job(s).${parts.length ? ` Kept: ${parts.join(', ')}.` : ''}` });
      setWithResumes(false);
      setSelected(new Set());
      void reload();
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    }
  }

  async function addManual() {
    try {
      await api('/jobs/capture', { body: { source: 'manual', ...manual } });
      setManual({ title: '', company: '', url: '', description: '' });
      setShowManual(false);
      void reload();
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    }
  }

  return (
    <div>
      <h1>Jobs</h1>
      <div className="card">
        <div className="row">
          <Field label="Search (title, company, description)">
            <input value={f.q} onChange={(e) => set('q', e.target.value)} placeholder="e.g. React Native" />
          </Field>
          <Field label="Company">
            <input value={f.company} onChange={(e) => set('company', e.target.value)} />
          </Field>
          <Field label="Founded from">
            <input type="number" style={{ width: 100 }} value={f.foundedMin} onChange={(e) => set('foundedMin', e.target.value)} placeholder="2015" />
          </Field>
          <Field label="Founded to">
            <input type="number" style={{ width: 100 }} value={f.foundedMax} onChange={(e) => set('foundedMax', e.target.value)} />
          </Field>
          <Field label="Employees preset">
            <select
              onChange={(e) => {
                const [a, b] = SIZE_PRESETS[e.target.value]!;
                setF((p) => ({ ...p, employeesMin: a, employeesMax: b }));
              }}
            >
              {Object.keys(SIZE_PRESETS).map((k) => (
                <option key={k} value={k}>
                  {k || 'Any size'}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Employees min">
            <input type="number" style={{ width: 90 }} value={f.employeesMin} onChange={(e) => set('employeesMin', e.target.value)} />
          </Field>
          <Field label="Employees max">
            <input type="number" style={{ width: 90 }} value={f.employeesMax} onChange={(e) => set('employeesMax', e.target.value)} />
          </Field>
          <Field label="Work model">
            <select value={f.workModel} onChange={(e) => set('workModel', e.target.value)}>
              <option value="">Any</option>
              <option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option>
              <option value="site">On-site</option>
            </select>
          </Field>
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={f.includeUnknown} onChange={(e) => set('includeUnknown', e.target.checked)} /> include unknown company data
          </label>
          <button className="primary" onClick={() => setApplied(f)}>
            Filter
          </button>
          <button
            onClick={() => {
              setF(EMPTY_FILTERS);
              setApplied(EMPTY_FILTERS);
            }}
          >
            Clear filters
          </button>
        </div>
      </div>

      <div className="card">
        <div className="row">
          <Field label="Profile">
            <ProfileSelect value={profileId} onChange={setProfileId} />
          </Field>
          <button className="primary" onClick={() => generate([...selected])} disabled={!selected.size}>
            Generate resumes ({selected.size})
          </button>
          {me?.user.role === 'admin' && (
            <>
              <button className="danger" onClick={deleteSelected} disabled={!selected.size}>
                Delete selected ({selected.size})
              </button>
              <label className="row small" title="Off (safe): jobs that have a resume are kept. On: their resumes are deleted too.">
                <input type="checkbox" checked={withResumes} onChange={(e) => setWithResumes(e.target.checked)} style={{ width: 'auto' }} />
                also delete their resumes
              </label>
            </>
          )}
          <div className="grow" />
          <button onClick={() => setShowManual((v) => !v)}>{showManual ? 'Close' : 'Add a job by hand'}</button>
        </div>
        {msg && <div className={msg.kind}>{msg.text}</div>}
        {again.length > 0 && (
          <button
            className="small"
            onClick={() => generate(again, true)}
            title="Make a NEW resume version for the skipped jobs (for example after you changed the profile prompt)"
          >
            Make again anyway ({again.length})
          </button>
        )}
        {showManual && (
          <div style={{ marginTop: 12 }}>
            <div className="grid2">
              <Field label="Job title *">
                <input value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} />
              </Field>
              <Field label="Company">
                <input value={manual.company} onChange={(e) => setManual({ ...manual, company: e.target.value })} />
              </Field>
              <Field label="Job URL">
                <input value={manual.url} onChange={(e) => setManual({ ...manual, url: e.target.value })} />
              </Field>
            </div>
            <Field label="Job description *">
              <textarea value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} />
            </Field>
            <button className="primary" style={{ marginTop: 8 }} onClick={addManual} disabled={!manual.title.trim() || !manual.description.trim()}>
              Save job
            </button>
          </div>
        )}
      </div>

      <ErrorBox error={error} />
      {loading && !data ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={jobs.length > 0 && selected.size === jobs.length}
                    onChange={(e) => setSelected(e.target.checked ? new Set(jobs.map((j) => j.id)) : new Set())}
                  />
                </th>
                <th>Title</th>
                <th>Company</th>
                <th>Founded</th>
                <th>Employees</th>
                <th>Location / model</th>
                <th>Salary</th>
                <th>Captured</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>
                    <input type="checkbox" checked={selected.has(j.id)} onChange={() => toggle(j.id)} />
                  </td>
                  <td>
                    {j.url ? (
                      <a href={j.url} target="_blank" rel="noreferrer">
                        {j.title}
                      </a>
                    ) : (
                      j.title
                    )}
                    <div className="small muted">{j.source}</div>
                  </td>
                  <td>{j.company}</td>
                  <td>{j.foundedYear ?? <span className="muted">?</span>}</td>
                  <td>{j.sizeRaw ?? (j.employeeMin != null ? `${j.employeeMin}${j.employeeMax ? `-${j.employeeMax}` : '+'}` : <span className="muted">?</span>)}</td>
                  <td>
                    {j.location}
                    {j.workModel ? <div className="small muted">{j.workModel}</div> : null}
                  </td>
                  <td className="small">{j.salaryText}</td>
                  <td className="small">{fmtDate(j.createdAt)}</td>
                </tr>
              ))}
              {!jobs.length && (
                <tr>
                  <td colSpan={8} className="muted">
                    No jobs yet. Capture jobs from Jobright with the extension, or add one by hand.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted">
        Tip: generated resumes appear under <Link href="/tasks">Tasks</Link> and <Link href="/resumes">Resumes</Link>.
      </p>
    </div>
  );
}
