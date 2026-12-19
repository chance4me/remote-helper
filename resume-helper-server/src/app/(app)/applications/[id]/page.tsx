'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { APP_STATUSES, APP_STATUS_LABELS } from 'resume-helper-shared';
import { Badge, ErrorBox, Field, ProfileTag } from '@/components/ui';
import { ResumeLinks } from '@/components/resume-files';
import { api, fmtDate, useApi } from '@/lib/api';

interface AppDetail {
  id: string;
  status: string;
  appliedAt: string | null;
  overview: string;
  notes: string;
  salaryRange: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  deletedAt: string | null;
  profileName: string;
  profileColor: string;
  bidderEmail: string;
  job: { title: string; company: string; url: string; applyUrl: string | null; description: string; location: string | null; workModel: string | null; salaryText: string | null };
  company: { foundedYear: number | null; sizeRaw: string | null; employeeMin: number | null; employeeMax: number | null; fundingStage: string | null; industry: string | null; hqLocation: string | null; website: string | null; description: string | null } | null;
  resume: { id: string; ready: boolean; pageCount: number | null; warnings: string[] } | null;
  events: Array<{ id: number; fromStatus: string | null; toStatus: string; note: string; at: string; actor: string | null }>;
}

export default function ApplicationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, setData } = useApi<{ application: AppDetail }>(`/applications/${id}`);
  const a = data?.application;
  const [form, setForm] = useState({ overview: '', notes: '', salaryRange: '', contactName: '', contactEmail: '', contactPhone: '' });
  const [status, setStatus] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!a) return;
    setForm({ overview: a.overview, notes: a.notes, salaryRange: a.salaryRange, contactName: a.contactName, contactEmail: a.contactEmail, contactPhone: a.contactPhone });
    setStatus(a.status);
  }, [a?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(extra: Record<string, unknown> = {}) {
    setMsg(null);
    setErr(null);
    try {
      const r = await api<{ application: AppDetail }>(`/applications/${id}`, { method: 'PATCH', body: { ...form, ...extra } });
      setData(r);
      setStatus(r.application.status);
      setStatusNote('');
      setMsg('Saved.');
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  if (!a) return <div>{error ? <ErrorBox error={error} /> : <p className="muted">Loading…</p>}</div>;
  const c = a.company;

  return (
    <div>
      <p className="small">
        <Link href="/applications">← Applications</Link>
      </p>
      <h1>
        {a.job.title} <span className="muted">@ {a.job.company}</span>
      </h1>
      {a.deletedAt && <div className="warn">This application is in the trash.</div>}
      <ErrorBox error={err} />
      {msg && <div className="ok">{msg}</div>}

      <div className="card">
        <div className="row">
          <Badge status={a.status} />
          <ProfileTag name={a.profileName} color={a.profileColor} />
          <span className="small muted">
            Applied {fmtDate(a.appliedAt)} by {a.bidderEmail}
          </span>
          <div className="grow" />
          {a.resume && <ResumeLinks resumeId={a.resume.ready ? a.resume.id : null} />}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <Field label="Change status">
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {APP_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {APP_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note for this change (optional)">
            <input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} style={{ width: 320 }} />
          </Field>
          <button className="primary" disabled={status === a.status} onClick={() => save({ status, statusNote })}>
            Update status
          </button>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Details</h3>
        <div className="grid2">
          <Field label="Salary range">
            <input value={form.salaryRange} onChange={(e) => setForm({ ...form, salaryRange: e.target.value })} placeholder={a.job.salaryText ?? ''} />
          </Field>
          <Field label="Contact name">
            <input value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
          </Field>
          <Field label="Contact email">
            <input value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} />
          </Field>
          <Field label="Contact phone">
            <input value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} />
          </Field>
        </div>
        <Field label="Overview">
          <textarea value={form.overview} onChange={(e) => setForm({ ...form, overview: e.target.value })} />
        </Field>
        <Field label="Notes (interviews, messages …)">
          <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </Field>
        <button className="primary" style={{ marginTop: 8 }} onClick={() => save()}>
          Save details
        </button>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Company</h3>
        <div className="grid2 small">
          <div>Founded: {c?.foundedYear ?? '?'}</div>
          <div>Employees: {c?.sizeRaw ?? (c?.employeeMin != null ? `${c.employeeMin}${c.employeeMax ? `-${c.employeeMax}` : '+'}` : '?')}</div>
          <div>Funding: {c?.fundingStage ?? '?'}</div>
          <div>Industry: {c?.industry ?? '?'}</div>
          <div>HQ: {c?.hqLocation ?? '?'}</div>
          <div>Website: {c?.website ? <a href={c.website} target="_blank" rel="noreferrer">{c.website}</a> : '?'}</div>
          <div>Location: {a.job.location ?? '?'}</div>
          <div>Work model: {a.job.workModel ?? '?'}</div>
        </div>
        {c?.description && <p className="small">{c.description}</p>}
        <p className="small">
          {a.job.url && (
            <a href={a.job.url} target="_blank" rel="noreferrer">
              Job posting
            </a>
          )}
          {a.job.applyUrl && (
            <>
              {' · '}
              <a href={a.job.applyUrl} target="_blank" rel="noreferrer">
                Apply page
              </a>
            </>
          )}
        </p>
      </div>

      <h2>Status history</h2>
      <div className="card">
        <ul className="timeline">
          {a.events.map((e) => (
            <li key={e.id}>
              <span className="when">{fmtDate(e.at)}</span>
              {e.fromStatus ? `${APP_STATUS_LABELS[e.fromStatus as keyof typeof APP_STATUS_LABELS] ?? e.fromStatus} → ` : ''}
              <b>{APP_STATUS_LABELS[e.toStatus as keyof typeof APP_STATUS_LABELS] ?? e.toStatus}</b>
              {e.note ? ` — ${e.note}` : ''} <span className="muted small">{e.actor}</span>
            </li>
          ))}
        </ul>
      </div>

      <h2>Full job description</h2>
      <div className="card">
        <pre style={{ maxHeight: 'none', background: 'transparent', padding: 0 }}>{a.job.description}</pre>
      </div>
    </div>
  );
}
