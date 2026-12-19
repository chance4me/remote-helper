/**
 * THE AUTO AGENT (docs/PLAN-v6-agent.md). Press Start once: from then on it watches the Jobs list (the jobs the
 * Jobs tab's auto fetch brings), keeps the ones on the sites of the admin's list, and moves them to the Auto bid
 * tab (the line, a queue that applies to them), all day and night, without a person. It does not fetch jobs itself.
 *
 *   every minute  housekeeping: one automatic "Again" for a Failed job (30 min later); a job that Failed again, or
 *                 waited 24 h for you, goes back to the Jobs tab with the reason (never picked again); Needs-you /
 *                 Failed tabs closed after 30 min (at most 10 open); 3 Failed in a row = pause 15 min; the line's
 *                 claims kept fresh; the list kept short
 *   every round   (the setting: every 10 min by default) the daily limit, room in the line, the Jobs list with the
 *                 Jobs tab's filters as they are now, the allowed sites, the server's claim (one computer per job),
 *                 the jobs added to the end of the line (they leave the Jobs tab)
 *
 * The decisions are in agent-plan.ts (pure, tested); this file does the work. Its state is kept in
 * chrome.storage.local ("autoAgent"): after Chrome restarts it goes on by itself. The computer is kept awake.
 */
import { AppError, toErrorInfo, type AutobidSite } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import { jobListParams, savedJobFilters, type JobFilters } from '../common/job-filters';
import { holdAwake } from '../common/keep-awake';
import { fetchSources, getSettings } from '../common/settings';
import {
  AGENT,
  AGENT_PAUSE_CODE,
  chooseJobs,
  lineCompanies,
  clockText,
  failedInARow,
  giveUpsDue,
  lineBlock,
  lineLoad,
  localDay,
  localMidnight,
  rememberAdded,
  retriesDue,
  roomFor,
  sentence,
  tabsToClose,
  type AgentCandidate,
  type AgentState
} from './agent-plan';
import type { BidRunner } from './bid-runner';

const KEY = 'autoAgent';
const ALARM = 'agent-tick';

export type AgentMessage =
  /** Start (or start again after a pause) for this profile. (`filters`: sent by older panels, not used: every round reads the Jobs tab's filters.) */
  | { type: 'agent-start'; profileId: string; profileName: string; filters?: JobFilters }
  | { type: 'agent-stop' }
  | { type: 'agent-state' }
  /** Do a round now instead of waiting for it. */
  | { type: 'agent-round-now' };

/** What the Jobs tab's card shows. */
export interface AgentView {
  state: AgentState | null;
  /** What it is doing right now ("Fetching new jobs from Jobright…"), or null. */
  doing: string | null;
}

/** Minutes before trying again after a round failed (server offline…). */
const RETRY_MIN = 5;

/** Tabs a person is using: the tab shown in the window in front, and any tab looked at in the last 10 min. */
async function tabsInUse(now: number): Promise<Set<number>> {
  const out = new Set<number>();
  const front = await chrome.windows.getLastFocused().catch(() => null);
  for (const t of await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[])) {
    if (t.id === undefined) continue;
    const seen = (t as { lastAccessed?: number }).lastAccessed;
    if ((t.active && t.windowId === front?.id) || (typeof seen === 'number' && now - seen < AGENT.tabInUseMin * 60_000)) out.add(t.id);
  }
  return out;
}

export class AutoAgent {
  private state: AgentState | null = null;
  private readonly loaded: Promise<void>;
  /** A round or the housekeeping is running (never two at once). */
  private busy = false;
  private doing: string | null = null;

  constructor(private readonly bid: BidRunner) {
    this.loaded = chrome.storage.local
      .get(KEY)
      .then(async (r) => {
        this.state = (r[KEY] as AgentState | undefined) ?? null;
        // Chrome (or the extension's background) started again while the agent was on: it goes on
        if (this.state?.on) await this.wake();
      })
      .catch(() => undefined);
    chrome.alarms.onAlarm.addListener((a) => {
      if (a.name === ALARM) void this.tick();
    });
    chrome.runtime.onMessage.addListener((msg: { type?: string }, sender, sendResponse) => {
      if (!msg?.type?.startsWith('agent-') || sender.tab) return undefined;
      this.onPanel(msg as AgentMessage).then(
        (v) => sendResponse({ ok: true, ...((v as object) ?? {}) }),
        (e) => {
          const info = toErrorInfo(e);
          sendResponse({ ok: false, code: info.code, message: info.message });
        }
      );
      return true;
    });
  }

  /** On (also while paused). */
  async isOn(): Promise<boolean> {
    await this.loaded;
    return !!this.state?.on;
  }

  private async save() {
    if (this.state) await chrome.storage.local.set({ [KEY]: this.state });
  }

  /** On: its alarm every minute, and the computer kept awake. */
  private async wake() {
    holdAwake('agent', true);
    if (!(await chrome.alarms.get(ALARM).catch(() => undefined))) await chrome.alarms.create(ALARM, { periodInMinutes: 1, delayInMinutes: 0.5 });
  }

  // ---------------------------------------------------------------- panel

  private async onPanel(msg: AgentMessage): Promise<unknown> {
    await this.loaded;
    switch (msg.type) {
      case 'agent-state':
        return { state: this.state, doing: this.doing } satisfies AgentView;
      case 'agent-start':
        return this.start(msg.profileId, msg.profileName);
      case 'agent-stop':
        return this.stop();
      case 'agent-round-now': {
        const st = this.state;
        if (!st?.on) throw new AppError('VALIDATION', 'The agent is off: press Start.');
        if (st.pause) throw new AppError('CONFLICT', 'The agent is paused: press Start to go on.');
        if (this.busy) throw new AppError('CONFLICT', 'A round is running already.');
        st.nextRoundAt = Date.now();
        await this.save();
        void this.tick();
        return {};
      }
    }
  }

  private async start(profileId: string, profileName: string) {
    if (!profileId) throw new AppError('VALIDATION', 'Choose a profile at the top first.');
    if (this.busy) throw new AppError('CONFLICT', 'The agent is busy for a moment: press Start again in a few seconds.');
    const run = await this.bid.agentView();
    if (run && run.profileId !== profileId && lineBlock(run, profileId)) {
      throw new AppError('CONFLICT', `The Auto bid line is still going for ${run.profileName}: let it finish or stop it in the Bid tab first, or choose ${run.profileName} at the top.`);
    }
    const { sites } = await apiCall<{ sites: AutobidSite[] }>('/autobid-sites');
    if (!sites.some((s) => s.enabled && s.kind === 'allow')) {
      throw new AppError('VALIDATION', 'The site list has no Allow entry: the agent would bid on nothing. The admin adds sites on the dashboard ("Auto bid sites").');
    }
    const now = Date.now();
    const old = this.state;
    if (old?.pause?.pausedLine) await this.bid.agentResumeLine(AGENT_PAUSE_CODE);
    const day = localDay(new Date(now));
    const same = old?.profileId === profileId;
    this.state = {
      on: true,
      profileId,
      profileName,
      startedAt: now,
      everyMin: (await getSettings()).agent.everyMin,
      nextRoundAt: now,
      lastResult: old?.on && old.pause ? 'Started again after the pause.' : 'Started.',
      pause: null,
      offline: 0,
      streakFrom: now,
      // never added twice, also after Stop and Start (same profile)
      added: same ? old!.added : [],
      ...(same && old!.appliedToday !== undefined ? { appliedToday: old!.appliedToday } : {}),
      ...(same && old!.dailyLimit !== undefined ? { dailyLimit: old!.dailyLimit } : {}),
      today: same && old!.today.day === day ? old!.today : { day, added: 0 }
    };
    await this.save();
    await this.wake();
    void this.tick();
    return { state: this.state };
  }

  private async stop() {
    const st = this.state;
    if (!st) return {};
    st.on = false;
    st.pause = null;
    st.waiting = undefined;
    st.lastResult = 'Stopped. The jobs already in the Auto bid line go on (Bid tab: Stop stops them too).';
    await this.save();
    await chrome.alarms.clear(ALARM).catch(() => undefined);
    holdAwake('agent', false);
    return { state: st };
  }

  // ---------------------------------------------------------------- every minute

  async tick(): Promise<void> {
    await this.loaded;
    const st = this.state;
    if (!st?.on || this.busy) return;
    this.busy = true;
    try {
      if (st.pause?.retryAt && Date.now() >= st.pause.retryAt) await this.goOn(st, 'The pause is over: going on.');
      await this.housekeeping(st, Date.now());
      if (st.on && !st.pause && Date.now() >= st.nextRoundAt) await this.round(st);
    } catch (e) {
      await this.roundFailed(st, e);
    } finally {
      this.busy = false;
      this.doing = null;
      if (this.state === st) await this.save();
    }
  }

  private async roundFailed(st: AgentState, e: unknown) {
    const info = toErrorInfo(e);
    st.nextRoundAt = Date.now() + RETRY_MIN * 60_000;
    if (info.code === 'UNAUTHORIZED') return this.pause(st, 'The extension is logged out of Resume Helper: log in again (side panel).');
    if (info.code !== 'SERVER_OFFLINE') {
      st.lastResult = `${clockText(Date.now())}: the round failed: ${info.message}`;
      return;
    }
    st.offline = (st.offline ?? 0) + 1;
    if (st.offline >= AGENT.offlineRounds) {
      return this.pause(st, `The server could not be reached ${st.offline} rounds in a row (${info.message}).`, Date.now() + AGENT.pauseRetryMin * 60_000);
    }
    st.waiting = `The server could not be reached (${st.offline} of ${AGENT.offlineRounds} tries): trying again in ${RETRY_MIN} min.`;
  }

  /** The agent pauses and says so (a Chrome notification). `retryAt`: it goes on by itself then. */
  private async pause(st: AgentState, reason: string, retryAt?: number, pausedLine = false) {
    st.pause = { reason, at: Date.now(), ...(retryAt ? { retryAt } : {}), ...(pausedLine ? { pausedLine: true } : {}) };
    st.waiting = undefined;
    const how = retryAt ? `It tries again by itself at ${clockText(retryAt)} (or press Start).` : 'Fix it, then press Start in the Jobs tab.';
    chrome.notifications.create(`agent-pause-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('/icon/128.png'),
      title: 'Auto agent paused',
      message: `${reason} ${how}`,
      priority: 2
    });
    await this.save();
  }

  /** The pause is over (its time came, or Start was pressed): the line it paused runs again, a round now. */
  private async goOn(st: AgentState, why: string) {
    if (st.pause?.pausedLine) await this.bid.agentResumeLine(AGENT_PAUSE_CODE);
    st.pause = null;
    st.offline = 0;
    st.streakFrom = Date.now();
    st.nextRoundAt = Date.now();
    st.lastResult = why;
  }

  private async housekeeping(st: AgentState, now: number) {
    const run = await this.bid.agentView();
    if (!run || run.profileId !== st.profileId) return;
    // a Failed job of the agent: one automatic "Again" 30 min later (before its tab would be closed)
    for (const j of retriesDue(run, now)) await this.bid.agentRetry(j.jobId);
    const inUse = await tabsInUse(now);
    // Failed again after that "Again", or waiting for you for 24 h: back to the Jobs tab with the reason
    for (const g of giveUpsDue(run, now, inUse)) {
      if (await this.bid.agentGiveUp(g.job.jobId, g.reason).catch(() => false)) st.today.gaveUp = (st.today.gaveUp ?? 0) + 1;
    }
    // Needs-you / Failed tabs: closed after 30 min, never more than 10 open (a tab a person uses stays)
    const close = tabsToClose(run, now, inUse);
    if (close.length) {
      await this.bid.agentCloseTabs(
        close.map((j) => j.jobId),
        `Tab closed by the Auto agent (left ${AGENT.needsTabMin} min, or more than ${AGENT.maxNeedsTabs} such tabs). The job stays here: "Open tab" opens its page again.`
      );
    }
    // 3 of its jobs Failed in a row: something is wrong on this computer (or the sites): the line and the agent pause
    if (!st.pause) {
      const reasons = failedInARow(run, st.streakFrom);
      if (reasons) {
        const retryAt = now + AGENT.pauseRetryMin * 60_000;
        const last = reasons[0]!.length > 140 ? `${reasons[0]!.slice(0, 140)}…` : reasons[0]!;
        const text = `${AGENT.failStreak} jobs in a row Failed (last: "${last}"). The internet / proxy of this computer, or the sites, may have a problem.`;
        const paused = await this.bid.agentPauseLine({ code: AGENT_PAUSE_CODE, text: `Paused by the Auto agent: ${text}`, at: now, retryAt });
        await this.pause(st, text, retryAt, paused);
      }
    }
    await this.bid.refreshClaims();
    await this.bid.agentPrune(AGENT.keepFinished);
  }

  // ---------------------------------------------------------------- a round

  private async round(st: AgentState) {
    const now = Date.now();
    const d = new Date(now);
    const s = await getSettings();
    st.everyMin = s.agent.everyMin;
    const next = now + st.everyMin * 60_000;
    st.lastRoundAt = now;
    st.waiting = undefined;
    const day = localDay(d);
    if (st.today.day !== day) st.today = { day, added: 0 };
    const wait = (why: string, at: number) => {
      st.waiting = why;
      st.nextRoundAt = at;
    };

    // 1) may it add jobs now? (no working hours: it works day and night)
    const run = await this.bid.agentView();
    const block = lineBlock(run, st.profileId);
    if (block) return wait(`${sentence(block)} It adds jobs again when the line runs.`, now + 2 * 60_000);
    const since = localMidnight(d).toISOString();
    const today = await apiCall<{ applied: number; limit?: number }>(
      `/agent/today?profileId=${encodeURIComponent(st.profileId)}&since=${encodeURIComponent(since)}`
    );
    const applied = today.applied;
    const limit = typeof today.limit === 'number' ? today.limit : AGENT.dailyCap;
    st.offline = 0;
    st.appliedToday = applied;
    st.dailyLimit = limit;
    const recheck = now + AGENT.limitRecheckMin * 60_000;
    if (limit <= 0) return wait(`This profile's daily limit is 0 (set on the dashboard, Auto agent page): no jobs are added. It checks again every ${AGENT.limitRecheckMin} minutes.`, recheck);
    if (applied >= limit) {
      return wait(
        `Daily limit reached: ${applied} applications today (limit ${limit}, set on the dashboard). It goes on after midnight, or sooner if the admin raises the limit (checked every ${AGENT.limitRecheckMin} minutes).`,
        recheck
      );
    }

    // 2) room in the line
    const line = run?.profileId === st.profileId ? run : null;
    const load = lineLoad(line);
    const room = roomFor(load, applied, AGENT.maxWaiting, limit);
    if (room <= 0) {
      const why =
        load.waiting >= AGENT.maxWaiting
          ? `The line is full (${load.waiting} jobs waiting): no jobs added this round.`
          : `The ${load.waiting + load.aside} job(s) in the line reach today's limit of ${limit} (${applied} applied): none added for now.`;
      return wait(why, next);
    }

    // 3) the Jobs list with the Jobs tab's filters as they are now (the auto fetch brings new jobs into it),
    // 4) the allowed sites, 5) the jobs to take
    this.doing = 'Looking at the Jobs list…';
    const fetchOff = !s.autoFetch.enabled || !fetchSources(s).length;
    const filters = await savedJobFilters();
    const [{ jobs }, { sites }] = await Promise.all([
      apiCall<{ jobs: AgentCandidate[] }>(`/jobs?${jobListParams(filters, st.profileId, 500).toString()}`),
      apiCall<{ sites: AutobidSite[] }>('/autobid-sites')
    ]);
    const inLine = new Set((line?.jobs ?? []).map((j) => j.jobId));
    const c = chooseJobs(jobs, { sites, inLine, added: new Set(st.added), lineCompanies: lineCompanies(line) });

    // 6) the server's claim (a job goes to one computer), 7) added to the end of the line (it leaves the Jobs tab)
    let added = 0;
    let note = '';
    if (c.picked.length) {
      const ids = c.picked.slice(0, AGENT.claimCandidates).map((j) => j.id);
      const { granted, company } = await apiCall<{ granted: string[]; company?: number }>('/agent/claim', { body: { profileId: st.profileId, jobIds: ids, want: room, since } });
      const byId = new Map(c.picked.map((j) => [j.id, j]));
      const add = granted
        .map((id) => byId.get(id))
        .filter((j): j is AgentCandidate => !!j)
        .map((j) => ({ jobId: j.id, title: j.title, company: j.company, url: j.url }));
      // one application per company: the server also refuses a company applied to or claimed lately (any computer)
      if (company) note = ` (${company} left: their company is applied to or being bid${granted.length + company < Math.min(room, ids.length) ? '; others were taken by another computer' : ''})`;
      else if (granted.length < Math.min(room, ids.length)) note = ' (others were taken by another computer)';
      if (add.length && this.state === st && st.on) {
        this.doing = `Adding ${add.length} job(s) to the Auto bid line…`;
        try {
          added = (await this.bid.agentAdd(st.profileId, st.profileName, add)).added;
          st.added = rememberAdded(st.added, add.map((j) => j.jobId));
          st.today.added += added;
        } catch (e) {
          // the line refused (paused meanwhile, DeepSeek not ready…): the same jobs are offered again next round
          note = `; not added: ${toErrorInfo(e).message.replace(/[.\s]+$/, '')}`;
        }
      }
    }

    // 8) the next round: the setting (every 10 min by default)
    st.nextRoundAt = next;
    const left = [
      c.notSite ? `${c.notSite} on other sites` : '',
      c.gaveUp ? `${c.gaveUp} given up on before` : '',
      c.known ? `${c.known} in the line / done` : '',
      c.company ? `${c.company} at a company applied to or in the line (one per company)` : ''
    ]
      .filter(Boolean)
      .join(', ');
    st.lastResult =
      `${clockText(now)}: ${jobs.length} job(s) in the Jobs list fit the filters, ${c.picked.length} to bid${left ? ` (${left})` : ''}; ` +
      `${added} moved to the Auto bid tab${note}.` +
      (fetchOff ? ' Auto-fetch is off: no new jobs come into the Jobs list (switch it on in the fetch card).' : '');
  }
}
