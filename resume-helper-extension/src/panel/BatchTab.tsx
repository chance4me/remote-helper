import { useState } from 'react';
import { LIMITS, TASK_STATUS_LABELS, parseUrlList, toErrorInfo, type TaskStatus } from 'resume-helper-shared';
import type { ProfileLite } from '../../entrypoints/sidepanel/App';
import { apiCall } from '../common/api';
import type { BatchProgress } from '../common/messages';
import { bg, useInterval } from './hooks';

interface TaskRow {
  id: string;
  jobId: string;
  status: TaskStatus;
  step: string;
  title: string;
  company: string;
  lastErrorCode: string | null;
}

export function BatchTab({ profile, batch: progress }: { profile: ProfileLite | null; batch: BatchProgress | null }) {
  // The Jobs tab shows import progress; this tab shows only batch runs.
  const batch = progress && progress.mode !== 'import' ? progress : null;
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const urls = parseUrlList(text);

  useInterval(
    () => {
      if (!batch?.batchId) return;
      apiCall<{ tasks: TaskRow[] }>(`/tasks?batchId=${encodeURIComponent(batch.batchId)}`)
        .then((r) => setTasks(r.tasks))
        .catch(() => undefined);
    },
    batch?.batchId ? 3000 : null
  );

  async function addOpenTabs() {
    setError(null);
    try {
      const r = await bg<{ urls: string[] }>({ type: 'list-jobright-tabs' });
      if (!r.urls.length) return setError('No Jobright job tabs are open.');
      setText((t) => [...new Set([...parseUrlList(t), ...r.urls])].join('\n'));
    } catch (e) {
      setError(toErrorInfo(e).message);
    }
  }

  async function start() {
    setError(null);
    if (!profile) return setError('Choose a profile at the top first.');
    if (!profile.hasPrompt) return setError('This profile has no prompt. Add it in the dashboard.');
    if (!urls.length) return setError('Paste Jobright job URLs (one per line).');
    try {
      setTasks([]);
      await bg({ type: 'batch-start', urls, profileId: profile.id });
    } catch (e) {
      setError(toErrorInfo(e).message);
    }
  }

  const counts = tasks.reduce<Record<string, number>>((acc, t) => ((acc[t.status] = (acc[t.status] ?? 0) + 1), acc), {});
  const openTasks = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length;

  return (
    <>
      <div className="card">
        <div className="row">
          <button onClick={addOpenTabs}>Add open Jobright tabs</button>
          <span className="small muted grow">
            {urls.length} URL(s){urls.length > LIMITS.batchMax ? ` — only the first ${LIMITS.batchMax} are used` : ''}
          </span>
        </div>
        <textarea className="tall" value={text} onChange={(e) => setText(e.target.value)} placeholder={'https://jobright.ai/jobs/info/...\nhttps://jobright.ai/jobs/info/...\n(list pages also work)'} />
        <div className="row">
          <button className="primary" onClick={start} disabled={!!batch?.running || !urls.length}>
            Capture & generate{profile ? ` for ${profile.name}` : ''}
          </button>
          {(batch?.running || openTasks > 0) && (
            <button className="danger" onClick={() => void bg({ type: 'batch-stop' })}>
              Stop batch
            </button>
          )}
        </div>
        <div className="small muted">Jobs are read one by one, about every 3 seconds, so Jobright isn't overloaded.</div>
        {error && <div className="error">{error}</div>}
      </div>

      {batch && (
        <div className="card">
          <div className="small">
            <b>{batch.running ? 'Running' : 'Finished'}:</b> {batch.message}
          </div>
          {tasks.length > 0 && (
            <div className="small">
              Resumes: {Object.entries(counts).map(([s, n]) => `${TASK_STATUS_LABELS[s as TaskStatus] ?? s} ${n}`).join(' · ')}
            </div>
          )}
          <ul className="list">
            {batch.items.map((item) => {
              const t = item.jobId ? tasks.find((x) => x.jobId === item.jobId) : undefined;
              return (
                <li key={item.url}>
                  <div className="row">
                    <span className={`badge ${t?.status ?? item.status}`}>{t ? TASK_STATUS_LABELS[t.status] : item.status}</span>
                    <span className="title-line grow">{item.title ?? item.url.replace('https://jobright.ai/jobs/info/', '…/')}</span>
                  </div>
                  {item.company && <div className="small muted">{item.company}</div>}
                  {item.error && <div className="small error">{item.error}</div>}
                  {t?.lastErrorCode && t.status === 'failed' && <div className="small error">{t.lastErrorCode}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
