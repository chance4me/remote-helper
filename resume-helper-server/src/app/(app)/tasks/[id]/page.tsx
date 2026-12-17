'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Badge, ErrorBox, FileLinks, ProfileTag } from '@/components/ui';
import { api, fmtDate, useApi } from '@/lib/api';

interface TaskDetail {
  id: string;
  status: string;
  step: string;
  attempt: number;
  maxAttempts: number;
  title: string;
  company: string;
  jobUrl: string;
  profileName: string;
  profileColor: string;
  lastErrorCode: string | null;
  lastError: string | null;
  warnings: string[];
  prompt: string;
  promptVersion: number;
  lastAnswer: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  pdfFileId: string | null;
  docxFileId: string | null;
  pageCount: number | null;
  events: Array<{ id: number; at: string; source: string; step: string; message: string }>;
}

export default function TaskDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, reload } = useApi<{ task: TaskDetail }>(`/tasks/${id}`, 3000);
  const [actionError, setActionError] = useState<string | null>(null);
  const t = data?.task;

  async function act(action: 'cancel' | 'retry') {
    setActionError(null);
    try {
      await api(`/tasks/${id}/${action}`, { body: {} });
      void reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  if (!t) return <div>{error ? <ErrorBox error={error} /> : <p className="muted">Loading…</p>}</div>;
  const duration = t.startedAt && t.finishedAt ? Math.round((new Date(t.finishedAt).getTime() - new Date(t.startedAt).getTime()) / 1000) : null;

  return (
    <div>
      <p className="small">
        <Link href="/tasks">← Tasks</Link>
      </p>
      <h1>
        {t.title} <span className="muted">@ {t.company}</span>
      </h1>
      <ErrorBox error={error || actionError} />
      <div className="card">
        <div className="row">
          <Badge status={t.status} />
          <ProfileTag name={t.profileName} color={t.profileColor} />
          <span className="small muted">
            step: {t.step} · attempt {t.attempt}/{t.maxAttempts} · prompt v{t.promptVersion}
            {duration !== null ? ` · ${duration} s` : ''}
          </span>
          <div className="grow" />
          <FileLinks pdfFileId={t.pdfFileId} docxFileId={t.docxFileId} />
          {t.pageCount ? <span className="small muted">{t.pageCount} page(s)</span> : null}
          {(t.status === 'queued' || t.status === 'running') && (
            <button className="danger" onClick={() => act('cancel')}>
              Cancel
            </button>
          )}
          {(t.status === 'failed' || t.status === 'cancelled' || t.status === 'needs_review') && <button onClick={() => act('retry')}>Retry</button>}
        </div>
        {t.lastErrorCode && t.status !== 'ready' && (
          <div className={t.status === 'failed' ? 'error' : 'warn'}>
            <b>{t.lastErrorCode}</b>: {t.lastError}
          </div>
        )}
        {t.warnings?.map((w, i) => (
          <div key={i} className="warn">
            {w}
          </div>
        ))}
        {t.jobUrl && (
          <p className="small">
            Job: <a href={t.jobUrl} target="_blank" rel="noreferrer">{t.jobUrl}</a>
          </p>
        )}
      </div>

      <h2>Timeline</h2>
      <div className="card">
        <ul className="timeline">
          {t.events.map((e) => (
            <li key={e.id}>
              <span className="when">{fmtDate(e.at)}</span>
              <b>{e.step}</b> <span className="small muted">({e.source})</span> {e.message}
            </li>
          ))}
        </ul>
      </div>

      <h2>Prompt sent to DeepSeek</h2>
      <details className="card">
        <summary>Show prompt ({t.prompt.length} characters)</summary>
        <pre>{t.prompt}</pre>
      </details>

      <h2>Last DeepSeek answer</h2>
      <details className="card">
        <summary>{t.lastAnswer ? `Show answer (${t.lastAnswer.length} characters)` : 'No answer yet'}</summary>
        {t.lastAnswer && <pre>{t.lastAnswer}</pre>}
      </details>
    </div>
  );
}
