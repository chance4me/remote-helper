'use client';

import { useState } from 'react';
import { DAILY_LIMIT_MAX, patternProblem, siteVerdict } from 'resume-helper-shared';
import { ErrorBox, Field, toast, useMe } from '@/components/ui';
import { api, fmtDate, useApi } from '@/lib/api';

interface LimitRow {
  id: string;
  name: string;
  color: string;
  status: string;
  /** Its own limit, or null = the default. */
  dailyLimit: number | null;
  /** The limit that applies. */
  limit: number;
  appliedToday: number;
}

/** This browser's midnight (the extension counts the day from its computer's midnight too). */
function midnightIso(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * The daily limit, set here on the server (only the admin changes it): a default for every profile and a profile's
 * own limit, with each profile's applications today. The Auto agent reads it every round; the server never hands
 * out more jobs than the limit leaves.
 */
function DailyLimits({ admin }: { admin: boolean }) {
  const [since] = useState(midnightIso);
  const { data, error, reload } = useApi<{ defaultLimit: number; profiles: LimitRow[] }>(`/agent/limits?since=${encodeURIComponent(since)}`, 60_000);
  const [def, setDef] = useState('');
  const [own, setOwn] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      toast('ok', ok);
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** The typed number (empty = none). */
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const bad = (s: string) => {
    const n = num(s);
    return n !== null && (!Number.isInteger(n) || n < 0 || n > DAILY_LIMIT_MAX);
  };

  return (
    <div className="card">
      <b>Daily limit</b>
      <div className="small muted">
        Applications a day per profile, counted from midnight. When a profile reaches its limit, the Auto agent adds no more jobs for it that day (jobs
        already in its line still finish) and goes on the next morning; it reads the limit again every round, so a change here counts within minutes. 0 =
        the agent adds nothing for that profile.{admin ? '' : ' Only an admin can change it.'}
      </div>
      <ErrorBox error={error ?? err} />
      {data && (
        <>
          <div className="row" style={{ marginTop: 8 }}>
            <Field label="Every profile (default)">
              {admin ? (
                <input
                  type="number"
                  min={0}
                  max={DAILY_LIMIT_MAX}
                  value={def}
                  placeholder={String(data.defaultLimit)}
                  onChange={(e) => setDef(e.target.value)}
                  style={{ width: 120 }}
                />
              ) : (
                <b>{data.defaultLimit}</b>
              )}
            </Field>
            {admin && (
              <button
                className="primary"
                disabled={busy || num(def) === null || bad(def) || num(def) === data.defaultLimit}
                onClick={() =>
                  void save(async () => {
                    await api('/agent/limits', { method: 'PUT', body: { dailyLimit: num(def) } });
                    setDef('');
                  }, `Default daily limit: ${num(def)} applications a day.`)
                }
              >
                Save
              </button>
            )}
            {bad(def) && <span className="small" style={{ color: 'var(--danger)' }}>A whole number from 0 to {DAILY_LIMIT_MAX}.</span>}
          </div>
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table>
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Applied today</th>
                  <th>Limit</th>
                  {admin && <th>Own limit (empty = the default)</th>}
                </tr>
              </thead>
              <tbody>
                {data.profiles.map((p) => {
                  const typed = own[p.id] ?? (p.dailyLimit === null ? '' : String(p.dailyLimit));
                  const changed = num(typed) !== p.dailyLimit;
                  const full = p.appliedToday >= p.limit;
                  return (
                    <tr key={p.id} style={p.status === 'paused' ? { opacity: 0.6 } : undefined}>
                      <td>
                        <span className="dot" style={{ background: p.color }} />
                        {p.name}
                      </td>
                      <td>
                        <b style={full ? { color: 'var(--danger)' } : undefined}>{p.appliedToday}</b> of {p.limit}
                        {full && (
                          <span className="badge failed" style={{ marginLeft: 6 }}>
                            limit reached
                          </span>
                        )}
                      </td>
                      <td>
                        <b>{p.limit}</b> <span className="muted small">{p.dailyLimit === null ? '(default)' : '(own)'}</span>
                      </td>
                      {admin && (
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <input
                            type="number"
                            min={0}
                            max={DAILY_LIMIT_MAX}
                            value={typed}
                            placeholder={`default (${data.defaultLimit})`}
                            onChange={(e) => setOwn((o) => ({ ...o, [p.id]: e.target.value }))}
                            style={{ width: 140 }}
                          />{' '}
                          <button
                            className="small"
                            disabled={busy || !changed || bad(typed)}
                            onClick={() =>
                              void save(
                                async () => {
                                  await api(`/agent/limits/${p.id}`, { method: 'PUT', body: { dailyLimit: num(typed) } });
                                  setOwn((o) => {
                                    const next = { ...o };
                                    delete next[p.id];
                                    return next;
                                  });
                                },
                                num(typed) === null ? `${p.name}: back to the default limit.` : `${p.name}: ${num(typed)} applications a day.`
                              )
                            }
                          >
                            Save
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!data.profiles.length && (
                  <tr>
                    <td colSpan={admin ? 4 : 3} className="muted">
                      No profiles.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

interface Site {
  id: string;
  pattern: string;
  kind: 'allow' | 'block';
  enabled: boolean;
  note: string;
  updatedAt: string;
  updatedBy: string | null;
  matches?: number;
}

interface SitesData {
  sites: Site[];
  days: number;
  recentJobs: number;
  allowedJobs: number;
  suggestions: Array<{ site: string; jobs: number }>;
}

/**
 * The sites the Auto agent may bid on (docs/PLAN-v6-agent.md). One list for everyone; only the admin changes it.
 * An apply link that CONTAINS an Allow entry, and no Block entry, may be bid on.
 */
export default function AutobidSitesPage() {
  const me = useMe();
  const admin = me?.user.role === 'admin';
  const { data, error, reload } = useApi<SitesData>('/autobid-sites?stats=1');
  const [err, setErr] = useState<string | null>(null);
  const [pattern, setPattern] = useState('');
  const [kind, setKind] = useState<'allow' | 'block'>('allow');
  const [note, setNote] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      toast('ok', ok);
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const add = (p = pattern, k = kind, n = note) =>
    run(async () => {
      await api('/autobid-sites', { body: { pattern: p, kind: k, note: n } });
      setPattern('');
      setNote('');
    }, `"${p.trim()}" added (${k === 'allow' ? 'Auto bid may bid on it' : 'never bid on'}).`);

  const sites = data?.sites ?? [];
  const typedProblem = pattern.trim() ? patternProblem(pattern) : null;
  const verdict = link.trim() ? siteVerdict(link.trim(), sites) : null;

  return (
    <div>
      <h1>Auto agent</h1>
      <DailyLimits admin={admin} />

      <h2>Sites</h2>
      <p className="small muted">
        The Auto agent (extension, Jobs tab) bids only on jobs whose apply link <b>contains</b> an <b>Allow</b> entry, and no <b>Block</b> entry
        (Block wins). "workday" also matches myworkdayjobs.com, "jazzhr" also applytojob.com, "greenhouse" also company pages with gh_jid=. One list for
        everyone{admin ? '' : '; only an admin can change it'}.
      </p>
      <ErrorBox error={error ?? err} />

      {data && (
        <div className="kpis">
          <div className="kpi">
            <div className="small muted">Jobs saved in the last {data.days} days</div>
            <b>{data.recentJobs}</b>
          </div>
          <div className="kpi">
            <div className="small muted">Of them on allowed sites</div>
            <b>
              {data.allowedJobs} {data.recentJobs ? `(${Math.round((100 * data.allowedJobs) / data.recentJobs)}%)` : ''}
            </b>
          </div>
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Site (the link contains)</th>
              <th>Rule</th>
              <th>On</th>
              <th>Jobs ({data?.days ?? 14} days)</th>
              <th>Note</th>
              <th>Last change</th>
              {admin && <th />}
            </tr>
          </thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.id} style={s.enabled ? undefined : { opacity: 0.55 }}>
                <td>
                  <b>{s.pattern}</b>
                </td>
                <td>
                  <span className={`badge ${s.kind === 'allow' ? 'ready' : 'failed'}`}>{s.kind === 'allow' ? 'Allow' : 'Block'}</span>
                </td>
                <td>
                  {admin ? (
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      disabled={busy}
                      title={s.enabled ? 'Switch off (the agent ignores this entry)' : 'Switch on'}
                      onChange={() => void run(() => api(`/autobid-sites/${s.id}`, { method: 'PATCH', body: { enabled: !s.enabled } }), `"${s.pattern}" switched ${s.enabled ? 'off' : 'on'}.`)}
                    />
                  ) : s.enabled ? (
                    'yes'
                  ) : (
                    'off'
                  )}
                </td>
                <td>{s.matches ?? '—'}</td>
                <td className="small">{s.note}</td>
                <td className="small">
                  {fmtDate(s.updatedAt)} {s.updatedBy ? `by ${s.updatedBy}` : ''}
                </td>
                {admin && (
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button
                      className="small"
                      disabled={busy}
                      title={s.kind === 'allow' ? 'Never bid on links with this' : 'Allow links with this'}
                      onClick={() =>
                        void run(() => api(`/autobid-sites/${s.id}`, { method: 'PATCH', body: { kind: s.kind === 'allow' ? 'block' : 'allow' } }), `"${s.pattern}" is now ${s.kind === 'allow' ? 'Block' : 'Allow'}.`)
                      }
                    >
                      {s.kind === 'allow' ? 'Make Block' : 'Make Allow'}
                    </button>{' '}
                    <button
                      className="small danger"
                      disabled={busy}
                      onClick={() => confirm(`Remove "${s.pattern}" from the list?`) && void run(() => api(`/autobid-sites/${s.id}`, { method: 'DELETE' }), `"${s.pattern}" removed.`)}
                    >
                      Delete
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {!sites.length && (
              <tr>
                <td colSpan={admin ? 7 : 6} className="muted">
                  The list is empty: the Auto agent bids on nothing.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {admin && (
        <div className="card" style={{ marginTop: 16 }}>
          <b>Add a site</b>
          <div className="row" style={{ marginTop: 8 }}>
            <Field label="The apply link contains">
              <input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="rippling, jobs.gem.com, acme.wd5…" onKeyDown={(e) => e.key === 'Enter' && !typedProblem && pattern.trim() && void add()} />
            </Field>
            <Field label="Rule">
              <select value={kind} onChange={(e) => setKind(e.target.value as 'allow' | 'block')}>
                <option value="allow">Allow (bid on it)</option>
                <option value="block">Block (never bid on it)</option>
              </select>
            </Field>
            <Field label="Note">
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="why (optional)" />
            </Field>
            <button className="primary" disabled={busy || !pattern.trim() || !!typedProblem} onClick={() => void add()}>
              Add
            </button>
          </div>
          {typedProblem && <div className="warn small">{typedProblem}</div>}
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        <b>Test a link</b>
        <div className="row" style={{ marginTop: 8 }}>
          <input className="grow" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste an apply link (https://…)" />
        </div>
        {verdict &&
          (verdict.allowed ? (
            <div className="ok small">Allowed by "{verdict.allow}": the Auto agent may bid on it.</div>
          ) : verdict.block ? (
            <div className="error small">Blocked by "{verdict.block}": never bid on{verdict.allow ? ` (also matches "${verdict.allow}", but Block wins)` : ''}.</div>
          ) : (
            <div className="warn small">Not on the list: the Auto agent skips it.</div>
          ))}
      </div>

      {!!data?.suggestions.length && (
        <div className="card">
          <b>Busiest sites not on the list</b>
          <div className="small muted">Jobs of the last {data.days} days whose site no entry covers: candidates to finish next in Auto bid.</div>
          <table style={{ marginTop: 8 }}>
            <tbody>
              {data.suggestions.map((s) => (
                <tr key={s.site}>
                  <td>
                    <b>{s.site}</b>
                  </td>
                  <td>{s.jobs} job(s)</td>
                  {admin && (
                    <td>
                      <button className="small" disabled={busy || !!patternProblem(s.site)} onClick={() => void add(s.site, 'allow', 'Added from the busiest sites')}>
                        Allow
                      </button>{' '}
                      <button className="small" disabled={busy || !!patternProblem(s.site)} onClick={() => void add(s.site, 'block', 'Added from the busiest sites')}>
                        Block
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
