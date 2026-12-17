/**
 * Auto bid — the line of jobs and the pure decisions: which job is next, the steps of a job, the
 * no-progress timer, which errors pause the whole run, the status line and the log file.
 * The side effects (tabs, pages, email, API) live in bid-runner.ts.
 *
 * ONE job at a time, start to finish: Making resume → Apply form → Account → Email check → Auto fill →
 * Final check → Submit (when "Submit by itself" is on) → Applied ✓. A job waiting for its verification email is set aside (its tab stays
 * open) and comes back BETWEEN jobs when the email arrives.
 */

import { companyKey, siteOf } from 'resume-helper-shared';

/**
 * queued  = in line (or set back in line: `front`)
 * resume  = its turn: its resume is being made
 * working = its turn: apply form / account / email / fill
 * waiting = set aside until its verification email arrives
 * ready = filled, Submit is yours; applied = submitted by Auto bid and confirmed by the site
 * ready / applied / needs / failed / skipped = finished
 */
export type BidState = 'queued' | 'resume' | 'working' | 'waiting' | 'ready' | 'applied' | 'needs' | 'skipped' | 'failed';
export type StageKey = 'resume' | 'apply' | 'account' | 'email' | 'fill' | 'check' | 'submit';
/** now = this step is running; waiting = set aside for its email; skipped = not needed on this site. */
export type StageMark = 'now' | 'done' | 'skipped' | 'failed' | 'waiting';

export const STAGES: ReadonlyArray<{ key: StageKey; label: string; short: string }> = [
  { key: 'resume', label: 'Making resume', short: 'Resume' },
  { key: 'apply', label: 'Apply form', short: 'Apply' },
  { key: 'account', label: 'Account', short: 'Account' },
  { key: 'email', label: 'Email check', short: 'Email' },
  { key: 'fill', label: 'Auto fill', short: 'Fill' },
  { key: 'check', label: 'Final check', short: 'Check' },
  { key: 'submit', label: 'Submit', short: 'Submit' }
];

export const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.key, s.label])) as Record<StageKey, string>;

export interface BidWait {
  kind: 'link' | 'code';
  /** When the site sent (or was asked to send) the email. */
  since: number;
  /** Give up after this (since + 5 min). */
  deadline: number;
  resendAt: number;
  resent: boolean;
  /** Characters of the code the site asks for (its code boxes). */
  codeLength?: number;
  /** What the email gave (set by the mail check; used when the job's turn comes). */
  found?: { link?: string; code?: string };
}

/** One field of the form as the job ended (job details). */
export interface BidField {
  label: string;
  value: string;
  /** profile / memory / ai / human / resume / cover */
  source: string;
  status: 'filled' | 'check' | 'failed' | 'empty' | 'skipped';
  required: boolean;
  note?: string;
}

export interface BidLogEntry {
  at: number;
  text: string;
  stage?: StageKey;
  level?: 'info' | 'warn' | 'error';
}

export interface BidJob {
  jobId: string;
  title: string;
  company: string;
  /** Where to start: the apply link (from the resume task) or the job page. */
  url: string;
  state: BidState;
  /** Short progress / reason shown on the row. */
  note: string;
  /** The step it is on (or ended on). */
  stage?: StageKey;
  stages?: Partial<Record<StageKey, StageMark>>;
  /** Its resume task and files. */
  taskId?: string;
  pdfFileId?: string | null;
  docxFileId?: string | null;
  resumeVersionId?: string | null;
  tabId?: number;
  host?: string;
  wait?: BidWait;
  /** Marked Applied on the server (by you, or by the site's "thank you" page). */
  applied?: boolean;
  signedUp?: boolean;
  /** An email may come because of a sign-up done at this time. */
  mailSince?: number;
  signinTries?: number;
  /**
   * The site refused the sign-in ("wrong email or password"): an account is being created instead (we may have
   * none there: an earlier sign-up that did not go through, Kaleris 2026-12-07). Tried once per turn.
   */
  signupAfterBadLogin?: boolean;
  /** That sign-up came from "You need to reset your password due to an administrator request". */
  passwordReset?: boolean;
  /** "Verify your account first": the mailbox was searched for the verification email that came earlier (once per turn). */
  lookedBack?: boolean;
  /** A short fingerprint (`linkKey`) of the last verification link opened (never the link itself). */
  lastLink?: string;
  /** The site refused that link (Workday "Invalid Token"): it is not opened again, a newer email is asked for. */
  linkRefused?: boolean;
  /** Page kinds whose own CAPTCHA box was waited for in this turn (sign-in, sign-up: once each). */
  boxWaited?: string[];
  /** The fill stopped on a step with Cloudflare's box and it was waited for (once per turn). */
  cfFillWaited?: boolean;
  /** The error text the page already showed before Submit was pressed (not taken as the site's answer at once). */
  preSubmitErrors?: string;
  /** Next in line (Again, or the run paused in the middle of it). */
  front?: boolean;
  /** When its turn first began / when it finished. */
  startedAt?: number;
  finishedAt?: number;
  /** Last sign of progress (no-progress timer). */
  lastProgressAt?: number;
  /** Time spent working on this job (not counting the email wait). */
  activeMs?: number;
  /** Why it stopped (Needs you / Failed / Skipped). */
  reason?: string;
  /** Failure snapshots saved on the server (keys under storage/). */
  snapshots?: Array<{ key: string; what: 'page' | 'screen' | 'submit' }>;
  /** The whole form as it was right before Submit (or when it became Ready for you): a screenshot page on the server. */
  submitShot?: { key: string; at: number };
  /** The form as it ended. */
  fields?: BidField[];
  /** Newest fill-engine log line already copied into `log`. */
  engineLogAt?: number;
  /** The last page its tab showed (to open it again after Chrome was closed). */
  lastUrl?: string;
  /** Its tab is gone because Chrome (or its window) was closed: "Reopen tabs" brings it back. */
  lostTab?: boolean;
  /** Added again by you: done even when it is applied already (its resume is reused). */
  force?: boolean;
  /**
   * One application per company does not stop it: a person pressed "Again" on it (or added it with `force`).
   * Added again from the Todo / Jobs tab (`force` by `rerun`) still keeps to the rule.
   */
  companyOk?: boolean;
  /** When Auto bid pressed the application's Submit (it is never pressed twice; the site's answer is checked). */
  submittedAt?: number;
  /** "Submit" pressed on a ready job: its turn only presses Submit on the page its tab shows. */
  submitOnly?: boolean;
  /** Times its page was reloaded because parts of it did not load (a dropped connection), at most 2. */
  pageReloads?: number;
  /** When the emailed code was last typed (the site gets a moment to take it) and how many codes were tried. */
  codeAt?: number;
  codeTries?: number;
  /** Times the form was filled again after Submit because the site flagged fields (once at most). */
  submitFixes?: number;
  /** The form was found emptied right before Submit (the tab reloaded while it waited) and filled again (once). */
  formRefilled?: boolean;
  /** After Submit the site asked for an account to complete the application (Workday guest apply): made once. */
  accountAfterSubmit?: boolean;
  /** The form had a CAPTCHA when Submit was pressed: pressed once only, any error or CAPTCHA after it = Needs you. */
  captchaTry?: boolean;
  /** A full-page "are you human" check was waited for once (a captcha helper may pass it). */
  captchaWaited?: boolean;
  /** Added by the Auto agent (docs/PLAN-v6-agent.md): a "needs review" resume stops it; housekeeping applies. */
  byAgent?: boolean;
  /** The agent already gave this Failed job its one automatic "Again". */
  autoRetried?: boolean;
  /**
   * An agent job stopped because its resume is marked "needs review": "Again" (by a person) goes on with that
   * resume (its task is kept, no new resume is made).
   */
  reviewStop?: boolean;
  updatedAt: number;
  log: BidLogEntry[];
}

/** Something that stops EVERY job (DeepSeek logged out, Outlook logged out…): the run pauses. */
export interface RunProblem {
  code: string;
  text: string;
  at: number;
  /** Network-type problems: try again by itself at this time. */
  retryAt?: number;
}

export interface BidRun {
  id: string;
  profileId: string;
  profileName: string;
  email: string;
  createdAt: number;
  status: 'running' | 'paused' | 'stopped' | 'done';
  message: string;
  problem?: RunProblem | null;
  /** The job whose turn it is. */
  current?: string | null;
  windowId?: number;
  groups: Partial<Record<GroupKind, number>>;
  jobs: BidJob[];
}

export interface BidStartJob {
  jobId: string;
  title: string;
  company: string;
  url: string;
  /** From the Todo tab: the resume already made (the job skips "Making resume"). */
  taskId?: string;
  pdfFileId?: string | null;
  docxFileId?: string | null;
  resumeVersionId?: string | null;
  /** Do it even when it is marked applied (added again by you). */
  force?: boolean;
  /** Added by the Auto agent. */
  byAgent?: boolean;
}

export type GroupKind = 'working' | 'waiting' | 'ready' | 'applied' | 'needs';

export const GROUPS: Record<GroupKind, { title: string; color: 'blue' | 'yellow' | 'green' | 'orange' | 'cyan' }> = {
  working: { title: 'Auto bid · working', color: 'blue' },
  waiting: { title: '⏳ Waiting for email', color: 'yellow' },
  ready: { title: '✓ Ready to submit', color: 'cyan' },
  applied: { title: '✓ Applied', color: 'green' },
  needs: { title: '✎ Needs you', color: 'orange' }
};

export function groupFor(state: BidState): GroupKind | null {
  if (state === 'working' || state === 'queued' || state === 'resume') return 'working';
  if (state === 'waiting') return 'waiting';
  if (state === 'ready') return 'ready';
  if (state === 'applied') return 'applied';
  if (state === 'needs' || state === 'failed') return 'needs';
  return null;
}

/** Its turn now (resume being made, or the tab being worked on). */
export function isActive(state: BidState): boolean {
  return state === 'resume' || state === 'working';
}

/** The runner is done with it and left it to you (its tab stays open for you): Ready, Needs you, Failed. */
export function leftForYou(job: Pick<BidJob, 'state'>): boolean {
  return job.state === 'ready' || job.state === 'needs' || job.state === 'failed';
}

export function isDone(state: BidState): boolean {
  return state === 'ready' || state === 'applied' || state === 'needs' || state === 'failed' || state === 'skipped';
}

// ---------------------------------------------------------------- one application per company

/**
 * States in which a job holds its company in the line: submitted, ready for your Submit, waiting for you, set aside
 * for its email, or its turn. (In line = not yet; Failed / Skipped = no application.)
 */
const HOLDS_COMPANY: ReadonlySet<BidState> = new Set<BidState>(['applied', 'ready', 'needs', 'waiting', 'resume', 'working']);

/**
 * One application per company: another job of this job's company in the line that is applied or may still become
 * an application (ready, needs you, waiting for its email, being worked on). Null = none, or the job has no real
 * company name ("Unknown company", "Confidential"...).
 */
export function sameCompanyInLine(run: Pick<BidRun, 'jobs'>, job: Pick<BidJob, 'jobId' | 'company'>): BidJob | null {
  const key = companyKey(job.company);
  if (!key) return null;
  return run.jobs.find((j) => j.jobId !== job.jobId && (j.applied || HOLDS_COMPANY.has(j.state)) && companyKey(j.company) === key) ?? null;
}

/**
 * Jobs being added whose company already has a job in the line, or an earlier one of the same add (the first one of
 * a company is bid; the others are skipped when it is applied or waiting for you). Finished jobs added again count
 * as the same job. Their titles and companies.
 */
export function companyRepeats(run: Pick<BidRun, 'jobs'> | null, jobs: ReadonlyArray<Pick<BidStartJob, 'jobId' | 'title' | 'company'>>): Array<{ title: string; company: string }> {
  const seen = new Map<string, string>();
  for (const j of run?.jobs ?? []) {
    const key = companyKey(j.company);
    if (key && j.state !== 'skipped' && j.state !== 'failed' && !seen.has(key)) seen.set(key, j.jobId);
  }
  const out: Array<{ title: string; company: string }> = [];
  for (const j of jobs) {
    const key = companyKey(j.company);
    if (!key) continue;
    const first = seen.get(key);
    if (first === undefined) seen.set(key, j.jobId);
    else if (first !== j.jobId) out.push({ title: j.title, company: j.company });
  }
  return out;
}

// ---------------------------------------------------------------- the line

export function newJob(j: BidStartJob, now: number): BidJob {
  const job: BidJob = { ...j, state: 'queued', note: 'In line.', stages: {}, updatedAt: now, log: [] };
  if (j.force) job.companyOk = true;
  // a resume made already (Todo tab): reused, no new one
  if (j.pdfFileId) {
    job.stages = { resume: 'done' };
    job.note = 'In line (resume already made).';
  }
  return job;
}

/**
 * Add jobs to the end of the line. A job already in it that is FINISHED (ready, applied, needs you, failed,
 * skipped) is done again: back in line, its resume reused, also when it is applied. A job still in line or being
 * worked on is left alone. Returns how many were added or put back.
 */
export function appendJobs(run: BidRun, jobs: BidStartJob[], now: number): number {
  let added = 0;
  for (const j of jobs) {
    const old = run.jobs.find((x) => x.jobId === j.jobId);
    if (old) {
      if (!isDone(old.state)) continue;
      rerun(old, j, now);
      run.jobs = [...run.jobs.filter((x) => x !== old), old]; // to the end of the line
      added++;
      continue;
    }
    run.jobs.push(newJob(j, now));
    added++;
  }
  return added;
}

/** A finished job back in line (added again): every step again except a resume it has; done even when applied. */
export function rerun(job: BidJob, j: Partial<BidStartJob> = {}, now = Date.now()): void {
  if (j.pdfFileId) {
    job.pdfFileId = j.pdfFileId;
    job.docxFileId = j.docxFileId ?? job.docxFileId;
    job.resumeVersionId = j.resumeVersionId ?? job.resumeVersionId;
    job.taskId = j.taskId ?? job.taskId;
  }
  if (j.url) job.url = j.url;
  job.state = 'queued';
  job.force = true;
  // one application per company still holds for a job added again (unless it is added with force)
  job.companyOk = j.force ? true : undefined;
  job.front = false;
  job.reason = undefined;
  job.finishedAt = undefined;
  job.startedAt = undefined;
  job.activeMs = 0;
  job.wait = undefined;
  job.signinTries = 0;
  job.signupAfterBadLogin = undefined;
  job.passwordReset = undefined;
  job.lookedBack = undefined;
  job.signedUp = undefined;
  job.submittedAt = undefined;
  job.submitOnly = undefined;
  job.pageReloads = 0;
  job.codeAt = undefined;
  job.codeTries = 0;
  job.submitFixes = 0;
  job.formRefilled = undefined;
  job.accountAfterSubmit = undefined;
  job.captchaTry = undefined;
  job.captchaWaited = undefined;
  job.linkRefused = undefined;
  job.boxWaited = undefined;
  job.cfFillWaited = undefined;
  job.stage = undefined;
  job.stages = job.pdfFileId ? { resume: 'done' } : {};
  job.note = 'In line again (added again by you).';
  job.updatedAt = now;
  job.log = [...job.log, { at: now, text: 'Added again: it is done once more (its resume is reused).' }].slice(-200);
}

/**
 * Keep the list short when the Auto agent adds jobs all day: finished jobs beyond the newest `keep` (by when they
 * finished) leave the list, unless their tab is open or lost (the server keeps applications and history).
 * Returns how many left.
 */
export function pruneFinished(run: BidRun, keep: number): number {
  const old = run.jobs
    .filter((j) => isDone(j.state) && j.tabId === undefined && !j.lostTab)
    .sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt))
    .slice(keep);
  if (!old.length) return 0;
  const drop = new Set(old);
  run.jobs = run.jobs.filter((j) => !drop.has(j));
  return old.length;
}

/** Tabs that count against the tab limit (still open and part of the run; submitted ones do not count). */
export function openTabCount(run: BidRun): number {
  return run.jobs.filter((j) => j.tabId !== undefined && (j.state === 'working' || j.state === 'waiting' || j.state === 'ready' || j.state === 'needs' || j.state === 'failed')).length;
}

/**
 * The next job, one at a time: nothing while a job has its turn. A job whose email arrived comes back
 * first, then a job put first in line (Again / paused in the middle), then the line in order.
 * Null when the run is not running or the tab limit is reached (only for a job that needs a NEW tab).
 */
export function pickNext(run: BidRun, maxTabs: number): BidJob | null {
  if (run.status !== 'running' || run.jobs.some((j) => isActive(j.state))) return null;
  const mail = run.jobs.find((j) => j.state === 'waiting' && j.wait?.found);
  if (mail) return mail;
  const queued = run.jobs.filter((j) => j.state === 'queued');
  const next = queued.find((j) => j.front) ?? queued[0];
  if (!next) return null;
  if (next.tabId === undefined && openTabCount(run) >= maxTabs) return null;
  return next;
}

/** Jobs set aside whose email did not come in time. */
export function expiredWaits(run: BidRun, now: number): BidJob[] {
  return run.jobs.filter((j) => j.state === 'waiting' && j.wait && !j.wait.found && now >= j.wait.deadline);
}

/** The run is over when no job can move any more by itself. */
export function isFinished(run: BidRun): boolean {
  return !run.jobs.some((j) => j.state === 'resume' || j.state === 'queued' || j.state === 'working' || j.state === 'waiting');
}

// ---------------------------------------------------------------- steps of a job

/** Step `key` starts now (the step before it is done). */
export function enterStage(job: BidJob, key: StageKey): void {
  const st = (job.stages ??= {});
  for (const s of STAGES) if (st[s.key] === 'now' && s.key !== key) st[s.key] = 'done';
  st[key] = 'now';
  job.stage = key;
}

/**
 * The job ended (or was set aside): the running step becomes done / failed / waiting / skipped.
 * A ready / applied job shows the steps it never needed (no account, no email) as skipped; a ready job's Submit
 * stays open (it is yours, or "Submit" on its row).
 */
export function closeStages(job: BidJob, how: 'ready' | 'applied' | 'stopped' | 'waiting' | 'skipped'): void {
  const st = (job.stages ??= {});
  const cur = job.stage;
  const ok = how === 'ready' || how === 'applied';
  if (cur && (st[cur] === 'now' || st[cur] === 'waiting')) st[cur] = ok ? 'done' : how === 'waiting' ? 'waiting' : how === 'skipped' ? 'skipped' : 'failed';
  if (how === 'applied') st.submit = 'done';
  if (ok) for (const s of STAGES) if (!st[s.key] && s.key !== 'submit') st[s.key] = 'skipped';
}

/**
 * No progress for `limitMs`? Progress = any note, the fill engine logging, the engine in a long step
 * (reading the page, DeepSeek answering, filling, uploading: each with its own limit `busyUntil`), or the
 * job being in its in-place email wait.
 */
export function stalled(job: BidJob, now: number, limitMs: number, activity?: { at: number; busyUntil?: number } | null, mailWait = false): boolean {
  if (mailWait || job.state === 'waiting') return false;
  if (activity?.busyUntil && now < activity.busyUntil) return false;
  const last = Math.max(job.lastProgressAt ?? 0, activity?.at ?? 0);
  return last > 0 && now - last > limitMs;
}

// ---------------------------------------------------------------- errors that stop every job

const USER_FIX: Record<string, string> = {
  LOGGED_OUT: 'DeepSeek is logged out: log in in the DeepSeek window, then press Resume.',
  CAPTCHA: 'DeepSeek shows a human check: solve it in the DeepSeek window, then press Resume.',
  USAGE_LIMIT: 'DeepSeek says the usage limit is reached: press Resume when it works again.',
  UNAUTHORIZED: 'The extension is logged out of the server: log in again (Settings), then press Resume.',
  ACCOUNT_SUSPENDED: 'Your account on the server is suspended.'
};
const AUTO_RETRY_MS: Record<string, number> = {
  NETWORK: 2 * 60_000,
  CONNECTION_FAILED: 2 * 60_000,
  SERVER_BUSY: 2 * 60_000,
  SERVER_OFFLINE: 60_000
};

/**
 * Errors that would stop the next jobs the same way pause the whole run (null = only this job).
 * MAIL_LOGIN keeps its own message (it names the mailbox).
 */
export function runProblem(code: string | null | undefined, message: string, now = Date.now()): RunProblem | null {
  if (!code) return null;
  if (code === 'MAIL_LOGIN') return { code, text: `${message.replace(/\.$/, '')}, then press Resume.`, at: now };
  if (USER_FIX[code]) return { code, text: USER_FIX[code]!, at: now };
  if (AUTO_RETRY_MS[code]) {
    const min = Math.round(AUTO_RETRY_MS[code]! / 60_000);
    return { code, text: `${message.replace(/\.$/, '')}. Trying again by itself in ${min} min (or press Resume).`, at: now, retryAt: now + AUTO_RETRY_MS[code]! };
  }
  return null;
}

/** The resume runner cannot work (switched off, DeepSeek logged out / human check): a run problem. */
export function runnerProblem(rs: { enabled: boolean; phase: string; deepseek: string } | null | undefined, now = Date.now()): RunProblem | null {
  if (!rs) return null;
  if (rs.phase === 'logged_out' || rs.deepseek === 'need_login') return runProblem('LOGGED_OUT', '', now);
  if (rs.phase === 'waiting_human' && rs.deepseek === 'captcha') return runProblem('CAPTCHA', '', now);
  return null;
}

// ---------------------------------------------------------------- resume step

/** A resume task as GET /tasks/:id returns it. */
export interface TaskInfo {
  id: string;
  status: string;
  step?: string;
  pdfFileId: string | null;
  docxFileId?: string | null;
  resumeVersionId?: string | null;
  lastError: string | null;
  lastErrorCode?: string | null;
  applicationStatus: string | null;
  applyUrl: string | null;
  jobUrl: string;
}

export type ResumeNext =
  | { kind: 'wait' }
  /** `review`: the resume is marked "needs review" (the Auto agent does not apply with it). */
  | { kind: 'ready'; url: string; review: boolean }
  | { kind: 'applied' }
  | { kind: 'failed'; text: string; code: string | null };

/** What the job does next, given its resume task. */
/** `force`: the job was added again by you, so being applied does not stop it. */
export function resumeNext(t: TaskInfo, force = false): ResumeNext {
  if (isAppliedStatus(t.applicationStatus) && !force) return { kind: 'applied' };
  if ((t.status === 'ready' || t.status === 'needs_review') && t.pdfFileId) return { kind: 'ready', url: t.applyUrl || t.jobUrl, review: t.status === 'needs_review' };
  if (t.status === 'failed' || t.status === 'cancelled' || ((t.status === 'ready' || t.status === 'needs_review') && !t.pdfFileId)) {
    const what = t.status === 'cancelled' ? 'cancelled' : t.status === 'failed' ? 'failed' : 'has no PDF';
    return { kind: 'failed', text: `${what}${t.lastError ? `: ${t.lastError}` : ''}`, code: t.lastErrorCode ?? null };
  }
  return { kind: 'wait' };
}

/**
 * A short fingerprint of a verification link: enough to tell "the same link again" (the site refused it), while the
 * one-time address itself is not kept in the job.
 */
export function linkKey(link: string): string {
  let h = 5381;
  let g = 52711;
  for (let i = 0; i < link.length; i++) {
    const c = link.charCodeAt(i);
    h = (Math.imul(h, 33) ^ c) | 0;
    g = (Math.imul(g, 31) + c) | 0;
  }
  return `${(h >>> 0).toString(36)}${(g >>> 0).toString(36)}`;
}

/** The Chrome notification that calls you to Cloudflare's box (one per job: a new one replaces it). */
export const CF_NOTE = 'bid-cf-';
export const cfNoteId = (jobId: string) => `${CF_NOTE}${jobId}`;

/** A page's site for a notification title: "Rippling", "Greenhouse"… or its host ("acme.com"). */
export function siteLabel(url: string | null | undefined): string {
  const s = siteOf(url).replace(/^www\d*\./, '');
  if (!s) return 'Auto bid';
  return s.includes('.') ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** Sites Auto bid does not apply on. */
export function unsupported(url: string): string | null {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'No valid apply link.';
  }
  if (/(^|\.)linkedin\.com$/.test(host)) return 'LinkedIn is not supported (it bans automated accounts).';
  if (/(^|\.)indeed\.com$/.test(host)) return 'Indeed apply is not supported.';
  return null;
}

/** Things worth knowing before the run (shown as one warning line). */
export function preflightWarnings(profile: { hasSitePassword?: boolean; fields?: Record<string, string> | null }): string[] {
  const w: string[] = [];
  if (!profile.hasSitePassword) w.push('No job-site password on the profile: sites that need an account are left for you.');
  const f = profile.fields ?? null;
  if (f) {
    const missing = (['phone', 'city', 'state'] as const).filter((k) => !String(f[k] ?? '').trim());
    if (missing.length) w.push(`The profile has no ${missing.join(', ')}: forms will ask you for it.`);
  }
  return w;
}

// ---------------------------------------------------------------- server rows

/** A resume task row from /tasks (newest first). */
export interface TaskRow {
  jobId: string;
  status: string;
  pdfFileId: string | null;
  lastError: string | null;
  applicationStatus: string | null;
  resumeVersionId?: string | null;
  applyUrl: string | null;
  jobUrl: string;
}

/** Newest task per job (rows come newest first). */
export function newestByJob(rows: TaskRow[]): Map<string, TaskRow> {
  const m = new Map<string, TaskRow>();
  for (const r of rows) if (!m.has(r.jobId)) m.set(r.jobId, r);
  return m;
}

/** An application status that means "sent" ("saved" is only a bookmark). */
export function isAppliedStatus(status: string | null | undefined): boolean {
  return !!status && status !== 'saved';
}

export function counts(run: BidRun): Record<BidState, number> {
  const c = { resume: 0, queued: 0, working: 0, waiting: 0, ready: 0, applied: 0, needs: 0, skipped: 0, failed: 0 } as Record<BidState, number>;
  for (const j of run.jobs) c[j.state]++;
  return c;
}

// ---------------------------------------------------------------- what the panel shows

/** 75_000 -> "1:15" */
export function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** How long the job has taken (until now while it runs). */
export function elapsed(job: BidJob, now: number): number | null {
  if (!job.startedAt) return null;
  return (job.finishedAt ?? now) - job.startedAt;
}

export interface StatusLine {
  tone: 'run' | 'idle' | 'paused' | 'problem' | 'done';
  text: string;
  /** The job the line is about (click = show its tab). */
  jobId?: string;
}

/** The one line at the top of the side panel: what Auto bid is doing right now. */
export function statusLine(run: BidRun | null, now: number): StatusLine | null {
  if (!run) return null;
  const total = run.jobs.length;
  const finished = run.jobs.filter((j) => isDone(j.state)).length;
  const c = counts(run);
  if (run.status === 'paused' && run.problem) return { tone: 'problem', text: `Auto bid paused: ${run.problem.text}` };
  if (run.status === 'done') {
    return { tone: 'done', text: `Auto bid done: ${c.applied ? `${c.applied} submitted, ` : ''}${c.ready} ready to submit, ${c.needs + c.failed} need you, ${c.skipped} skipped.` };
  }
  const cur = run.jobs.find((j) => j.jobId === run.current && isActive(j.state)) ?? run.jobs.find((j) => isActive(j.state));
  const where = `${Math.min(finished + 1, total)}/${total}`;
  if (run.status === 'running' && cur) {
    const step = cur.stage ? STAGE_LABEL[cur.stage] : 'Starting';
    const t = elapsed(cur, now);
    return { tone: 'run', jobId: cur.jobId, text: `Auto bid ${where} · ${cur.title} at ${cur.company} · ${step}${t !== null ? ` · ${clock(t)}` : ''}` };
  }
  if (run.status === 'running') {
    return { tone: 'idle', text: c.waiting ? `Auto bid: waiting for ${c.waiting} verification email(s)…` : run.message || 'Auto bid: next job…' };
  }
  if (run.status === 'paused') return { tone: 'paused', text: `Auto bid paused · ${finished}/${total} done` };
  return { tone: 'paused', text: `Auto bid stopped · ${finished}/${total} done` };
}

const STATE_WORD: Record<BidState, string> = {
  queued: 'In line',
  resume: 'Making the resume',
  working: 'Working',
  waiting: 'Waiting for email',
  ready: 'Ready to submit',
  applied: 'Submitted ✓',
  needs: 'Needs you',
  skipped: 'Skipped',
  failed: 'Failed'
};

export function stateWord(state: BidState): string {
  return STATE_WORD[state];
}

/** The job's log as a text file (job details → Log). */
export function jobLogText(job: BidJob, run: Pick<BidRun, 'profileName' | 'email'>): string {
  const t = (at: number) => new Date(at).toLocaleString();
  const lines: string[] = [];
  lines.push(`Auto bid log — ${job.title} at ${job.company}`);
  lines.push(`Profile: ${run.profileName} (${run.email})`);
  lines.push(`Result: ${STATE_WORD[job.state]}${job.reason ? ` — ${job.reason}` : ''}`);
  if (job.startedAt) lines.push(`Started: ${t(job.startedAt)}${job.finishedAt ? ` · finished ${t(job.finishedAt)} (${clock(job.finishedAt - job.startedAt)})` : ''}`);
  lines.push(`Start link: ${job.url}`);
  lines.push('');
  lines.push('Steps:');
  for (const s of STAGES) lines.push(`  ${s.label}: ${job.stages?.[s.key] ?? '-'}`);
  if (job.snapshots?.length) {
    lines.push('');
    lines.push('Saved on the server (resume-helper-server/storage/):');
    for (const s of job.snapshots) lines.push(`  ${s.what === 'submit' ? 'before Submit' : s.what === 'screen' ? 'screenshot' : 'page'}: ${s.key}`);
  }
  if (job.fields?.length) {
    lines.push('');
    lines.push('Fields:');
    for (const f of job.fields) {
      lines.push(`  [${f.status}]${f.required ? ' *' : ''} ${f.label} = ${f.value || '(empty)'}${f.source ? ` (${f.source})` : ''}${f.note ? ` — ${f.note}` : ''}`);
    }
  }
  lines.push('');
  lines.push('Timeline:');
  for (const l of job.log) lines.push(`  ${t(l.at)}${l.stage ? ` [${STAGE_LABEL[l.stage]}]` : ''}${l.level && l.level !== 'info' ? ` ${l.level.toUpperCase()}` : ''} ${l.text}`);
  return lines.join('\n') + '\n';
}

/** Which page check result is most useful when frames disagree (an iframe form beats its job-page parent). */
export const KIND_RANK: Record<string, number> = {
  form: 9,
  verify_code: 8,
  signup: 7,
  signin: 6,
  choose_method: 5,
  email_sent: 4,
  captcha: 3,
  submitted: 2,
  /** A list of the company's jobs showing this one beats a frame's "Apply" (an embedded job board in a careers page)… */
  job_list: 1.5,
  job: 1,
  unknown: 0
};

/** …a list without it does not: a frame's Apply / form is the way then. */
export function kindRank(info: { kind: string; listMiss?: boolean }): number {
  if (info.kind === 'job_list' && info.listMiss) return 0.5;
  return KIND_RANK[info.kind] ?? 0;
}
