/**
 * The Auto agent's decisions (docs/PLAN-v6-agent.md), pure so they are tested without Chrome:
 * the room in the line, which jobs of the Jobs list to add, which tabs to close, which Failed job gets its one
 * automatic "Again", which jobs it gives up on (back to the Jobs tab), and when to pause (3 Failed in a row).
 * It does not fetch jobs: the Jobs tab's auto fetch does; the agent watches the Jobs list every few minutes.
 * The side effects (alarms, fetch, server, Auto bid line) live in auto-agent.ts.
 */
import { companyKey, siteVerdict, type AutobidSite } from 'resume-helper-shared';
import type { JobFilters } from '../common/job-filters';
import { isActive, isDone, isFinished, type BidJob, type BidRun } from './plan';

/** The defaults the user chose (2026-12-07). */
export const AGENT = {
  /** Jobs waiting in the line (in line, making the resume, working): the agent tops it up to this. */
  maxWaiting: 10,
  /** Applications per profile per day (this computer's day) when the server sends no limit (older server). The real limit is set on the dashboard. */
  dailyCap: 100,
  /** Minutes between checks once the daily limit is reached (the admin may raise it the same day). */
  limitRecheckMin: 15,
  /** Minutes between looks at the Jobs list when the setting is missing (the setting: next to Auto-fetch). */
  everyMin: 10,
  /** A job left for a person (Needs you) this long goes back to the Jobs tab. */
  giveUpNeedsHours: 24,
  /** Needs-you / Failed tabs: closed after this many minutes, and never more than `maxNeedsTabs` open. */
  needsTabMin: 30,
  maxNeedsTabs: 10,
  /** A tab used by a person this recently is never closed. */
  tabInUseMin: 10,
  /** A Failed agent job gets one automatic "Again" this long after it failed. */
  retryFailedMin: 30,
  /** This many agent jobs Failed in a row: the agent pauses (and tries again by itself after `pauseRetryMin`). */
  failStreak: 3,
  pauseRetryMin: 15,
  /** Rounds in a row the server could not be reached before the agent pauses. */
  offlineRounds: 3,
  /** Finished jobs kept in the line list. */
  keepFinished: 150,
  /** Job ids the agent remembers having added (never added twice). */
  rememberAdded: 3000,
  /** Candidates sent to the server's claim (some may be another computer's). */
  claimCandidates: 40
} as const;

export interface AgentPause {
  reason: string;
  at: number;
  /** Tries again by itself at this time (none = until Start is pressed). */
  retryAt?: number;
  /** The agent also paused the Auto bid line (it resumes the line when it goes on). */
  pausedLine?: boolean;
}

/** What the agent keeps in chrome.storage.local (it goes on after Chrome restarts). */
export interface AgentState {
  on: boolean;
  profileId: string;
  profileName: string;
  /** Old versions: a copy of the filters taken at Start. Now every round uses the Jobs tab's filters as they are. */
  filters?: JobFilters;
  startedAt: number;
  /** Minutes between rounds (the setting, as the last round used it) and when the next round is due. */
  everyMin: number;
  nextRoundAt: number;
  lastRoundAt?: number;
  /** What the last round did (shown on the card). */
  lastResult?: string;
  /** Why it is not adding jobs right now (outside hours, daily limit, line paused…). */
  waiting?: string;
  pause?: AgentPause | null;
  /** Rounds in a row that could not reach the server. */
  offline?: number;
  /** Failed jobs before this time do not count for the "3 Failed in a row" pause (set when it starts / goes on). */
  streakFrom: number;
  /** Job ids the agent added (newest last). */
  added: string[];
  /** Applications today, as the server counted them in the last round. */
  appliedToday?: number;
  /** The profile's daily limit, as the server sent it last. */
  dailyLimit?: number;
  /** Jobs added today (this computer's day), and jobs it gave up on today (back to the Jobs tab). */
  today: { day: string; added: number; gaveUp?: number };
}

/** A job of the server's list (GET /jobs), the parts the agent looks at. */
export interface AgentCandidate {
  id: string;
  url: string;
  title: string;
  company: string;
  applyUrl?: string | null;
  postedAt: string | null;
  createdAt: string;
  taskStatus?: string | null;
  applicationStatus?: string | null;
  /** The profile applied to this job's company with another job (one application per company). */
  companyApplied?: { title: string } | null;
  /** An agent gave up on this job before (the reason): never picked again (a person may send it). */
  autoBidFailed?: string | null;
}

// ---------------------------------------------------------------- clock

/** "2026-12-07" on this computer's calendar. */
export function localDay(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** This computer's midnight (the daily limit counts from it). */
export function localMidnight(now: Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** The text ends with a full stop (a message is joined to the next one). */
export function sentence(s: string): string {
  const t = s.trim();
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** "07:00" (this computer's clock). */
export function clockText(at: number | Date): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- the line

/** The problem code the agent pauses the line with (3 of its jobs Failed in a row). */
export const AGENT_PAUSE_CODE = 'AGENT_FAILS';

/**
 * Why the agent cannot add jobs now (null = it can): its profile's line is paused or stopped (adding would start
 * it again, a person or a problem paused it), or a line of another profile is still going on this computer.
 * A finished or stopped line of another profile is replaced, as when a person starts Auto bid.
 */
export function lineBlock(run: BidRun | null, profileId: string): string | null {
  if (!run) return null;
  if (run.profileId !== profileId) {
    const going = !isFinished(run) && (run.status === 'running' || run.status === 'paused');
    return going ? `The Auto bid line is busy with ${run.profileName}'s jobs: the agent waits until it is finished or stopped.` : null;
  }
  if (run.status === 'paused') return `The Auto bid line is paused${run.problem ? `: ${run.problem.text}` : ' (Bid tab: Resume)'}`;
  if (run.status === 'stopped') return 'The Auto bid line was stopped: press Resume in the Bid tab (or Stop the agent).';
  return null;
}

// ---------------------------------------------------------------- room in the line

export interface LineLoad {
  /** In line, making the resume, or being worked on. */
  waiting: number;
  /** Set aside for their verification email. */
  aside: number;
}

export function lineLoad(run: BidRun | null): LineLoad {
  if (!run) return { waiting: 0, aside: 0 };
  return {
    waiting: run.jobs.filter((j) => j.state === 'queued' || isActive(j.state)).length,
    aside: run.jobs.filter((j) => j.state === 'waiting').length
  };
}

/**
 * How many jobs the agent may add now: up to 10 waiting in the line, and never past the day's limit (counting the
 * jobs still on their way: in line and set aside).
 */
export function roomFor(load: LineLoad, appliedToday: number, maxWaiting: number = AGENT.maxWaiting, dailyCap: number = AGENT.dailyCap): number {
  return Math.max(0, Math.min(maxWaiting - load.waiting, dailyCap - appliedToday - load.waiting - load.aside));
}

// ---------------------------------------------------------------- which jobs

export interface Choice {
  /** Allowed jobs, newest posted first, one per company. */
  picked: AgentCandidate[];
  /** Why the others were left (counts). */
  notSite: number;
  known: number;
  /** An agent gave up on them before (Failed twice / waited for a person too long). */
  gaveUp: number;
  /** One application per company: its company is applied to, has a job in the line, or a newer job of it was taken. */
  company: number;
}

/** When a job was posted (its saved time when Jobright did not say). */
export function postedTime(j: Pick<AgentCandidate, 'postedAt' | 'createdAt'>): number {
  const t = new Date(j.postedAt ?? j.createdAt).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * The jobs to offer the server's claim: on an allowed site (Allow entry, no Block entry), not in the line, never
 * added by the agent, not started (no resume, not applied), never given up on. Any age. Newest posted first.
 * One application per company: not a company the profile applied to, not a company with a job in the line (any
 * state but Skipped: `lineCompanies`), and only the newest job of a company.
 */
export function chooseJobs(
  list: AgentCandidate[],
  o: {
    sites: ReadonlyArray<Pick<AutobidSite, 'pattern' | 'kind' | 'enabled'>>;
    inLine: ReadonlySet<string>;
    added: ReadonlySet<string>;
    lineCompanies?: ReadonlySet<string>;
  }
): Choice {
  const out: Choice = { picked: [], notSite: 0, known: 0, gaveUp: 0, company: 0 };
  for (const j of list) {
    if (o.inLine.has(j.id) || o.added.has(j.id) || j.taskStatus || j.applicationStatus) {
      out.known++;
      continue;
    }
    if (j.autoBidFailed) {
      out.gaveUp++;
      continue;
    }
    if (!siteVerdict(j.applyUrl, o.sites).allowed) {
      out.notSite++;
      continue;
    }
    if (j.companyApplied) {
      out.company++;
      continue;
    }
    out.picked.push(j);
  }
  out.picked.sort((a, b) => postedTime(b) - postedTime(a));
  const taken = new Set(o.lineCompanies ?? []);
  out.picked = out.picked.filter((j) => {
    const key = companyKey(j.company);
    if (!key) return true;
    if (taken.has(key)) {
      out.company++;
      return false;
    }
    taken.add(key);
    return true;
  });
  return out;
}

/** The companies with a job in the line (any state but Skipped): the agent adds no second job of them. */
export function lineCompanies(run: Pick<BidRun, 'jobs'> | null): Set<string> {
  const out = new Set<string>();
  for (const j of run?.jobs ?? []) {
    const key = j.state === 'skipped' && !j.applied ? null : companyKey(j.company);
    if (key) out.add(key);
  }
  return out;
}

/** Remember the added job ids (newest last, at most `max`). */
export function rememberAdded(added: string[], ids: string[], max: number = AGENT.rememberAdded): string[] {
  const all = [...added.filter((x) => !ids.includes(x)), ...ids];
  return all.slice(-max);
}

// ---------------------------------------------------------------- housekeeping

const leftOpen = (j: BidJob) => j.tabId !== undefined && (j.state === 'needs' || j.state === 'failed');

/**
 * Needs-you / Failed tabs to close: finished more than 30 min ago, and the oldest ones when more than 10 are open.
 * `inUse`: tabs a person is using (the job keeps its tab). Ready tabs (Submit is yours) are never closed.
 */
export function tabsToClose(run: BidRun, now: number, inUse: ReadonlySet<number> = new Set(), o: { afterMin?: number; max?: number } = {}): BidJob[] {
  const afterMs = (o.afterMin ?? AGENT.needsTabMin) * 60_000;
  const max = o.max ?? AGENT.maxNeedsTabs;
  const open = run.jobs.filter(leftOpen).sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
  const close = new Set(open.filter((j) => now - (j.finishedAt ?? now) >= afterMs && !inUse.has(j.tabId!)));
  // still more than `max` open: the oldest go too (never one in use)
  let stay = open.length - close.size;
  for (const j of open) {
    if (stay <= max) break;
    if (close.has(j) || inUse.has(j.tabId!)) continue;
    close.add(j);
    stay--;
  }
  return open.filter((j) => close.has(j));
}

/** Failed agent jobs whose one automatic "Again" is due (30 min after they failed). */
export function retriesDue(run: BidRun, now: number, afterMin: number = AGENT.retryFailedMin): BidJob[] {
  return run.jobs.filter((j) => j.byAgent && j.state === 'failed' && !j.autoRetried && !j.applied && now - (j.finishedAt ?? now) >= afterMin * 60_000);
}

export interface GiveUp {
  job: BidJob;
  /** Shown in the Jobs tab. */
  reason: string;
}

/**
 * Agent jobs it gives up on: they leave the Auto bid tab and go back to the Jobs tab with the reason (and no agent
 * picks them again). Failed again after the one automatic "Again", or left for a person (Needs you) for 24 hours.
 * A job whose tab a person is using stays. Applied jobs never.
 */
export function giveUpsDue(run: BidRun, now: number, inUse: ReadonlySet<number> = new Set(), needsHours: number = AGENT.giveUpNeedsHours): GiveUp[] {
  const out: GiveUp[] = [];
  for (const j of run.jobs) {
    if (!j.byAgent || j.applied || (j.tabId !== undefined && inUse.has(j.tabId))) continue;
    const why = (j.reason ?? '').trim().replace(/[.\s]+$/, '');
    if (j.state === 'failed' && j.autoRetried) out.push({ job: j, reason: `Auto bid failed twice${why ? `: ${why}` : ''}.` });
    else if (j.state === 'needs' && now - (j.finishedAt ?? now) >= needsHours * 3_600_000) {
      out.push({ job: j, reason: `Auto bid waited ${needsHours} h for you${why ? `: ${why}` : ''}.` });
    }
  }
  return out;
}

/**
 * The last `n` agent jobs that finished after `since` all Failed: something is wrong with this computer (proxy,
 * site down…). Their reasons, or null.
 */
export function failedInARow(run: BidRun, since: number, n: number = AGENT.failStreak): string[] | null {
  const done = run.jobs
    .filter((j) => j.byAgent && isDone(j.state) && (j.finishedAt ?? 0) > since)
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    .slice(0, n);
  if (done.length < n || done.some((j) => j.state !== 'failed')) return null;
  return done.map((j) => j.reason ?? 'Failed');
}

// ---------------------------------------------------------------- the card

/** "in 4 min" / "now" */
export function untilText(at: number, now: number): string {
  const min = Math.ceil((at - now) / 60_000);
  return min <= 0 ? 'now' : min === 1 ? 'in 1 min' : `in ${min} min`;
}
