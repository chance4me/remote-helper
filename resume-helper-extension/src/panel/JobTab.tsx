import { useEffect, useState } from 'react';
import { LIMITS, TASK_STATUS_LABELS, toErrorInfo, type CapturedJob, type TaskStatus, type QueueResult } from 'resume-helper-shared';
import type { ProfileLite } from '../../entrypoints/sidepanel/App';
import { apiCall } from '../common/api';
import type { RunnerStatus } from '../common/messages';
import { bg, openResume, useInterval } from './hooks';

type Draft = CapturedJob;

const EMPTY: Draft = {
  source: 'manual',
  sourceJobId: null,
  url: '',
  applyUrl: null,
  title: '',
  company: '',
  description: '',
  location: null,
  workModel: null,
  employmentType: null,
  seniority: null,
  salaryText: null,
  postedAt: null,
  companyInfo: null
};

interface TaskView {
  id: string;
  status: TaskStatus;
  step: string;
  attempt: number;
  maxAttempts: number;
  jobId: string;
  profileId: string;
  resumeVersionId: string | null;
  lastErrorCode: string | null;
  lastError: string | null;
  warnings: string[];
  /** The finished resume (its PDF / DOCX are made from the JSON). */
  readyResumeId: string | null;
  events: Array<{ id: number; at: string; step: string; message: string }>;
}

export function JobTab({ profile, runner }: { profile: ProfileLite | null; runner: RunnerStatus | null }) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [task, setTask] = useState<TaskView | null>(null);
  const [applied, setApplied] = useState(false);
  const [canAgain, setCanAgain] = useState(false);

  useEffect(() => {
    void chrome.storage.local.get(['jobDraft', 'jobTaskId']).then((r) => {
      if (r.jobDraft) setDraft({ ...EMPTY, ...(r.jobDraft as Draft) });
      if (r.jobTaskId) setTaskId(r.jobTaskId as string);
    });
  }, []);
  useEffect(() => {
    void chrome.storage.local.set({ jobDraft: draft });
  }, [draft]);

  const open = task && (task.status === 'queued' || task.status === 'running');
  useInterval(
    () => {
      if (!taskId) return;
      apiCall<{ task: TaskView }>(`/tasks/${taskId}`)
        .then((r) => setTask(r.task))
        .catch(() => undefined);
    },
    taskId ? (open || !task ? 2000 : 15000) : null
  );

  async function capture() {
    setMsg(null);
    setBusy(true);
    try {
      const r = await bg<{ job: CapturedJob }>({ type: 'capture-active' });
      setDraft({ ...EMPTY, ...r.job });
      setMsg({ kind: 'ok', text: `Captured: ${r.job.title} @ ${r.job.company}` });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    } finally {
      setBusy(false);
    }
  }

  async function generate(force = false) {
    setMsg(null);
    setCanAgain(false);
    if (!profile) return setMsg({ kind: 'error', text: 'Choose a profile at the top first.' });
    if (!profile.hasPrompt) return setMsg({ kind: 'error', text: 'This profile has no prompt. Add it in the dashboard (Profiles).' });
    if (!draft.title.trim()) return setMsg({ kind: 'error', text: 'Job title is required.' });
    if (!draft.description.trim()) return setMsg({ kind: 'error', text: 'Job description is required.' });
    setBusy(true);
    try {
      const saved = await apiCall<{ job: { id: string } }>('/jobs/capture', { body: { ...draft, source: draft.source === 'jobright' || draft.source === 'hiringcafe' ? draft.source : 'manual' } });
      const r = await apiCall<QueueResult>('/tasks', {
        body: { profileId: profile.id, jobIds: [saved.job.id], force }
      });
      const skip = r.skipped?.[0];
      if (!r.created.length && skip) {
        // a resume is already made for this job + profile (or it is applied): show it, offer "Make again"
        if (skip.taskId) {
          setTaskId(skip.taskId);
          setTask(null);
          void chrome.storage.local.set({ jobTaskId: skip.taskId });
        }
        setApplied(skip.reason === 'applied');
        setCanAgain(true);
        setMsg({
          kind: 'warn',
          text:
            skip.reason === 'applied'
              ? `This profile already applied to this job${skip.taskId ? ' (its resume is shown below)' : ''}. Press "Make again" only if you really want a new resume.`
              : 'A resume for this job is already made for this profile (shown below). Press "Make again" for a new version.'
        });
        return;
      }
      if (!r.created.length && r.duplicates[0]) {
        // Only happens when this job + profile is already waiting or being made right now.
        setTaskId(r.duplicates[0].taskId);
        void chrome.storage.local.set({ jobTaskId: r.duplicates[0].taskId });
        setMsg({ kind: 'warn', text: 'This job is already in the queue for this profile.' });
        return;
      }
      const id = r.created[0]!.id;
      setTaskId(id);
      setTask(null);
      setApplied(false);
      void chrome.storage.local.set({ jobTaskId: id });
      await bg({ type: 'runner-kick' });
      setMsg({ kind: 'ok', text: 'Queued. The DeepSeek runner starts it now.' });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!taskId) return;
    try {
      await apiCall(`/tasks/${taskId}/cancel`, { body: {} });
      if (runner?.task?.id === taskId) await bg({ type: 'runner-stop-current' });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    }
  }

  async function markApplied() {
    if (!task) return;
    try {
      await apiCall('/applications', { body: { jobId: task.jobId, profileId: task.profileId, status: 'applied', resumeVersionId: task.resumeVersionId } });
      setApplied(true);
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    }
  }

  const tooLong = draft.description.length > LIMITS.descriptionWarnChars;
  const set = (k: keyof Draft, v: string) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <>
      <div className="card">
        <div className="row">
          <button className="primary" onClick={capture} disabled={busy}>
            Capture from this tab
          </button>
          <button
            onClick={() => {
              setDraft(EMPTY);
              setMsg(null);
            }}
          >
            Clear
          </button>
        </div>
        <label className="field">
          Job title *
          <input value={draft.title} onChange={(e) => set('title', e.target.value)} />
        </label>
        <label className="field">
          Company
          <input value={draft.company} onChange={(e) => set('company', e.target.value)} placeholder="Unknown company" />
        </label>
        <label className="field">
          Job URL
          <input value={draft.url} onChange={(e) => set('url', e.target.value)} />
        </label>
        <label className="field">
          Job description * <span className={tooLong ? '' : 'muted'}>({draft.description.length} characters{tooLong ? ' — very long, DeepSeek may be slow' : ''})</span>
          <textarea className="tall" value={draft.description} onChange={(e) => set('description', e.target.value)} />
        </label>
        {draft.companyInfo && (
          <div className="small muted">
            Company: founded {draft.companyInfo.foundedYear ?? '?'} · {draft.companyInfo.sizeRaw ?? '?'} employees · {draft.companyInfo.fundingStage ?? ''}
          </div>
        )}
        <button className="primary" onClick={() => generate()} disabled={busy || !profile}>
          Generate resume{profile ? ` for ${profile.name}` : ''}
        </button>
        {msg && <div className={msg.kind}>{msg.text}</div>}
        {canAgain && (
          <button className="small" onClick={() => void generate(true)} disabled={busy} title="Make a NEW resume version for this job">
            Make again
          </button>
        )}
      </div>

      {task && (
        <div className="card">
          <div className="row">
            <span className={`badge ${task.status}`}>{TASK_STATUS_LABELS[task.status]}</span>
            <span className="small muted grow">
              {task.step} · attempt {task.attempt}/{task.maxAttempts}
            </span>
            {open && (
              <button className="small danger" onClick={cancel}>
                Cancel
              </button>
            )}
          </div>
          {open && runner?.task?.id === task.id && <div className="small">{runner.message}</div>}
          {task.status === 'queued' && runner?.task && runner.task.id !== task.id && (
            <div className="small muted">Waiting: the runner is busy with “{runner.task.title}”.</div>
          )}
          {task.lastErrorCode && task.status !== 'ready' && (
            <div className={task.status === 'failed' ? 'error' : 'warn'}>
              {task.lastErrorCode}: {task.lastError}
            </div>
          )}
          {task.warnings?.map((w, i) => (
            <div className="warn small" key={i}>
              {w}
            </div>
          ))}
          {task.readyResumeId && (
            <div className="row">
              <button className="primary" disabled={!task.readyResumeId} onClick={() => void openResume(task.readyResumeId!, 'pdf').catch((e) => setMsg({ kind: 'error', text: toErrorInfo(e).message }))}>
                Open PDF
              </button>
              <button onClick={() => void openResume(task.readyResumeId!, 'docx').catch((e) => setMsg({ kind: 'error', text: toErrorInfo(e).message }))}>
                Download DOCX
              </button>
              <div className="grow" />
              <button onClick={markApplied} disabled={applied || !task.readyResumeId}>
                {applied ? 'Marked applied ✓' : 'Mark applied'}
              </button>
            </div>
          )}
          <ul className="events">
            {task.events.slice(-6).map((e) => (
              <li key={e.id}>
                <span className="t">{new Date(e.at).toLocaleTimeString()}</span>
                <b>{e.step}</b> {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
