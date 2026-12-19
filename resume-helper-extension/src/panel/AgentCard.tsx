import { useEffect, useState } from 'react';
import { toErrorInfo, type AutobidSite } from 'resume-helper-shared';
import type { ProfileLite } from '../../entrypoints/sidepanel/App';
import { AGENT, clockText, untilText } from '../bid/agent-plan';
import type { AgentView } from '../bid/auto-agent';
import { apiCall } from '../common/api';
import { filtersText, type JobFilters } from '../common/job-filters';
import type { Settings } from '../common/settings';
import { bg, useInterval } from './hooks';

/**
 * The Auto agent, at the top of the Jobs tab (docs/PLAN-v6-agent.md): Start / Stop / Round now, what it does and
 * why it waits, today's count, the filters it uses (the Jobs tab's, as they are), its rules and the site list (read
 * only: the admin edits it on the dashboard).
 */
export function AgentCard({
  profile,
  filters,
  settings,
  onChange
}: {
  profile: ProfileLite | null;
  /** The Jobs tab filters now (every round of the agent uses them as they are). */
  filters: JobFilters;
  settings: Settings;
  /** The agent went on / off (the Jobs tab says its own Auto-fetch waits). */
  onChange?: (on: boolean) => void;
}) {
  const [view, setView] = useState<AgentView | null>(null);
  const [sites, setSites] = useState<AutobidSite[] | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () =>
    bg<AgentView>({ type: 'agent-state' })
      .then((v) => setView({ state: v.state, doing: v.doing }))
      .catch(() => undefined);
  useInterval(() => void refresh(), 3000);
  useInterval(() => {
    apiCall<{ sites: AutobidSite[] }>('/autobid-sites')
      .then((r) => setSites(r.sites))
      .catch(() => undefined);
  }, 120_000);

  const st = view?.state ?? null;
  const on = !!st?.on;
  const paused = on && !!st?.pause;
  useEffect(() => onChange?.(on), [on]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setMsg(null);
    setBusy(true);
    try {
      await fn();
      if (ok) setMsg({ kind: 'ok', text: ok });
      await refresh();
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    } finally {
      setBusy(false);
    }
  }

  const start = () =>
    act(async () => {
      if (!profile) throw new Error('Choose a profile at the top first.');
      if (!profile.hasPrompt) throw new Error('This profile has no prompt. Add it in the dashboard.');
      await bg({ type: 'agent-start', profileId: profile.id, profileName: profile.name });
    }, `Auto agent on for ${profile?.name ?? 'the profile'}: the first round starts now.`);

  const now = Date.now();
  const allow = (sites ?? []).filter((s) => s.enabled && s.kind === 'allow');
  const block = (sites ?? []).filter((s) => s.enabled && s.kind === 'block');

  return (
    <div className="card" style={on ? { borderColor: paused ? '#f59e0b' : '#22c55e', borderWidth: 2 } : undefined}>
      <div className="row">
        <b className="grow">
          Auto agent{' '}
          <span className={`state-tag ${on ? (paused ? 'st-needs' : 'st-ready') : 'st-skipped'}`}>{on ? (paused ? 'PAUSED' : 'ON') : 'off'}</span>
        </b>
        {(!on || paused) && (
          <button
            className="primary"
            disabled={busy || !profile}
            onClick={() => void start()}
            title={`Every ${settings.agent.everyMin} min: look at the Jobs list (the jobs Auto-fetch brings), take the ones on the site list that fit the filters below, move them to the Auto bid tab`}
          >
            {paused ? 'Start again' : 'Start'}
          </button>
        )}
        {on && !paused && (
          <button disabled={busy || !!view?.doing} onClick={() => void act(() => bg({ type: 'agent-round-now' }))} title="Do a round now instead of waiting for it">
            Round now
          </button>
        )}
        {on && (
          <button className="danger" disabled={busy} onClick={() => void act(() => bg({ type: 'agent-stop' }), 'Auto agent stopped. The jobs already in the Auto bid line go on.')}>
            Stop
          </button>
        )}
      </div>

      {!on && (
        <div className="small muted">
          Press Start and it works by itself, day and night: every {settings.agent.everyMin} min it looks at the Jobs list (the jobs Auto-fetch brings), takes the ones that fit the filters below and whose apply
          link is on the site list, and moves up to {AGENT.maxWaiting} at a time to the Auto bid tab of <b>{profile?.name ?? 'the profile chosen at the top'}</b>, which applies to them one by one.
          {st?.lastResult && <div>Last: {st.lastResult}</div>}
        </div>
      )}

      {on && st && (
        <div className="small" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div>
            For <b>{st.profileName}</b> · filters (the Jobs tab's, as they are): {filtersText(filters)}
          </div>
          {paused && st.pause && (
            <div className="error">
              Paused: {st.pause.reason}{' '}
              {st.pause.retryAt ? `It tries again by itself ${untilText(st.pause.retryAt, now)} (${clockText(st.pause.retryAt)}), or press Start again.` : 'Fix it, then press Start again.'}
            </div>
          )}
          {!paused && view?.doing && <div className="ok">⏳ {view.doing}</div>}
          {!paused && !view?.doing && st.waiting && <div className="warn">{st.waiting}</div>}
          {!paused && !view?.doing && (
            <div className="muted">
              Next look at the Jobs list {untilText(st.nextRoundAt, now)} ({clockText(st.nextRoundAt)}; every {settings.agent.everyMin} min: the setting next to Auto-fetch)
            </div>
          )}
          {st.lastResult && <div className="muted">Last round {st.lastResult}</div>}
          <div>
            Today: <b>{st.appliedToday ?? '?'}</b> of {st.dailyLimit ?? AGENT.dailyCap} applied for {st.profileName} · {st.today.added} job(s) moved to the Auto bid tab by the agent
            {st.today.gaveUp ? ` · ${st.today.gaveUp} given up on (back in the Jobs list)` : ''}
          </div>
          {profile && profile.id !== st.profileId && <div className="warn">The agent works for {st.profileName}, not for the profile chosen at the top. Stop and Start to change it.</div>}
        </div>
      )}

      <details className="small">
        <summary className="muted">Rules and sites</summary>
        <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
          <li>
            It does not fetch: Auto-fetch (below) brings new jobs into the Jobs list, and the agent looks at that list. Only jobs whose apply link contains an <b>Allow</b> site
            (a <b>Block</b> site wins), any age, newest first; never a company already applied to (one per company), never a job in the line, done, deleted or given up on before.
          </li>
          <li>
            Up to {AGENT.maxWaiting} jobs waiting or being worked on in the line (Failed and Needs-you jobs do not count); a daily limit per profile set by the admin on the dashboard
            ({st?.dailyLimit ?? AGENT.dailyCap} for this profile). No working hours: it works day and night.
          </li>
          <li>Jobs moved to the Auto bid tab (by the agent or by you) leave the Jobs list on every computer, and two computers never take the same job. × in the Auto bid tab brings a job back.</li>
          <li>
            Needs-you / Failed tabs close after {AGENT.needsTabMin} min (at most {AGENT.maxNeedsTabs} open); the job stays in the Bid tab, "Open tab" opens its page again. A Failed job
            is tried once more by itself after {AGENT.retryFailedMin} min; if it fails again, or a job waits for you {AGENT.giveUpNeedsHours} h, it goes back to the Jobs list marked "Auto bid failed"
            with the reason, and the agent never picks it again.
          </li>
          <li>A resume marked "needs review" is not used: the job stops in Needs you ("Again" goes on with it).</li>
          <li>
            It pauses with a notification when {AGENT.failStreak} jobs Failed in a row ({AGENT.pauseRetryMin} min), or when the server cannot be reached.
          </li>
          <li>It keeps the computer awake while on, and goes on by itself after Chrome restarts.</li>
        </ul>
        <div>
          Allowed sites:{' '}
          {sites === null ? '…' : allow.length ? allow.map((s) => s.pattern).join(', ') : <span className="err-t">none (the agent bids on nothing)</span>}
          {block.length > 0 && <> · blocked: {block.map((s) => s.pattern).join(', ')}</>}
          {' · '}
          <a href={`${settings.serverUrl}/autobid-sites`} target="_blank" rel="noreferrer">
            the list on the dashboard
          </a>
        </div>
      </details>
      {msg && <div className={msg.kind}>{msg.text}</div>}
    </div>
  );
}
