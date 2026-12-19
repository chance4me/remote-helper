'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge, ErrorBox, ProfileSelect, ProfileTag, useMe } from '@/components/ui';
import { ResumeLinks } from '@/components/resume-files';
import { api, fmtDate, qs, useApi } from '@/lib/api';

interface TaskRow {
  id: string;
  status: string;
  step: string;
  attempt: number;
  maxAttempts: number;
  batchId: string | null;
  title: string;
  company: string;
  profileName: string;
  profileColor: string;
  lastErrorCode: string | null;
  lastError: string | null;
  warnings: string[];
  createdAt: string;
  finishedAt: string | null;
  readyResumeId: string | null;
}

const FILTERS = ['', 'queued,running', 'ready,needs_review', 'failed', 'cancelled'];
const FILTER_LABELS: Record<string, string> = { '': 'All', 'queued,running': 'Open', 'ready,needs_review': 'Done', failed: 'Failed', cancelled: 'Cancelled' };

export default function TasksPage() {
  const me = useMe();
  const [status, setStatus] = useState('');
  const [profileId, setProfileId] = useState('');
  const [mine, setMine] = useState(false);
  const { data, error, reload } = useApi<{ tasks: TaskRow[] }>(`/tasks${qs({ status, profileId, mine, limit: 300 })}`, 4000);
  const [actionError, setActionError] = useState<string | null>(null);

  async function act(id: string, action: 'cancel' | 'retry') {
    setActionError(null);
    try {
      await api(`/tasks/${id}/${action}`, { body: {} });
      void reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  const tasks = data?.tasks ?? [];
  return (
    <div>
      <h1>Tasks</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="tabs" style={{ margin: 0 }}>
          {FILTERS.map((s) => (
            <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>
              {FILTER_LABELS[s]}
            </button>
          ))}
        </div>
        <ProfileSelect value={profileId} onChange={setProfileId} allowAll />
        {me?.user.role === 'admin' && (
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> only mine
          </label>
        )}
        <span className="small muted">Refreshes every 4 s.</span>
      </div>
      <ErrorBox error={error || actionError} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Created</th>
              <th>Job</th>
              <th>Profile</th>
              <th>Status</th>
              <th>Step / attempt</th>
              <th>Error / warnings</th>
              <th>Files</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id}>
                <td className="small">{fmtDate(t.createdAt)}</td>
                <td>
                  <Link href={`/tasks/${t.id}`}>{t.title}</Link>
                  <div className="small muted">{t.company}</div>
                </td>
                <td>
                  <ProfileTag name={t.profileName} color={t.profileColor} />
                </td>
                <td>
                  <Badge status={t.status} />
                </td>
                <td className="small">
                  {t.step}
                  <div className="muted">
                    {t.attempt}/{t.maxAttempts}
                  </div>
                </td>
                <td className="small" style={{ maxWidth: 320 }}>
                  {t.lastErrorCode && t.status !== 'ready' ? (
                    <span>
                      <b>{t.lastErrorCode}</b> {t.lastError}
                    </span>
                  ) : null}
                  {t.warnings?.length ? <div className="muted">{t.warnings.length} warning(s)</div> : null}
                </td>
                <td>
                  <ResumeLinks resumeId={t.readyResumeId} />
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {(t.status === 'queued' || t.status === 'running') && (
                    <button className="small danger" onClick={() => act(t.id, 'cancel')}>
                      Cancel
                    </button>
                  )}
                  {(t.status === 'failed' || t.status === 'cancelled' || t.status === 'needs_review') && (
                    <button className="small" onClick={() => act(t.id, 'retry')}>
                      Retry
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!tasks.length && (
              <tr>
                <td colSpan={8} className="muted">
                  No tasks.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
