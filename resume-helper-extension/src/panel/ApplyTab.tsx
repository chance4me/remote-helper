import { useEffect, useState } from 'react';
import { pickText, toErrorInfo } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import type { Settings } from '../common/settings';
import type { AutofillState, PanelField } from '../autofill/protocol';
import { bg, useInterval } from './hooks';
import { latestPerJob, type TodoRow } from './TodoTab';

type State = AutofillState & { platform: string | null; running: boolean };

function statusOf(f: PanelField): { icon: string; cls: string; note: string } {
  if (f.kind === 'file' && !f.fill) return { icon: '📎', cls: 'muted', note: 'resume / cover letter are attached by Autofill page' };
  if (f.fill?.status === 'filled') return { icon: '✓', cls: 'ok-t', note: '' };
  if (f.fill?.status === 'check') return { icon: '✎', cls: 'warn-t', note: f.fill.reason ?? 'please check' };
  if (f.fill?.status === 'failed') return { icon: '✗', cls: 'err-t', note: f.fill.reason ?? 'could not fill' };
  if (f.answer && f.answer.status !== 'ok' && f.answer.optional) return { icon: '–', cls: 'muted', note: f.answer.reason };
  if (f.answer && f.answer.status !== 'ok') return { icon: '✗', cls: 'err-t', note: f.answer.reason };
  if (f.current) return { icon: '·', cls: 'muted', note: 'already filled' };
  return { icon: '○', cls: 'muted', note: '' };
}

function answerText(f: PanelField): string {
  const a = f.answer;
  if (!a || a.status !== 'ok') return '';
  const t = a.text ?? pickText(f, a.pick);
  const src = { profile: 'profile', memory: 'saved', ai: 'DeepSeek', human: 'you' }[a.source];
  return `${t.length > 70 ? `${t.slice(0, 70)}…` : t} (${src})`;
}

export function ApplyTab({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void> }) {
  const [st, setSt] = useState<State | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [todo, setTodo] = useState<TodoRow[]>([]);
  const [pick, setPick] = useState('');
  const [training, setTraining] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [appStatus, setAppStatus] = useState<string | null | undefined>(undefined);
  const [cover, setCover] = useState('');
  const [coverSaved, setCoverSaved] = useState('');
  const linkKey = st?.link ? `${st.link.jobId}:${st.link.profileId}` : '';

  const loadApplied = () => {
    const l = st?.link;
    if (!l) return setAppStatus(undefined);
    apiCall<{ application: { status: string } | null }>(`/apply/application?jobId=${l.jobId}&profileId=${l.profileId}`)
      .then((r) => setAppStatus(r.application?.status ?? null))
      .catch(() => setAppStatus(undefined));
  };
  useEffect(() => {
    loadApplied();
    const l = st?.link;
    if (!l) return;
    apiCall<{ coverLetter: { text: string } | null }>(`/apply/cover-letter?jobId=${l.jobId}&profileId=${l.profileId}`)
      .then((r) => {
        setCover(r.coverLetter?.text ?? '');
        setCoverSaved(r.coverLetter?.text ?? '');
      })
      .catch(() => undefined);
  }, [linkKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useInterval(loadApplied, linkKey ? 10_000 : null);

  async function toggleApplied() {
    const l = st?.link;
    if (!l) return;
    await act('applied', async () => {
      if (appStatus) await apiCall('/applications/unapply', { body: { jobId: l.jobId, profileId: l.profileId } });
      else await apiCall('/applications', { body: { jobId: l.jobId, profileId: l.profileId, status: 'applied' } });
    });
    loadApplied();
  }

  useInterval(() => {
    bg<{ state: State }>({ type: 'af-state' })
      .then((r) => setSt(r.state))
      .catch(() => undefined);
  }, 1000);
  useInterval(() => {
    apiCall<{ tasks: TodoRow[] }>('/tasks?mine=1&todo=1&limit=200')
      .then((r) => setTodo(latestPerJob(r.tasks).filter((t) => !t.applicationStatus)))
      .catch(() => undefined);
  }, 30_000);

  async function act(name: string, fn: () => Promise<unknown>, ok?: string) {
    setMsg(null);
    setBusy(name);
    try {
      const r = await fn();
      if (ok) setMsg({ kind: 'ok', text: typeof r === 'string' ? r : ok });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    } finally {
      setBusy(null);
    }
  }

  const link = st?.link ?? null;
  let host = '';
  try {
    host = st?.url ? new URL(st.url).hostname : '';
  } catch {
    host = '';
  }
  const fields = st?.fields ?? [];
  const counts = {
    filled: fields.filter((f) => f.fill?.status === 'filled').length,
    check: fields.filter((f) => f.fill?.status === 'check').length,
    need: fields.filter((f) => statusOf(f).icon === '✗').length
  };
  const af = settings.autofill;

  return (
    <>
      <div className="card">
        <div className="row">
          <b className="grow" style={{ wordBreak: 'break-all' }}>
            {host || 'No web page'}
          </b>
          {st?.platform && <span className="badge new">{st.platform}</span>}
        </div>
        {link ? (
          <div className="row small">
            <span className="grow">
              Applying for <b>{link.title}</b> @ {link.company}
              {link.profileName ? ` · ${link.profileName}` : ''}
            </span>
            {appStatus !== undefined && (
              <button
                className={`small ${appStatus ? 'danger' : 'primary'}`}
                disabled={busy === 'applied'}
                onClick={() => void toggleApplied()}
                title={appStatus ? `Status: ${appStatus}. Undo "Mark applied".` : 'Mark this job applied for this profile'}
              >
                {appStatus ? 'Cancel applied' : 'Mark applied'}
              </button>
            )}
            <button className="small" onClick={() => void act('link', () => bg({ type: 'af-link', link: null }))}>
              Unlink
            </button>
          </div>
        ) : (
          <>
            <div className="small muted">This tab is not linked to a job. Open jobs from the Todo tab (linked automatically), or choose one here:</div>
            <div className="row">
              <select value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                <option value="">Choose a Todo job…</option>
                {todo.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} @ {t.company} · {t.profileName}
                  </option>
                ))}
              </select>
              <button
                disabled={!pick}
                onClick={() => {
                  const t = todo.find((x) => x.id === pick);
                  if (t) void act('link', () => bg({ type: 'af-link', link: { jobId: t.jobId, profileId: t.profileId, title: t.title, company: t.company, profileName: t.profileName } }));
                }}
              >
                Link this tab
              </button>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <div className="row">
          <button className="primary" disabled={!link || st?.running} onClick={() => void act('fill', () => bg({ type: 'af-fill-page' }))}>
            {st?.running ? 'Autofilling…' : 'Autofill page'}
          </button>
          {st?.running && (
            <button className="danger" onClick={() => void bg({ type: 'af-stop' })}>
              Stop
            </button>
          )}
          <button disabled={!!busy || st?.running} onClick={() => void act('scan', () => bg({ type: 'af-scan' }))} title="Read the page and list every field (nothing is filled)">
            Show fields
          </button>
          <button
            disabled={st?.running}
            onClick={() =>
              void act('train', async () => {
                await bg({ type: 'af-train', on: !training });
                setTraining(!training);
              })
            }
            title="Fix what the reader got wrong on this site; saved for every bidder"
          >
            {training ? 'Exit train' : 'Train'}
          </button>
        </div>
        <div className="row">
          <button
            onClick={() =>
              void act('snap', async () => {
                const r = await bg<{ key: string }>({ type: 'af-snapshot' });
                return `Snapshot saved: ${r.key}`;
              }, 'saved')
            }
            title="Saves this form (HTML + what the reader saw) on the server, so the reader can be improved"
          >
            Save snapshot
          </button>
          <button onClick={() => void act('chat', () => bg({ type: 'af-show-chat' }))} title="The DeepSeek tab used for application questions">
            Show DeepSeek
          </button>
        </div>
        <div className="row">
          <button disabled={!link || st?.running} onClick={() => void act('done', () => bg({ type: 'af-done', markApplied: false }), 'Answers saved for next time.')}>
            Done: save answers
          </button>
          <button
            className="primary"
            disabled={!link || st?.running}
            onClick={() => void act('done', () => bg({ type: 'af-done', markApplied: true }), 'Saved and marked applied.').then(loadApplied)}
          >
            Done + mark applied
          </button>
        </div>
        <div className="row small">
          <label className="row" title="Click a field on a linked job site: Insert / Copy / Generate">
            <input type="checkbox" style={{ width: 'auto' }} checked={af.tooltip} onChange={(e) => void update({ autofill: { ...af, tooltip: e.target.checked } })} /> tooltip on fields
          </label>
          <label className="row" title="Multi-step forms (Workday…): after a step is filled, click Next and fill the next step. Never clicks Submit.">
            <input type="checkbox" style={{ width: 'auto' }} checked={af.autoSteps} onChange={(e) => void update({ autofill: { ...af, autoSteps: e.target.checked } })} /> go through all steps
          </label>
          <label className="row" title='Real clicks/typing through Chrome when a site ignores normal events (Chrome shows a "debugging" bar meanwhile)'>
            <input type="checkbox" style={{ width: 'auto' }} checked={af.trusted} onChange={(e) => void update({ autofill: { ...af, trusted: e.target.checked } })} /> real clicks
          </label>
        </div>
        {msg && <div className={msg.kind}>{msg.text}</div>}
        {st?.message && <div className={st.phase === 'error' ? 'error' : 'small'}>{st.message}</div>}
        <div className="small muted">You always press Submit yourself. Applied jobs: "Done + mark applied" or the Todo tab.</div>
      </div>

      {link && (
        <details className="card" open={!!cover}>
          <summary>
            <b>Cover letter</b> {coverSaved ? <span className="small muted">saved</span> : <span className="small muted">none yet</span>}
          </summary>
          <div className="small muted">Written by the DeepSeek apply chat from this job, the company and your resume. Edit it, then attach it (PDF upload, or typed into a "Cover letter" box).</div>
          <div className="row">
            <button
              disabled={busy === 'cover' || st?.running}
              onClick={() =>
                void act('cover', async () => {
                  const r = await bg<{ text: string }>({ type: 'af-cover-generate' });
                  setCover(r.text);
                  setCoverSaved(r.text);
                })
              }
            >
              {busy === 'cover' ? 'Writing…' : cover ? 'Write again' : 'Generate cover letter'}
            </button>
            <button
              disabled={!cover.trim() || cover === coverSaved || busy === 'cover-save'}
              onClick={() =>
                void act(
                  'cover-save',
                  async () => {
                    await apiCall('/apply/cover-letter', { method: 'PUT', body: { jobId: link.jobId, profileId: link.profileId, text: cover } });
                    setCoverSaved(cover);
                  },
                  'Cover letter saved.'
                )
              }
            >
              Save
            </button>
            <button
              className="primary"
              disabled={!cover.trim() || busy === 'cover-attach'}
              onClick={() =>
                void act('cover-attach', async () => {
                  const r = await bg<{ how: string }>({ type: 'af-cover-attach', text: cover });
                  setCoverSaved(cover);
                  return r.how === 'attached' ? 'Cover letter PDF attached.' : 'Cover letter typed into the page.';
                }, 'done')
              }
            >
              Attach cover letter
            </button>
          </div>
          {cover && <textarea className="tall" value={cover} onChange={(e) => setCover(e.target.value)} />}
          {cover && <div className="small muted">{cover.trim().split(/\s+/).length} words</div>}
        </details>
      )}

      {fields.length > 0 && (
        <div className="card">
          <div className="row small">
            <b className="grow">{fields.length} field(s)</b>
            <span className="ok-t">✓ {counts.filled}</span>
            <span className="warn-t">✎ {counts.check}</span>
            <span className="err-t">✗ {counts.need}</span>
          </div>
          <ul className="fields">
            {fields.map((f) => {
              const s = statusOf(f);
              return (
                <li
                  key={f.id}
                  onClick={() =>
                    f.attached
                      ? void bg({ type: 'af-preview', id: f.id }).catch((e) => setMsg({ kind: 'error', text: toErrorInfo(e).message }))
                      : void bg({ type: 'af-focus', id: f.id })
                  }
                  title={f.attached ? `Open the attached ${f.attached.kind === 'cover' ? 'cover letter' : 'resume'}` : 'Show on the page'}
                >
                  <span className={`ic ${s.cls}`}>{s.icon}</span>
                  <span className="grow">
                    <span className="title-line">{f.label}</span>
                    {f.required && <span className="err-t"> *</span>}
                    <span className="muted small">
                      {' '}
                      · {f.kind}
                      {f.options?.length ? ` · ${f.options.length} options` : ''}
                    </span>
                    {answerText(f) && <div className="small">{answerText(f)}</div>}
                    {f.attached && (
                      <div className="small ok-t">
                        📄 {f.attached.kind === 'cover' ? 'Cover letter' : 'Resume'}: {f.attached.fileName} — click to view
                      </div>
                    )}
                    {s.note && <div className={`small ${s.cls}`}>{s.note}</div>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!!st?.log.length && (
        <details className="card small" open={st.running}>
          <summary>Log</summary>
          <ul className="events">
            {st.log.map((l, i) => (
              <li key={i}>
                <span className="t">{new Date(l.at).toLocaleTimeString()}</span>
                {l.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
