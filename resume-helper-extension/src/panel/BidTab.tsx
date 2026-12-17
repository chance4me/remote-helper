import { useState } from 'react';
import { toErrorInfo } from 'resume-helper-shared';
import { apiCall, openServerFile, openSnapshot } from '../common/api';
import { STAGES, STAGE_LABEL, clock, elapsed, isActive, jobLogText, stateWord, type BidField, type BidJob, type BidRun, type BidState, type StageMark } from '../bid/plan';
import type { Settings } from '../common/settings';
import { bg, timeAgo, useInterval } from './hooks';

const STATE: Record<BidState, { icon: string; cls: string }> = {
  queued: { icon: '○', cls: 'muted' },
  resume: { icon: '📝', cls: 'warn-t' },
  working: { icon: '⚙', cls: 'warn-t' },
  waiting: { icon: '⏳', cls: 'warn-t' },
  ready: { icon: '✓', cls: 'ok-t' },
  applied: { icon: '✔', cls: 'ok-t' },
  needs: { icon: '✎', cls: 'err-t' },
  skipped: { icon: '–', cls: 'muted' },
  failed: { icon: '✗', cls: 'err-t' }
};

const MARK: Record<StageMark | 'todo', { icon: string; cls: string; word: string }> = {
  todo: { icon: '·', cls: 'todo', word: 'not yet' },
  now: { icon: '●', cls: 'now', word: 'running now' },
  done: { icon: '✓', cls: 'done', word: 'done' },
  skipped: { icon: '–', cls: 'skip', word: 'not needed' },
  failed: { icon: '✗', cls: 'fail', word: 'stopped here' },
  waiting: { icon: '⏳', cls: 'wait', word: 'waiting for the email' }
};

const FIELD_ICON: Record<BidField['status'], string> = { filled: '✓', check: '✎', failed: '✗', empty: '○', skipped: '–' };

const finishedState = (st: BidState) => st === 'ready' || st === 'applied' || st === 'needs' || st === 'failed' || st === 'skipped';

function left(ms: number): string {
  return ms <= 0 ? '0:00' : clock(ms);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const fileSafe = (s: string) => s.replace(/[^\w .-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'job';

export function BidTab({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void> }) {
  const [run, setRun] = useState<BidRun | null>(null);
  const [counts, setCounts] = useState<Record<BidState, number> | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [covers, setCovers] = useState<Record<string, string | null>>({});
  const [, setNow] = useState(Date.now());

  const load = () =>
    bg<{ run: BidRun | null; counts: Record<BidState, number> | null }>({ type: 'bid-state' })
      .then((r) => {
        setRun(r.run);
        setCounts(r.counts);
      })
      .catch(() => undefined);
  useInterval(() => {
    void load();
    setNow(Date.now());
  }, 1500);

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setMsg(null);
    setBusy(true);
    try {
      const r = await fn();
      if (ok) setMsg({ kind: 'ok', text: ok });
      await load();
      return r;
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    } finally {
      setBusy(false);
    }
  }

  async function testMail() {
    await act(async () => {
      const r = await bg<{ emails: string[]; messages: number; ok: boolean }>({ type: 'bid-test-mail' });
      setMsg(
        r.ok
          ? { kind: 'ok', text: `Outlook works: ${r.messages} email(s) read in Inbox + Junk${r.emails.length ? ` (account ${r.emails.join(', ')})` : ''}.` }
          : { kind: 'warn', text: `Outlook shows ${r.emails.join(', ')}, not ${run?.email}. Log into the profile's mailbox.` }
      );
    });
  }

  async function showCover(j: BidJob) {
    if (covers[j.jobId] !== undefined) {
      setCovers(({ [j.jobId]: _, ...rest }) => rest);
      return;
    }
    await act(async () => {
      const r = await apiCall<{ coverLetter: { text: string } | null }>(`/apply/cover-letter?jobId=${j.jobId}&profileId=${run!.profileId}`);
      setCovers((c) => ({ ...c, [j.jobId]: r.coverLetter?.text ?? null }));
    });
  }

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const b = settings.bid;
  const setBid = (patch: Partial<Settings['bid']>) => void update({ bid: { ...b, ...patch } });
  const num = (v: string, min: number, max: number, dflt: number) => Math.max(min, Math.min(max, Number(v) || dflt));

  return (
    <div>
      <div className="card">
        <div className="row">
          <b className="grow">Auto bid</b>
          {run && (
            <span className="small muted">
              {run.profileName} · {run.email}
            </span>
          )}
        </div>
        {!run && (
          <p className="small muted">
            Select jobs in the <b>Jobs</b> tab and press <b>Auto bid</b>. The jobs are done <b>one at a time, start to finish</b>: its resume (the same queue as
            hybrid), the application form, an account or sign-in when the site needs one, the verification email in Outlook, and every page of the form.{' '}
            {b.autoSubmit ? (
              <>
                Then it <b>presses Submit</b>, types the code the site emails (read in Outlook), and marks the job applied only when the site says the application
                was received. Anything else goes to <b>Needs you</b> with the reason.
              </>
            ) : (
              <>It stops before Submit: you review and submit each tab ("Submit by itself" is off in Settings).</>
            )}
          </p>
        )}
        {run && (
          <>
            <div className="small">
              {run.status === 'running' ? '▶ Running' : run.status === 'paused' ? '⏸ Paused' : run.status === 'stopped' ? '■ Stopped' : '✔ Finished'} · started{' '}
              {timeAgo(run.createdAt)}
              {counts && (
                <>
                  {' '}
                  · <span className="ok-t">{counts.applied} submitted</span> · <span className="ok-t">{counts.ready} ready</span> · <span className="err-t">{counts.needs + counts.failed} need you</span> ·{' '}
                  <span className="warn-t">{counts.waiting} waiting for email</span> · {counts.queued + counts.resume + counts.working} to do · {counts.skipped} skipped ·{' '}
                  <span className="ok-t">{run.jobs.filter((x) => x.applied).length} applied</span>
                </>
              )}
            </div>
            {run.problem ? (
              <div className="error">
                {run.problem.text}
                {run.problem.retryAt && <span className="small"> (next try in {left(run.problem.retryAt - Date.now())})</span>}
              </div>
            ) : (
              run.message && <div className="warn small">{run.message}</div>
            )}
            <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
              {run.status === 'running' ? (
                <button disabled={busy} onClick={() => void act(() => bg({ type: 'bid-pause' }), 'Pauses after the current step.')}>
                  Pause
                </button>
              ) : (
                <button className="primary" disabled={busy} onClick={() => void act(() => bg({ type: 'bid-resume' }))}>
                  {run.status === 'done' ? 'Run again' : 'Resume'}
                </button>
              )}
              {run.status !== 'stopped' && run.status !== 'done' && (
                <button className="danger" disabled={busy} onClick={() => void act(() => bg({ type: 'bid-stop' }), 'Stopped. Open tabs stay as they are.')}>
                  Stop
                </button>
              )}
              {counts && counts.ready > 0 && (
                <button
                  className="primary"
                  disabled={busy}
                  title="Press Submit on every ready job, one at a time; the site's answer is checked and the job marked applied when it confirms"
                  onClick={() =>
                    confirm(`Submit ${counts.ready} ready application(s) now?\n\nEach tab's Submit is pressed once; a code the site emails is read in Outlook. A job is marked applied only when the site confirms.`) &&
                    void act(() => bg({ type: 'bid-submit' }), 'Submitting the ready jobs one at a time…')
                  }
                >
                  Submit all ready ({counts.ready})
                </button>
              )}
              <button disabled={busy} onClick={() => void testMail()} title="Open Outlook in the pinned tab and read Inbox + Junk once">
                Test email reading
              </button>
              {run.status !== 'running' && (
                <button className="small" disabled={busy} onClick={() => confirm('Clear this run from the list? (Tabs stay open.)') && void act(() => bg({ type: 'bid-clear' }))}>
                  Clear
                </button>
              )}
            </div>
          </>
        )}
        {msg && <div className={msg.kind}>{msg.text}</div>}
        <details className="small" style={{ marginTop: 6 }}>
          <summary>Settings</summary>
          <label className="row" style={{ gap: 6, marginTop: 4 }} title="On: a filled form is submitted, the code the site emails is typed, and the job is marked applied when the site confirms. Off: it stops before Submit.">
            <input type="checkbox" checked={b.autoSubmit} onChange={(e) => setBid({ autoSubmit: e.target.checked })} />
            <span>
              <b>Submit by itself</b> (press Submit, type the emailed code, check the site&apos;s &quot;thank you&quot;, mark applied)
            </span>
          </label>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
            <label title="Wait this long at the site for the email; then press Resend once and set the job aside">
              Wait here for email (min){' '}
              <input type="number" min={1} max={10} style={{ width: 56 }} value={b.resendMin} onChange={(e) => setBid({ resendMin: num(e.target.value, 1, 10, 1) })} />
            </label>
            <label title="A job set aside gives up when its email has not come after this long">
              Email wait in total (min){' '}
              <input type="number" min={2} max={60} style={{ width: 56 }} value={b.waitMin} onChange={(e) => setBid({ waitMin: num(e.target.value, 2, 60, 5) })} />
            </label>
            <label title="A step with no progress for this long stops the job (it is saved for checking) and the next job starts">
              No progress limit (s){' '}
              <input type="number" min={20} max={600} style={{ width: 60 }} value={b.stallSec} onChange={(e) => setBid({ stallSec: num(e.target.value, 20, 600, 60) })} />
            </label>
            <label>
              Most tabs open{' '}
              <input type="number" min={1} max={50} style={{ width: 56 }} value={b.maxTabs} onChange={(e) => setBid({ maxTabs: num(e.target.value, 1, 50, 25) })} />
            </label>
          </div>
          <p className="muted">
            Keep the profile&apos;s Outlook (outlook.live.com / outlook.office.com) logged in in this Chrome profile. "Real clicks" must be on (Apply tab) for
            Workday.
          </p>
        </details>
      </div>

      {run && run.jobs.some((j) => j.lostTab) && (
        <div className="lost-tabs small">
          <b>Chrome was closed: {run.jobs.filter((j) => j.lostTab).length} job tab(s) are gone.</b> Their jobs are kept here.
          <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
            <button className="primary small" disabled={busy} onClick={() => void act(() => bg({ type: 'bid-reopen', fill: true }), 'Tabs opened again; the forms are filled again one at a time.')}>
              Reopen and fill again
            </button>
            <button className="small" disabled={busy} onClick={() => void act(() => bg({ type: 'bid-reopen', fill: false }), 'Tabs opened again.')}>
              Only reopen tabs
            </button>
          </div>
          <div className="muted" style={{ marginTop: 4 }}>
            Tip: Chrome Settings → On startup → <b>Continue where you left off</b> brings the tabs back by themselves (Auto bid links them again).
          </div>
        </div>
      )}
      {run &&
        (() => {
          const cur = run.jobs.find((j) => j.jobId === run.current || isActive(j.state));
          if (!cur) return null;
          const t = elapsed(cur, Date.now());
          return (
            <div className="bid-now" onClick={() => cur.tabId !== undefined && void act(() => bg({ type: 'bid-focus', jobId: cur.jobId }))} style={{ cursor: cur.tabId !== undefined ? 'pointer' : undefined }} title="Show its tab">
              <span className="now-tag">NOW</span>
              <span className="big">{cur.title}</span> <span className="muted">· {cur.company}</span>
              <div className="small">
                <b>{cur.stage ? STAGE_LABEL[cur.stage] : stateWord(cur.state)}</b>
                {t !== null && ` · ${clock(t)}`} — {cur.note}
              </div>
            </div>
          );
        })()}
      {run && (
        <div className="bid-legend small">
          {(['working', 'waiting', 'ready', 'applied', 'needs', 'failed', 'skipped', 'queued'] as BidState[]).map((st) => (
            <span key={st} className={`state-tag st-${st}`}>
              {stateWord(st)}
            </span>
          ))}
          <span className="state-tag applied">Applied ✓</span>
        </div>
      )}
      {run && (
        <ul className="list">
          {run.jobs.map((j: BidJob) => {
            const s = STATE[j.state];
            const isOpen = open.has(j.jobId);
            const current = j.jobId === run.current || isActive(j.state);
            const t = elapsed(j, Date.now());
            const wait = j.state === 'waiting' && j.wait && !j.wait.found ? left(j.wait.deadline - Date.now()) : null;
            const finished = finishedState(j.state);
            const fields = j.fields ?? [];
            const needFields = fields.filter((f) => f.status === 'failed' || (f.required && f.status === 'empty')).length;
            const cover = covers[j.jobId];
            return (
              <li key={j.jobId} className={`bid-job st-${j.state}${j.applied ? ' applied' : ''}${current ? ' current' : ''}`}>
                <div className="row" onClick={() => toggle(j.jobId)} style={{ cursor: 'pointer' }} title="Show / hide the details">
                  <span className={`ic ${s.cls}`}>{s.icon}</span>
                  <span className="grow">
                    {current && <span className="now-tag">NOW</span>}
                    <span className={`state-tag st-${j.state}`}>{stateWord(j.state)}</span>
                    {j.applied && j.state !== 'applied' && <span className="state-tag applied">Applied ✓</span>}
                    {j.lostTab && <span className="state-tag st-needs">tab lost</span>}
                    {j.byAgent && (
                      <span className="state-tag st-queued" title="Added by the Auto agent (Jobs tab)">
                        agent
                      </span>
                    )}
                    <span className="title-line" style={current ? { fontWeight: 800 } : undefined}>
                      {j.title}
                    </span>{' '}
                    <span className="muted small">· {j.company}</span>
                    <div className={`small ${s.cls}`}>
                      {j.stage && !finishedState(j.state) ? STAGE_LABEL[j.stage] : stateWord(j.state)}
                      {t !== null && ` · ${clock(t)}`}
                      {wait && ` · ${wait} left`}
                      {j.note && ` — ${j.note}`}
                    </div>
                    <div className="stages">
                      {STAGES.map((st) => {
                        const m = MARK[j.stages?.[st.key] ?? 'todo'];
                        return (
                          <span key={st.key} className={`stage ${m.cls}`} title={`${st.label}: ${m.word}`}>
                            {m.icon} {st.short}
                          </span>
                        );
                      })}
                      {j.submitShot && (
                        <a
                          href="#"
                          className="stage shot-link"
                          title={`The whole form as it was right before Submit (${new Date(j.submitShot.at).toLocaleString()}): opens in a new tab`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation(); // the row stays as it is
                            void act(() => openSnapshot(j.submitShot!.key));
                          }}
                        >
                          🖼 Before Submit
                        </a>
                      )}
                    </div>
                  </span>
                  <span className="muted small">{isOpen ? '▴' : '▾'}</span>
                </div>

                {isOpen && (
                  <div className="bid-details small">
                    {j.reason && j.state !== 'ready' && j.state !== 'applied' && <div className={j.state === 'skipped' ? 'warn' : 'error'}>{j.reason}</div>}
                    <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                      {j.tabId !== undefined ? (
                        <button className="small" disabled={busy} onClick={() => void act(() => bg({ type: 'bid-focus', jobId: j.jobId }))}>
                          Open tab
                        </button>
                      ) : (
                        !j.lostTab &&
                        (j.state === 'ready' || j.state === 'needs' || j.state === 'failed') && (
                          <button
                            className="small"
                            disabled={busy}
                            title="Its tab was closed (by the Auto agent after 30 min, or by you): open its last page again (press Again to fill it)"
                            onClick={() => void act(() => bg({ type: 'bid-focus', jobId: j.jobId, reopen: true }))}
                          >
                            Open tab
                          </button>
                        )
                      )}
                      {!j.applied && j.tabId !== undefined && (j.state === 'ready' || j.state === 'needs' || j.state === 'failed') && (
                        <button
                          className={`small${j.state === 'ready' ? ' primary' : ''}`}
                          disabled={busy}
                          title="Press this tab's Submit once (next in line); the site's answer is checked, a code it emails is typed, and the job is marked applied when the site confirms"
                          onClick={() =>
                            confirm(`Submit "${j.title}" at ${j.company} now?`) && void act(() => bg({ type: 'bid-submit', jobId: j.jobId }), `"${j.title}": Submit is next in line.`)
                          }
                        >
                          Submit
                        </button>
                      )}
                      {(j.applied || finished) && (
                        <button
                          className={`small${j.applied || j.state === 'ready' ? '' : ' primary'}`}
                          disabled={busy}
                          onClick={() =>
                            void act(
                              () => bg({ type: 'bid-applied', jobId: j.jobId, applied: !j.applied }),
                              j.applied ? `"${j.title}": applied mark cancelled.` : `"${j.title}" marked applied.`
                            )
                          }
                          title={j.applied ? 'Not really sent? Remove the applied mark' : 'You pressed Submit on the site: mark this job applied'}
                        >
                          {j.applied ? 'Cancel applied' : 'Mark applied'}
                        </button>
                      )}
                      {(finished || (j.state === 'waiting' && !j.wait?.found)) && (
                        <button
                          className="small"
                          disabled={busy}
                          onClick={() => void act(() => bg({ type: 'bid-continue', jobId: j.jobId }), 'Next in line.')}
                          title={
                            j.state === 'ready' || j.applied || j.state === 'skipped'
                              ? 'Do it once more (also when applied or ready): it goes first and continues from the page its tab is on'
                              : 'Fixed it by hand? It goes first and continues from the page its tab is on (or waits for the email again)'
                          }
                        >
                          Again
                        </button>
                      )}
                      <button className="small" disabled={busy} onClick={() => void act(() => bg({ type: 'bid-chat', jobId: j.jobId }))} title="This job's DeepSeek chat (form questions and answers)">
                        Chat
                      </button>
                      <button
                        className="small danger"
                        disabled={busy || j.applied}
                        title={j.applied ? 'Applied jobs are kept (Cancel applied first)' : 'Not bidding this job: its resume and cover letter are deleted, the job leaves the Todo tab and is marked deleted, its tab closes'}
                        onClick={() =>
                          confirm(
                            `Not bidding "${j.title}"?\n\nIts resume and cover letter are deleted, it leaves the Todo tab and its tab closes. The job is marked deleted, so it does not come back when jobs are fetched (tick "hide resume deleted" in the Jobs tab).`
                          ) &&
                          void act(async () => {
                            const r = await bg<{ note: string }>({ type: 'bid-delete', jobId: j.jobId });
                            setMsg({ kind: 'ok', text: `"${j.title}": ${r.note}` });
                          })
                        }
                      >
                        Delete
                      </button>
                      <button className="small" disabled={busy} title="Only remove this row (nothing is deleted, the tab stays)" onClick={() => void act(() => bg({ type: 'bid-remove', jobId: j.jobId }))}>
                        ×
                      </button>
                    </div>

                    <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                      <span className="muted">Files:</span>
                      <button className="small" disabled={busy || !j.pdfFileId} onClick={() => void act(() => openServerFile(j.pdfFileId!))}>
                        Resume PDF
                      </button>
                      <button className="small" disabled={busy || !j.docxFileId} onClick={() => void act(() => openServerFile(j.docxFileId!))}>
                        Resume DOCX
                      </button>
                      <button className="small" disabled={busy} onClick={() => void showCover(j)} title="The cover letter written for this job (when the form needed one)">
                        Cover letter
                      </button>
                      <button className="small" onClick={() => download(`Auto bid - ${fileSafe(j.company)} - ${fileSafe(j.title)}.txt`, jobLogText(j, run))} title="Steps, fields and timeline as a text file">
                        Log
                      </button>
                    </div>
                    {cover !== undefined && (cover ? <pre className="cover">{cover}</pre> : <div className="muted">No cover letter for this job (the form did not need one).</div>)}

                    {!!j.snapshots?.length && (
                      <div>
                        <span className="muted">Saved for checking (resume-helper-server/storage/):</span>
                        <ul className="events">
                          {j.snapshots.map((x) => (
                            <li key={x.key}>
                              {x.what === 'page' ? '📄 ' : '🖼 '}
                              {x.what === 'page' ? (
                                <code>{x.key}</code>
                              ) : (
                                <a
                                  href="#"
                                  title="Open it in a new tab"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    void act(() => openSnapshot(x.key));
                                  }}
                                >
                                  {x.what === 'submit' ? 'Before Submit' : 'Screenshot'} <code>{x.key}</code>
                                </a>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {fields.length > 0 && (
                      <details open={needFields > 0}>
                        <summary>
                          Fields: {fields.filter((f) => f.status === 'filled').length} filled · {fields.filter((f) => f.status === 'check').length} to check · {needFields} need you ·{' '}
                          {fields.filter((f) => f.status === 'skipped' || (!f.required && f.status === 'empty')).length} left empty
                        </summary>
                        <ul className="fields">
                          {fields.map((f, i) => {
                            const bad = f.status === 'failed' || (f.required && f.status === 'empty');
                            return (
                              <li key={i} title={f.note ?? ''} style={{ cursor: 'default' }}>
                                <span className={`ic ${bad ? 'err-t' : f.status === 'check' ? 'warn-t' : f.status === 'filled' ? 'ok-t' : 'muted'}`}>{FIELD_ICON[f.status]}</span>
                                <span className="grow">
                                  {f.label}
                                  {f.required && <span className="err-t"> *</span>}
                                  <span className="muted"> = {f.value || '(empty)'}</span>
                                  {f.source && <span className="muted"> · {f.source}</span>}
                                  {f.note && <div className="muted">{f.note}</div>}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}

                    {j.log.length > 0 && (
                      <details open={j.state !== 'ready'}>
                        <summary>Timeline ({j.log.length})</summary>
                        <ul className="events">
                          {j.log.map((l, i) => (
                            <li key={i} className={l.level === 'error' ? 'err-t' : l.level === 'warn' ? 'warn-t' : ''}>
                              <span className="t">{new Date(l.at).toLocaleTimeString()}</span>
                              {l.stage && <span className="muted">[{STAGES.find((x) => x.key === l.stage)?.short}] </span>}
                              {l.text}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
