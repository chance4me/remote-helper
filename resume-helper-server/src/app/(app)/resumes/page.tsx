'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ErrorBox, ProfileSelect, ProfileTag } from '@/components/ui';
import { ResumeLinks } from '@/components/resume-files';
import { api, fmtDate, qs, useApi } from '@/lib/api';

interface ResumeRow {
  id: string;
  createdAt: string;
  /** Finished (page count known): the PDF / DOCX can be made in the browser. */
  ready: boolean;
  pageCount: number | null;
  warnings: string[];
  needsReview: boolean;
  promptVersion: number;
  taskId: string | null;
  jobId: string;
  title: string;
  company: string;
  profileId: string;
  profileName: string;
  profileColor: string;
}

export default function ResumesPage() {
  const [profileId, setProfileId] = useState('');
  const { data, error, reload } = useApi<{ resumes: ResumeRow[] }>(`/resumes${qs({ profileId })}`, 10000);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  async function remove(ids: string[]) {
    if (!ids.length) return;
    if (!confirm(`Delete ${ids.length} resume(s)? The PDF and DOCX files are removed from the server. This cannot be undone.`)) return;
    setMsg(null);
    setErr(null);
    try {
      const r = await api<{ deleted: number; keptApplied: number }>('/resumes/bulk-delete', { body: { ids } });
      setMsg(
        `Deleted ${r.deleted} resume(s).` +
          (r.keptApplied ? ` Kept ${r.keptApplied}: the job is applied — delete its application first (Applications page), then the resume.` : '')
      );
      setSelected(new Set());
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function markApplied(r: ResumeRow) {
    setMsg(null);
    setErr(null);
    try {
      const res = await api<{ id: string; created: boolean }>('/applications', {
        body: { jobId: r.jobId, profileId: r.profileId, status: 'applied', resumeVersionId: r.id }
      });
      setMsg(res.created ? `Marked "${r.title}" as applied.` : `"${r.title}" was already in Applications.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const rows = data?.resumes ?? [];
  return (
    <div>
      <h1>Resumes</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <ProfileSelect value={profileId} onChange={setProfileId} allowAll />
        <button className="danger" disabled={!selected.size} onClick={() => remove([...selected])}>
          Delete selected ({selected.size})
        </button>
        <span className="small muted">Files are saved on the server under storage/resumes/…</span>
      </div>
      <ErrorBox error={error || err} />
      {msg && <div className="ok">{msg}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={rows.length > 0 && selected.size === rows.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                />
              </th>
              <th>Created</th>
              <th>Job</th>
              <th>Profile</th>
              <th>Files</th>
              <th>Pages</th>
              <th>Warnings</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <input
                    type="checkbox"
                    checked={selected.has(r.id)}
                    onChange={() =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (n.has(r.id)) n.delete(r.id);
                        else n.add(r.id);
                        return n;
                      })
                    }
                  />
                </td>
                <td className="small">{fmtDate(r.createdAt)}</td>
                <td>
                  {r.taskId ? <Link href={`/tasks/${r.taskId}`}>{r.title}</Link> : r.title}
                  <div className="small muted">{r.company}</div>
                </td>
                <td>
                  <ProfileTag name={r.profileName} color={r.profileColor} />
                </td>
                <td>
                  <ResumeLinks resumeId={r.ready ? r.id : null} />
                </td>
                <td>{r.pageCount ?? '—'}</td>
                <td className="small" style={{ maxWidth: 300 }}>
                  {r.needsReview && <span className="badge needs_review">Needs review</span>}{' '}
                  {r.warnings.map((w, i) => (
                    <div key={i} className="muted">
                      {w}
                    </div>
                  ))}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="small" onClick={() => markApplied(r)} disabled={!r.ready}>
                    Mark applied
                  </button>{' '}
                  <button className="small danger" onClick={() => remove([r.id])}>
                    Delete
                  </button>
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={8} className="muted">
                  No resumes yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
