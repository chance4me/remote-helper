import { useState } from 'react';
import { toErrorInfo } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import type { RunnerStatus } from '../common/messages';
import { getRunnerId } from '../common/settings';
import { bg, timeAgo, useInterval } from './hooks';

interface QueueTask {
  id: string;
  status: string;
  step: string;
  title: string;
  company: string;
  profileName: string;
  createdAt: string;
  mine: boolean;
}

const PHASE: Record<RunnerStatus['phase'], string> = {
  idle: 'Idle — waiting for tasks',
  working: 'Working',
  waiting_human: 'Waiting for you in the DeepSeek window',
  busy_wait: 'DeepSeek is busy — waiting before retrying',
  error: 'Error',
  disabled: 'Off (this browser does not run tasks)',
  logged_out: 'Logged out'
};

export function RunnerTab({ status }: { status: RunnerStatus | null }) {
  const [label, setLabel] = useState('deepseek');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [queue, setQueue] = useState<{ tasks: QueueTask[]; waiting: number } | null>(null);

  const loadQueue = async () => {
    try {
      const runnerId = await getRunnerId();
      setQueue(await apiCall<{ tasks: QueueTask[]; waiting: number }>(`/runner/queue?runnerId=${runnerId}`));
    } catch {
      // not registered yet / offline
    }
  };
  useInterval(() => void loadQueue(), 3000);

  async function runNow() {
    setMsg(null);
    try {
      await bg({ type: 'runner-kick' });
      const runnerId = await getRunnerId();
      const q = await apiCall<{ tasks: QueueTask[]; waiting: number }>(`/runner/queue?runnerId=${runnerId}`);
      setQueue(q);
      if (status?.task) setMsg({ kind: 'ok', text: `Busy with "${status.task.title}". ${q.waiting} more waiting.` });
      else if (q.waiting) setMsg({ kind: 'ok', text: `${q.waiting} task(s) waiting — starting now.` });
      else setMsg({ kind: 'ok', text: 'The queue is empty: nothing to do.' });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    }
  }

  async function cancel(t: QueueTask) {
    await act(async () => {
      await apiCall(`/tasks/${t.id}/cancel`, { body: {} });
      if (status?.task?.id === t.id) await bg({ type: 'runner-stop-current' });
      await loadQueue();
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

  if (!status) return <div className="muted">Loading…</div>;
  return (
    <>
      <div className="card">
        <div className="row">
          <span className={`dot ${status.phase}`} />
          <b className="grow">{PHASE[status.phase]}</b>
        </div>
        <div className="small muted">Resumes of the jobs queued in this Chrome, and form answers, are made with the DeepSeek of this Chrome only.</div>
        <div className="small muted">
          DeepSeek: {status.deepseek} · window {status.windowOpen ? 'open' : 'closed'}
        </div>
        {status.task && (
          <div className="small">
            <b>{status.task.title}</b> @ {status.task.company} ({status.task.profileName}) · attempt {status.task.attempt}/{status.task.maxAttempts}
            <div className="muted">
              {status.step}: {status.message}
            </div>
          </div>
        )}
        {status.lastError && <div className="error small">{status.lastError}</div>}
        <div className="row">
          <button onClick={() => void act(() => bg({ type: 'runner-show-window' }))}>Show DeepSeek window</button>
          <button onClick={() => void runNow()}>Run queue now</button>
          {status.task && (
            <button className="danger" onClick={() => void act(() => bg({ type: 'runner-stop-current' }))}>
              Stop current task
            </button>
          )}
        </div>
        <div className="small muted">
          Keep the DeepSeek window open and visible (for example at the side of the screen). Minimized windows are slowed down by Chrome. Don't type in it while a task runs.
        </div>
      </div>

      <div className="card">
        <b>Queue ({queue?.waiting ?? 0} waiting)</b>
        <ul className="events">
          {(queue?.tasks ?? []).map((t) => (
            <li key={t.id} className="row">
              <span className={`badge ${t.status}`}>{t.status}</span>
              <span className="grow">
                {t.title} <span className="muted">@ {t.company} · {t.profileName}{t.mine ? '' : ' · from dashboard'} · {timeAgo(t.createdAt)}</span>
              </span>
              <button className="small danger" onClick={() => void cancel(t)}>
                Cancel
              </button>
            </li>
          ))}
          {!queue?.tasks.length && <li className="muted">Nothing waiting.</li>}
        </ul>
      </div>

      <div className="card">
        <b>Recent steps</b>
        <ul className="events">
          {[...status.events].reverse().map((e, i) => (
            <li key={`${e.at}-${i}`}>
              <span className="t">{new Date(e.at).toLocaleTimeString()}</span>
              <b>{e.step}</b> {e.message}
            </li>
          ))}
          {!status.events.length && <li className="muted">Nothing yet.</li>}
        </ul>
      </div>

      <div className="card">
        <b>Debug: save the DeepSeek page</b>
        <div className="small muted">
          Saves the current DeepSeek page HTML on the server (storage/snapshots). Use it when the driver can't find something, so the selectors can be fixed.
        </div>
        <div className="row">
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="label, e.g. logged-out" style={{ flex: 1 }} />
          <button onClick={() => void act(async () => {
            const r = await bg<{ key: string }>({ type: 'runner-snapshot', label });
            setMsg({ kind: 'ok', text: `Saved: ${r.key}` });
          })}>
            Save snapshot
          </button>
        </div>
      </div>
      {msg && <div className={msg.kind}>{msg.text}</div>}
    </>
  );
}
