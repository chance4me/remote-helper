'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { APP_STATUSES, APP_STATUS_LABELS } from 'resume-helper-shared';
import { Badge, ErrorBox, Field, ProfileSelect, ProfileTag, useMe } from '@/components/ui';
import { ResumeLinks } from '@/components/resume-files';
import { api, fmtDate, localTz, qs, useApi } from '@/lib/api';

interface AppRow {
  id: string;
  status: string;
  appliedAt: string | null;
  createdAt: string;
  deletedAt: string | null;
  overview: string;
  jobId: string;
  title: string;
  company: string;
  jobUrl: string;
  profileName: string;
  profileColor: string;
  bidderEmail: string;
  /** The resume, once finished (the PDF / DOCX are made in the browser). */
  readyResumeId: string | null;
}

type SortKey = 'applied' | 'title' | 'company' | 'profile' | 'status' | 'bidder' | 'resume';

function sortRows(rows: AppRow[], key: SortKey, dir: 1 | -1): AppRow[] {
  const val = (r: AppRow): string | number => {
    switch (key) {
      case 'applied':
        return new Date(r.appliedAt ?? r.createdAt).getTime();
      case 'title':
        return r.title.toLowerCase();
      case 'company':
        return r.company.toLowerCase();
      case 'profile':
        return r.profileName.toLowerCase();
      case 'status':
        return APP_STATUSES.indexOf(r.status as (typeof APP_STATUSES)[number]);
      case 'bidder':
        return r.bidderEmail.toLowerCase();
      case 'resume':
        return r.readyResumeId ? 1 : 0;
    }
  };
  return [...rows].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  });
}

export default function ApplicationsPage() {
  const me = useMe();
  const router = useRouter();
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'applied', dir: -1 });
  const [f, setF] = useState({ q: '', company: '', status: '', profileId: '', from: '', to: '' });
  const [applied, setApplied] = useState(f);
  const [trash, setTrash] = useState(false);
  const { data, error, reload } = useApi<{ applications: AppRow[] }>(`/applications${qs({ ...applied, trash, tz: localTz() })}`);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const rows = useMemo(() => sortRows(data?.applications ?? [], sort.key, sort.dir), [data, sort]);
  const Th = ({ k, children }: { k: SortKey; children: string }) => (
    <th className="sort" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? ((-s.dir) as 1 | -1) : k === 'applied' ? -1 : 1 }))}>
      {children}
      {sort.key === k && <span className="arrow">{sort.dir === 1 ? '▲' : '▼'}</span>}
    </th>
  );

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function deleteSelected(ids: string[]) {
    if (!ids.length) return;
    if (!confirm(`Move ${ids.length} application(s) to the trash? You can restore them for 30 days.`)) return;
    setErr(null);
    try {
      await api('/applications/bulk-delete', { body: { ids } });
      setSelected(new Set());
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function emptyTrash() {
    if (!confirm('Permanently delete everything in the trash, with its resume files, status history and task log? This cannot be undone.')) return;
    setErr(null);
    try {
      const r = await api<{ applications: number; resumes: number; tasks: number }>('/applications/empty-trash', { body: {} });
      alert(`Deleted ${r.applications} application(s), ${r.resumes} resume(s) and ${r.tasks} task(s).`);
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function restore(id: string) {
    setErr(null);
    try {
      await api(`/applications/${id}/restore`, { body: {} });
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div>
      <h1>Applications</h1>
      <div className="card">
        <div className="row">
          <Field label="Search (company, title, overview, description)">
            <input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
          </Field>
          <Field label="Company">
            <input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} />
          </Field>
          <Field label="Profile">
            <ProfileSelect value={f.profileId} onChange={(v) => setF({ ...f, profileId: v })} allowAll />
          </Field>
          <Field label="Status">
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">All</option>
              {APP_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {APP_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="From">
            <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          </Field>
          <button className="primary" onClick={() => setApplied(f)}>
            Filter
          </button>
        </div>
      </div>
      <div className="row" style={{ marginBottom: 10 }}>
        <div className="tabs" style={{ margin: 0 }}>
          <button className={!trash ? 'on' : ''} onClick={() => setTrash(false)}>
            Active
          </button>
          <button className={trash ? 'on' : ''} onClick={() => setTrash(true)}>
            Trash
          </button>
        </div>
        {!trash && (
          <button className="danger" disabled={!selected.size} onClick={() => deleteSelected([...selected])}>
            Delete selected ({selected.size})
          </button>
        )}
        {trash && (
          <button className="danger" disabled={!rows.length} onClick={emptyTrash}>
            Empty trash
          </button>
        )}
        <span className="small muted">{rows.length} shown</span>
      </div>
      <ErrorBox error={error || err} />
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
              <Th k="applied">Applied</Th>
              <Th k="title">Job</Th>
              <Th k="company">Company</Th>
              <Th k="profile">Profile</Th>
              <Th k="status">Status</Th>
              {me?.user.role === 'admin' && <Th k="bidder">Bidder</Th>}
              <Th k="resume">Resume</Th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                className="clickable"
                title="Open the application"
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('input, button, a, select, label')) return;
                  router.push(`/applications/${r.id}`);
                }}
              >
                <td>
                  <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                </td>
                <td className="small">{fmtDate(r.appliedAt ?? r.createdAt)}</td>
                <td>
                  <Link href={`/applications/${r.id}`}>{r.title}</Link>
                </td>
                <td>{r.company}</td>
                <td>
                  <ProfileTag name={r.profileName} color={r.profileColor} />
                </td>
                <td>
                  <Badge status={r.status} />
                </td>
                {me?.user.role === 'admin' && <td className="small">{r.bidderEmail}</td>}
                <td>
                  <ResumeLinks resumeId={r.readyResumeId} />
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {trash ? (
                    <button className="small" onClick={() => restore(r.id)}>
                      Restore
                    </button>
                  ) : (
                    <button className="small danger" onClick={() => deleteSelected([r.id])}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={9} className="muted">
                  {trash ? 'Trash is empty.' : 'No applications. Mark a resume as applied (Resumes page or the extension Todo / Apply tab).'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
