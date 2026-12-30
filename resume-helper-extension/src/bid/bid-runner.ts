/**
 * AUTO BID — one job at a time, start to finish (docs/PLAN-v5-autobid.md):
 *
 *   Making resume  the same queue + DeepSeek runner as hybrid (a resume already made is reused)
 *   Apply form     Apply button, new tab, popup, "Apply Manually"
 *   Account        sign up / sign in with the profile email + job-site password (only when the site asks)
 *   Email check    wait up to 1 min here; then "Resend", set the job aside (tab stays open) and go on;
 *                  it comes back BETWEEN jobs when the email arrives (5 min in total)
 *   Auto fill      the same engine as the Apply tab, every page
 *   Final check    no required field left, the Submit button is on the page
 *   Submit         ("Submit by itself" on) Submit pressed ONCE; a code the site emails is read in Outlook and typed;
 *                  the site's answer is checked: "thank you" page = Applied ✓ (marked on the server); errors,
 *                  CAPTCHA or no answer = Needs you with the reason. Off: → Ready for you (you press Submit).
 *
 * A step without progress for 60 s stops that job and the next job
 * starts. Problems that would stop every job (DeepSeek / Outlook logged out, network…) pause the run.
 *
 * Dropped connections (the bidder's proxy / VPN: ERR_TUNNEL_CONNECTION_FAILED): Chrome's error page is reloaded
 * (5 tries); a page that loaded without parts of itself, or whose upload the site could not take, is reloaded
 * before / after filling (2 per job); the internet itself down pauses the run (it tries again by itself).
 */
import { AppError, toErrorInfo, type QueueResult } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import type { RunnerStatus } from '../common/messages';
import { describeFails, internetWorks, netWatch, showsErrorPage } from '../common/net-watch';
import { getSettings } from '../common/settings';
import type { PageAction, PageInfo, SubmitState } from '../autofill/page-kind';
import type { AutofillService } from '../autofill/service';
import { MailWatcher, type MailWait } from './mail-watcher';
import { isDrawn, keepShown } from '../runner/window';
import {
  GROUPS,
  kindRank,
  STAGE_LABEL,
  appendJobs,
  closeStages,
  companyRepeats,
  counts,
  enterStage,
  expiredWaits,
  groupFor,
  isActive,
  isAppliedStatus,
  isFinished,
  leftForYou,
  linkKey,
  newestByJob,
  pickNext,
  preflightWarnings,
  pruneFinished,
  resumeNext,
  runProblem,
  runnerProblem,
  sameCompanyInLine,
  siteLabel,
  stalled,
  stateWord,
  unsupported,
  upgradeSavedJob,
  type BidJob,
  type BidLogEntry,
  type BidRun,
  type BidStartJob,
  type BidState,
  type RunProblem,
  type StageKey,
  type TaskInfo,
  type TaskRow
} from './plan';

export type { BidStartJob } from './plan';

/** What an action clicks, in words (for the log when the page cannot tell any more: it navigated away). */
export function actName(a: PageAction): string {
  const names: Record<PageAction['act'], string> = {
    apply: 'Apply',
    'open-job': 'the job in the list',
    manual: 'Autofill with Resume / Apply Manually',
    'email-way': 'Sign in with email',
    cookies: 'Accept cookies',
    'to-signup': 'Create account',
    'to-signin': 'Sign in',
    signin: 'Sign in',
    signup: 'Create account',
    code: 'Verify',
    'send-code': 'Send code',
    resend: 'Resend'
  };
  return names[a.act];
}

const RUN_KEY = 'bidRun';
const ALARM = 'bid-tick';
/** Most page changes (clicks) for one job before it is handed to you. */
const MAX_ACTIONS = 30;
/** Most time working on one job (not counting its email wait or its resume). */
const MAX_ACTIVE_MS = 12 * 60_000;
/** Most time the runner may spend making one resume. */
const RESUME_MAX_MS = 15 * 60_000;
const LOG_MAX = 400;
/** How long the site may take to answer after Submit (and after the emailed code was typed). */
const SUBMIT_WAIT_MS = 90_000;
/** After Submit, a page that is still loading (blank, a spinner) is waited for this long in all. */
const SUBMIT_LOADING_MS = 4 * 60_000;
/** After the account a site asks for after Submit is made: the same page may show this long before it moves on. */
const ACCOUNT_SETTLE_MS = 20_000;
/** Which after-Submit answer counts most when frames disagree. */
const SUBMIT_RANK: Record<SubmitState['kind'], number> = { confirmed: 7, code: 6, account: 6, captcha: 5, errors: 4, email: 3, form: 2, other: 0 };
/**
 * A job page whose connection fails (Chrome's "This site can't be reached", ERR_TUNNEL_CONNECTION_FAILED when the
 * proxy / VPN drops it): loaded this many times, with these waits between the tries.
 */
const PAGE_TRIES = 5;
const PAGE_RETRY_WAIT_MS = [3000, 6000, 10_000, 15_000];
/** Reloads per job when parts of its page did not load (its upload, search or scripts then fail). */
const MAX_PAGE_RELOADS = 2;
/**
 * A page that stays blank / shows only a spinner (single-page apps such as Ashby load the form after the page,
 * through the proxy that can take long or hang): waited for this long, then reloaded (up to LOADING_RELOADS times).
 */
const LOADING_WAIT_MS = 40_000;
const LOADING_RELOADS = 2;

/**
 * Workday past its first step. Its address stays the same on every step, so a reload starts the application over
 * at step 1 (and the job filled step 1, 2, 3 … again and again): such a page is never reloaded.
 */
export function laterStep(info: Pick<PageInfo, 'step'>): boolean {
  return info.step !== undefined && info.step > 0;
}
/** After the emailed code is typed: the site may take this long before "it still asks" counts as refused. */
const CODE_SETTLE_MS = 20_000;
/** The site SAYS the code is wrong: counted after this long (not 20 s), the message of a code before has gone by then. */
const CODE_REFUSED_MS = 8000;
/** Emailed codes tried per job (a refused one: "Resend" and the new one). */
const MAX_CODE_TRIES = 3;
/** After a refused code: how long Outlook is looked at for a newer code that is already there (before "Resend"). */
const NEWER_CODE_LOOK_MS = 6000;
/** Jobs set aside for their email: Outlook is looked at this often for them (also while another job works). */
const MAIL_ROUND_MS = 5000;
/** A job waiting in place for its email looks again after this (sooner when Outlook says a new email came). */
const MAIL_POLL_MS = 2000;
/** After Submit: a form that stays exactly as it was (no message, nothing loading) this long is pressed once more. */
const NO_REACTION_MS = 8000;
/** …and after that second press, given up on after this long (instead of the full SUBMIT_WAIT_MS). */
const AFTER_REPRESS_MS = 20_000;
/** A CAPTCHA on the form / page: the default time given to a captcha helper (or you) to solve it (bid.captchaMin). */
const CAPTCHA_WAIT_MS = 3 * 60_000;
/**
 * Cloudflare's box often passes by itself (its "Verifying…"): still there after this long, it is written in the
 * job's line and the job gets CAPTCHA_WAIT_MS from then for the click.
 */
const CF_GRACE_MS = 8000;
/**
 * How often one turn of a job waits for Cloudflare's box while the form is filled. The box comes back: on the
 * next step, after a reload, and after the account is created (UKG / Chimes, 2026-12-30). One wait per turn made
 * the job stop with "click it, then press Again" while the person was still clicking it.
 */
const CF_FILL_WAITS = 3;
/** One look at the page after Submit; a page that does not answer this long (a dialog box, a frozen page) is a miss. */
const STATE_LOOK_MS = 10_000;
/** Before Submit, the Outlook reading started during the fill is waited for at most this long. */
const PRIME_WAIT_MS = 8000;
const TIMED_OUT = Symbol('timed out');
/** `p`, or TIMED_OUT after `ms` (the work itself goes on in the background). */
function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  p.catch(() => undefined);
  return Promise.race([p, new Promise<typeof TIMED_OUT>((r) => setTimeout(() => r(TIMED_OUT), ms))]);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * What a page with no form and no Apply button did show (its buttons and headings), for the reason the job stops
 * with: without it the line only said the page's title, and nothing could be fixed without opening the job again.
 */
function shownOn(info: PageInfo): string {
  const s = info.shown;
  if (!s) return '';
  const list = (xs: string[]) => xs.map((x) => `"${x.slice(0, 40)}"`).join(', ');
  const parts = [
    s.headings.length ? `headings: ${list(s.headings)}` : '',
    s.buttons.length ? `buttons: ${list(s.buttons)}` : 'no buttons at all',
    s.fields?.length ? `${s.fields.length} box(es) that are no form: ${list(s.fields)}` : ''
  ];
  return ` The page shows ${parts.filter(Boolean).join('; ')}.`;
}

/** What Auto bid needs from the resume runner. */
export interface BidDeps {
  /** A resume task was queued: start it now. */
  kick: () => void;
  runnerStatus: () => Promise<RunnerStatus>;
  /** The Auto agent is on (the line empties often then: no "Auto bid finished" notification). */
  agentOn?: () => Promise<boolean>;
}

export type BidMessage =
  | { type: 'bid-start'; profileId: string; profileName: string; jobs: BidStartJob[] }
  | { type: 'bid-state' }
  | { type: 'bid-pause' }
  | { type: 'bid-resume' }
  | { type: 'bid-stop' }
  | { type: 'bid-clear' }
  /** Show the job's tab; `reopen`: its tab was closed (by the Auto agent, or by you): open its last page again. */
  | { type: 'bid-focus'; jobId: string; reopen?: boolean }
  | { type: 'bid-continue'; jobId: string }
  | { type: 'bid-test-mail' }
  | { type: 'bid-chat'; jobId: string }
  | { type: 'bid-applied'; jobId: string; applied: boolean }
  /** × : only remove the row. */
  | { type: 'bid-remove'; jobId: string }
  /** Delete: not bidding this job (its resume, cover letter and job go on the server; the tab closes). */
  | { type: 'bid-delete'; jobId: string }
  /** Chrome was closed: open the lost job tabs again (`fill`: and fill them again). */
  | { type: 'bid-reopen'; fill: boolean }
  /** Press Submit on a ready job (no jobId: every ready job), one at a time, and check the site's answer. */
  | { type: 'bid-submit'; jobId?: string };

/** Paused / stopped by you (or the job was removed): it goes back in line. */
class Stop extends Error {}
/** The no-progress timer gave up on this job. */
class Stalled extends Error {}
/** A problem that stops every job: the whole run pauses. */
class Paused extends Error {
  constructor(readonly problem: RunProblem) {
    super(problem.text);
  }
}
/** This job needs you (the message says why). */
class NeedsYou extends Error {}

export class BidRunner {
  private run: BidRun | null = null;
  private loaded: Promise<void>;
  private ticking = false;
  private working: Promise<void> | null = null;
  private workingJob: string | null = null;
  private lastMailCheck = 0;
  private lastAppliedCheck = 0;
  private lastThanksCheck = 0;
  private mailAccountChecked = false;
  /** New tabs opened by a bid tab (Apply opened the form in a new tab / popup). */
  private children = new Map<number, number>();
  private mail: MailWatcher;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** When the line's claims on the server were last refreshed (they keep its jobs out of the Jobs tab). */
  private claimsRefreshedAt = 0;
  /** When the last click / form send happened per job (an email it caused is newer than this). */
  private lastAct = new Map<string, number>();
  /** Jobs given up (no progress) or removed: their old work stops at its next check. */
  private dropped = new Set<string>();
  /** Jobs busy with Outlook (reading it, waiting there for their email): the no-progress timer does not count it. */
  private mailBusy = new Map<string, number>();
  /** Failed requests of the job tabs (a dropped connection = reload the page). */
  private net = netWatch();
  private mailTimer: ReturnType<typeof setInterval> | null = null;
  /** Outlook read during a job's fill (before its Submit): the error, or null. */
  private primed = new Map<string, Promise<unknown>>();
  private mailChecking = false;
  /** Emails of jobs set aside are used one after the other, in their own tabs. */
  private asideChain: Promise<void> = Promise.resolve();
  /** Jobs whose line already says Cloudflare's box is there, during their current turn (written once per turn). */
  private cfSeen = new Set<string>();
  /**
   * How long a CAPTCHA gets to be solved (the Bid tab's setting, in ms). An image CAPTCHA a helper extension works
   * on ("Select every animal that is swimming") takes far longer than a box to tick, so this is minutes, not
   * seconds, and the same wait is given before Submit and after it.
   */
  private captchaMs = CAPTCHA_WAIT_MS;

  constructor(
    private af: AutofillService,
    private deps: BidDeps
  ) {
    this.mail = new MailWatcher({
      windowId: async () => this.run?.windowId,
      email: () => this.run?.email ?? '',
      log: (t) => this.runMsg(t),
      ask: (question, jobId) => (this.run ? this.af.bidAsk(jobId, this.run.profileId, question) : Promise.resolve(null))
    });
    // Outlook shows a new email: the jobs set aside are looked for at once
    this.mail.onChange(() => void this.mailRound(true));
    // you pressed Submit on a job left for you and the site thanked you: Applied ✓, tab closed
    this.af.onSubmitted = (tabId) => void this.siteSubmitted(tabId).catch(() => undefined);
    this.loaded = chrome.storage.local.get(RUN_KEY).then((r) => {
      this.run = (r[RUN_KEY] as BidRun | undefined) ?? null;
      if (!this.run) return;
      this.run.jobs = this.run.jobs.map(upgradeSavedJob);
      // the extension restarted in the middle of a job: it goes first, from the page it is on
      for (const j of this.run.jobs) {
        if (isActive(j.state)) {
          j.state = 'queued';
          j.front = true;
        }
      }
      this.run.current = null;
      if (this.run.status === 'running' || this.run.problem?.retryAt) this.startTimer();
    }).then(() => this.findLostTabs());

    chrome.tabs.onCreated.addListener((tab) => {
      if (tab.id !== undefined && tab.openerTabId !== undefined) this.children.set(tab.openerTabId, tab.id);
    });
    chrome.tabs.onRemoved.addListener((tabId, info) => void this.onTabClosed(tabId, info.isWindowClosing));
    // Chrome started: its restored tabs come a few seconds later
    chrome.runtime.onStartup.addListener(() => setTimeout(() => void this.loaded.then(() => this.findLostTabs()), 8000));
    // the page each job's tab is on (to open it again after Chrome was closed)
    chrome.tabs.onUpdated.addListener((tabId, info) => {
      if (!info.url || !/^https?:/i.test(info.url)) return;
      void this.loaded.then(() => {
        const job = this.run?.jobs.find((j) => j.tabId === tabId);
        if (job && job.lastUrl !== info.url) {
          job.lastUrl = info.url;
          void this.save();
        }
      });
    });
    chrome.alarms.onAlarm.addListener((a) => {
      if (a.name === ALARM) void this.loaded.then(() => this.tick());
    });
    chrome.runtime.onMessage.addListener((msg: { type?: string }, sender, sendResponse) => {
      if (!msg?.type?.startsWith('bid-') || sender.tab) return undefined;
      this.onPanel(msg as BidMessage).then(
        (v) => sendResponse({ ok: true, ...((v as object) ?? {}) }),
        (e) => {
          const info = toErrorInfo(e);
          sendResponse({ ok: false, code: info.code, message: info.message });
        }
      );
      return true;
    });
  }

  // ---------------------------------------------------------------- state

  private async save() {
    if (this.run) await chrome.storage.local.set({ [RUN_KEY]: this.run });
    else await chrome.storage.local.remove(RUN_KEY);
  }

  private runMsg(text: string) {
    if (!this.run) return;
    this.run.message = text;
    void this.save();
  }

  /** A line in the job's timeline (also counts as progress for the no-progress timer). */
  private note(job: BidJob, text: string, level: BidLogEntry['level'] = 'info') {
    const now = Date.now();
    job.note = text;
    job.updatedAt = now;
    job.lastProgressAt = now;
    job.log = [...job.log, { at: now, text, stage: job.stage, level }].slice(-LOG_MAX);
    if (job.tabId !== undefined) this.af.bidLog(job.tabId, `Auto bid: ${text}`);
    void this.save();
  }

  /** `force`: also for a job the no-progress timer gave up on (the error handler finishing it). */
  private async setState(job: BidJob, state: BidState, text: string, level: BidLogEntry['level'] = 'info', force = false) {
    if (!force && this.dropped.has(job.jobId)) return;
    job.state = state;
    this.note(job, text, level);
    await this.group(job);
  }

  private step(job: BidJob, key: StageKey) {
    if (job.stage === key && job.stages?.[key] === 'now') return;
    enterStage(job, key);
    job.lastProgressAt = Date.now();
    void this.save();
  }

  private startTimer() {
    chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    this.timer ??= setInterval(() => void this.tick(), 10_000);
    this.mailTimer ??= setInterval(() => void this.mailRound(), MAIL_ROUND_MS);
  }

  private stopTimer() {
    void chrome.alarms.clear(ALARM);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.mailTimer) clearInterval(this.mailTimer);
    this.mailTimer = null;
  }

  private find(jobId: string): BidJob {
    const job = this.run?.jobs.find((j) => j.jobId === jobId);
    if (!job || !this.run) throw new AppError('NOT_FOUND', 'Job not in this run.');
    return job;
  }

  // ---------------------------------------------------------------- panel

  private async onPanel(msg: BidMessage): Promise<unknown> {
    await this.loaded;
    switch (msg.type) {
      case 'bid-start':
        return this.start(msg.profileId, msg.profileName, msg.jobs);
      case 'bid-state':
        // tabs Chrome restored by itself a little after starting: linked back to their jobs
        if (this.run?.jobs.some((j) => j.lostTab) && Date.now() - this.lastLostCheck > 10_000) {
          this.lastLostCheck = Date.now();
          void this.findLostTabs().catch(() => undefined);
        }
        // applied elsewhere (Todo tab, dashboard, the site's "thank you" page): show it here too
        if (this.run && Date.now() - this.lastAppliedCheck > 15_000) {
          this.lastAppliedCheck = Date.now();
          void this.refreshApplied(this.run).catch(() => undefined);
        }
        // jobs left for you whose site thanks you in place (no new page, e.g. Ashby): seen here
        if (this.run && Date.now() - this.lastThanksCheck > 5000) {
          this.lastThanksCheck = Date.now();
          for (const j of this.run.jobs) if (leftForYou(j) && j.tabId !== undefined) void this.af.bidCheckSubmitted(j.tabId).catch(() => undefined);
        }
        return { run: this.run, counts: this.run ? counts(this.run) : null };
      case 'bid-applied': {
        const job = this.find(msg.jobId);
        if (msg.applied) {
          await apiCall('/applications', { body: { jobId: job.jobId, profileId: this.run!.profileId, status: 'applied', resumeVersionId: job.resumeVersionId ?? null } });
        } else await apiCall('/applications/unapply', { body: { jobId: job.jobId, profileId: this.run!.profileId } });
        job.applied = msg.applied;
        this.note(job, msg.applied ? 'Marked applied ✓' : 'Applied mark cancelled.');
        if (msg.applied) await this.appliedByYou(job, 'Marked applied by you ✓');
        return { applied: job.applied };
      }
      case 'bid-pause':
        if (this.run?.status === 'running') this.run.status = 'paused';
        await this.save();
        return {};
      case 'bid-resume':
        if (this.run && this.run.status !== 'running') {
          this.run.status = 'running';
          this.run.problem = null;
          this.run.message = '';
          this.startTimer();
          await this.save();
          void this.tick();
        }
        return {};
      case 'bid-stop': {
        if (!this.run) return {};
        this.run.status = 'stopped';
        this.run.problem = null;
        const job = this.run.jobs.find((j) => j.jobId === this.workingJob);
        if (job?.tabId !== undefined) this.af.bidStop(job.tabId);
        this.stopTimer();
        await this.save();
        return {};
      }
      case 'bid-clear':
        if (this.working) throw new AppError('CONFLICT', 'A job is being worked on: press Stop first.');
        this.run = null;
        this.stopTimer();
        await this.save();
        return {};
      case 'bid-focus': {
        const job = this.find(msg.jobId);
        if (job.tabId !== undefined) {
          const tab = await chrome.tabs.update(job.tabId, { active: true }).catch(() => null);
          if (tab) {
            await chrome.windows.update(tab.windowId, { focused: true });
            return {};
          }
          if (!msg.reopen) throw new AppError('TAB_CLOSED', 'The tab was closed.');
        }
        if (!msg.reopen || !leftForYou(job)) throw new AppError('NOT_FOUND', 'This job has no tab (yet).');
        return this.reopenOne(job);
      }
      case 'bid-continue':
        return this.again(this.find(msg.jobId));
      case 'bid-reopen':
        return this.reopen(msg.fill);
      case 'bid-submit':
        return this.submitLater(msg.jobId);
      case 'bid-chat': {
        // this job's DeepSeek apply chat (to see what DeepSeek answered, or why it was empty)
        if (!this.run) throw new AppError('NOT_FOUND', 'No run.');
        const { session } = await apiCall<{ session: { chatUrl: string } | null }>(`/apply/session?jobId=${msg.jobId}&profileId=${this.run.profileId}`);
        if (!session?.chatUrl) throw new AppError('NOT_FOUND', 'This job has no DeepSeek apply chat yet (it starts with the first form question).');
        const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
        const win = wins.find((w) => w.focused && w.id !== this.run?.windowId) ?? wins.find((w) => w.id !== this.run?.windowId);
        await chrome.tabs.create({ url: session.chatUrl, active: true, ...(win?.id !== undefined ? { windowId: win.id } : {}) });
        return {};
      }
      case 'bid-test-mail': {
        if (!this.run) throw new AppError('VALIDATION', 'Start an Auto bid run first (it knows which profile email to check).');
        const acc = await this.mail.account();
        if (acc.login) throw new AppError('MAIL_LOGIN', `Outlook is not logged in: log into ${this.run.email} in the pinned Outlook tab.`);
        const n = await this.mail.prime();
        const ok = !acc.emails.length || acc.emails.includes(this.run.email.toLowerCase());
        return { emails: acc.emails, messages: n, ok };
      }
      case 'bid-remove': {
        const job = this.find(msg.jobId);
        await this.drop(job);
        this.run!.jobs = this.run!.jobs.filter((j) => j !== job);
        await this.save();
        // removed by you: back in the Jobs tab (the server forgets the claim)
        await this.release([job.jobId]);
        return {};
      }
      case 'bid-delete': {
        const job = this.find(msg.jobId);
        if (job.applied) throw new AppError('CONFLICT', 'This job is marked applied: press "Cancel applied" first if it was not really sent.');
        await this.drop(job);
        if (job.taskId && (job.state === 'resume' || !job.readyResumeId)) await apiCall(`/tasks/${job.taskId}/cancel`, { body: {} }).catch(() => undefined);
        // the job stays on the server, marked deleted for this profile: it leaves the Todo tab and is not fetched
        // again as new (the Jobs tab shows it as deleted; "hide resume deleted" hides it)
        const r = await apiCall<{ resumes: number }>(`/jobs/${job.jobId}/dismiss`, { body: { profileId: this.run!.profileId } });
        const note = `Deleted: ${r.resumes} resume(s) removed, the job is marked deleted (gone from Todo and the Jobs list).`;
        if (job.tabId !== undefined) await chrome.tabs.remove(job.tabId).catch(() => undefined);
        this.run!.jobs = this.run!.jobs.filter((j) => j !== job);
        await this.save();
        await this.release([job.jobId]);
        return { note };
      }
    }
  }

  /** The job whose turn it is stops (its work ends at its next check). */
  private async drop(job: BidJob) {
    if (this.workingJob !== job.jobId) return;
    this.dropped.add(job.jobId);
    if (job.tabId !== undefined) this.af.bidStop(job.tabId);
    await Promise.race([this.working?.catch(() => undefined), sleep(6000)]);
  }

  /**
   * "Again": next in line, from the page its tab is on (or wait for the email again).
   * `auto`: the Auto agent's one automatic "Again" for a Failed job: not forced (a job applied meanwhile, or of a
   * company applied to, is not done again).
   */
  private async again(job: BidJob, auto = false) {
    const run = this.run!;
    if (isActive(job.state)) return {};
    const s = await getSettings();
    if (job.state === 'waiting' && job.wait && !job.wait.found) {
      job.wait = { ...job.wait, deadline: Date.now() + s.bid.waitMin * 60_000 };
      await this.setState(job, 'waiting', `Waiting for the email again (${s.bid.waitMin} min).`, 'info', true);
    } else {
      // its resume failed: a new one is made (a resume stopped only for "needs review" is used now)
      if (!job.readyResumeId && !job.reviewStop) job.taskId = undefined;
      job.reviewStop = undefined;
      if (!auto) {
        job.force = true; // you asked for it: done even when it is applied (and with a "needs review" resume)
        job.companyOk = true; // and even when its company is applied to / has another job in the line
      }
      job.activeMs = 0;
      job.reason = undefined;
      job.finishedAt = undefined;
      job.startedAt = undefined;
      job.signinTries = 0;
      job.signupAfterBadLogin = undefined;
      job.passwordReset = undefined;
      job.lookedBack = undefined;
      // "Again" on a sign-up page: Create Account is tried once more (it was kept, and "Again" failed at 0:00 with
      // "Account creation did not go through"); an account made meanwhile answers "exists" and is signed into
      job.signedUp = undefined;
      job.submittedAt = undefined; // fixed by hand: filled (and submitted) again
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
      for (const k of Object.keys(job.stages ?? {}) as StageKey[]) if (job.stages![k] === 'failed') delete job.stages![k];
      job.front = true;
      this.dropped.delete(job.jobId);
      await this.setState(
        job,
        'queued',
        auto ? 'Again (automatic, once): next in line; it continues from the page its tab is on.' : 'Again: next in line; it continues from the page its tab is on.',
        'info',
        true
      );
    }
    run.status = 'running';
    run.problem = null;
    this.startTimer();
    void this.tick();
    return {};
  }

  /**
   * `agent`: added by the Auto agent. It never starts a line that is paused or stopped (by a person or a problem)
   * and never puts a job that is in the line already back in it (that would do a finished job again).
   */
  private async start(profileId: string, profileName: string, jobs: BidStartJob[], opts: { agent?: boolean } = {}) {
    await this.loaded;
    if (!jobs.length) throw new AppError('VALIDATION', 'Select jobs first.');
    // check before start: the resume runner must be able to work
    const rs = await this.deps.runnerStatus().catch(() => null);
    const rp = runnerProblem(rs);
    if (rp) throw new AppError(rp.code === 'LOGGED_OUT' ? 'LOGGED_OUT' : 'VALIDATION', rp.text.replace(/, then press Resume\.$/, ' first.'));
    const { profile } = await apiCall<{ profile: { email: string; hasSitePassword?: boolean; fields?: Record<string, string> } }>(`/profiles/${profileId}`);
    if (!profile.email) throw new AppError('VALIDATION', 'This profile has no email: set it on the dashboard first.');
    const warnings = preflightWarnings(profile);
    const now = Date.now();

    // sent by you (Jobs / Todo tab): claimed for this computer, so they leave the Jobs tab (they are in this tab now)
    // and no other computer bids them. A job in another computer's line is not added. (The agent claimed its own.)
    if (!opts.agent) {
      const { taken } = await apiCall<{ held: string[]; taken: string[] }>('/agent/hold', { body: { profileId, jobIds: jobs.map((j) => j.jobId) } });
      if (taken.length) {
        const t = new Set(taken);
        jobs = jobs.filter((j) => !t.has(j.jobId));
        warnings.push(`${taken.length} job(s) are in another computer's Auto bid line: not added here.`);
        if (!jobs.length) throw new AppError('CONFLICT', 'These jobs are in another computer\'s Auto bid line already.');
      }
    }

    if (opts.agent && this.run?.profileId === profileId) {
      if (this.run.status === 'paused') {
        throw new AppError('CONFLICT', `The Auto bid line is paused${this.run.problem ? `: ${this.run.problem.text.replace(/[.\s]+$/, '')}` : ' (Bid tab: Resume)'}.`);
      }
      if (this.run.status === 'stopped') throw new AppError('CONFLICT', 'The Auto bid line was stopped: press Resume in the Bid tab (or Stop the agent).');
      const inLine = new Set(this.run.jobs.map((j) => j.jobId));
      jobs = jobs.filter((j) => !inLine.has(j.jobId));
      if (!jobs.length) return { added: 0, already: 0, total: this.run.jobs.length, appended: true, warnings };
    }

    // one application per company: a second job of a company in the line is skipped when the first is applied or
    // waiting for you (added by you with "force": done anyway)
    const repeats = companyRepeats(this.run?.profileId === profileId ? this.run : null, jobs.filter((j) => !j.force));
    if (repeats.length) {
      const names = [...new Set(repeats.map((r) => r.company))];
      warnings.push(
        `${repeats.length} job(s) are at a company with another job in this line (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}): one application per company, so each is skipped when the other job is applied, ready or waiting for you.`
      );
    }

    // the same profile: add to the end of its line (a finished or stopped run starts again)
    if (this.run && this.run.profileId === profileId) {
      const before = this.run.jobs.length;
      const added = appendJobs(this.run, jobs, now);
      this.run.status = 'running';
      this.run.problem = null;
      this.run.message = warnings.join(' ');
      await this.save();
      this.startTimer();
      void this.tick();
      return { added, already: jobs.length - added, total: this.run.jobs.length, appended: before > 0, warnings };
    }
    if (this.run && !isFinished(this.run) && (this.run.status === 'running' || this.run.status === 'paused')) {
      throw new AppError('CONFLICT', `An Auto bid run for ${this.run.profileName} is still going: stop it (Bid tab) or let it finish first.`);
    }
    this.run = {
      id: crypto.randomUUID().slice(0, 8),
      profileId,
      profileName,
      email: profile.email.toLowerCase(),
      createdAt: now,
      status: 'running',
      message: warnings.join(' '),
      problem: null,
      current: null,
      groups: {},
      jobs: []
    };
    const added = appendJobs(this.run, jobs, now);
    this.mailAccountChecked = false;
    await this.save();
    this.startTimer();
    void this.tick();
    return { added, already: 0, total: added, appended: false, warnings };
  }

  private async onTabClosed(tabId: number, windowClosing = false) {
    await this.loaded;
    for (const [parent, child] of this.children) if (parent === tabId || child === tabId) this.children.delete(parent);
    const job = this.run?.jobs.find((j) => j.tabId === tabId);
    if (!job) return;
    job.tabId = undefined;
    // the whole window / Chrome closed: the job keeps its state; "Reopen tabs" brings the page back
    if (windowClosing && job.state !== 'queued' && job.state !== 'skipped' && job.state !== 'applied') {
      job.lostTab = true;
      if (job.state === 'working') this.af.bidStop(tabId);
      void this.save();
      return;
    }
    if (job.state === 'working') this.af.bidStop(tabId); // its turn ends with "Tab closed"
    else if (job.state === 'waiting') await this.finish(job, 'skipped', 'Tab closed.');
    else void this.save(); // closed or submitted by you: frees a tab slot
  }

  /**
   * After Chrome started again: job tabs that do not exist any more are "lost" (Reopen tabs). A tab Chrome restored
   * by itself ("Continue where you left off") is found again by its page address and linked back to its job.
   */
  private lastLostCheck = 0;

  private async findLostTabs() {
    const run = this.run;
    if (!run) return;
    const open = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
    let changed = false;
    for (const j of run.jobs) {
      if (j.tabId !== undefined && open.some((t) => t.id === j.tabId)) continue;
      if (j.tabId === undefined && !j.lostTab) continue;
      if (j.state === 'queued' || j.state === 'skipped' || j.state === 'applied') {
        if (j.tabId !== undefined) j.tabId = undefined;
        j.lostTab = false;
        continue;
      }
      const same = j.lastUrl ? open.find((t) => t.id !== undefined && t.url === j.lastUrl && !run.jobs.some((x) => x.tabId === t.id)) : undefined;
      if (same?.id !== undefined) {
        j.tabId = same.id;
        j.lostTab = false;
        await this.af.bidLink(same.id, this.linkOf(j)).catch(() => undefined);
      } else {
        j.tabId = undefined;
        j.lostTab = true;
      }
      changed = true;
    }
    if (changed) await this.save();
  }

  /**
   * A job left for you whose tab was closed (by the Auto agent after 30 min, or by you): its last page opens again
   * in the Auto bid window, in front. The form may be empty there: "Again" fills it.
   */
  private async reopenOne(job: BidJob) {
    const windowId = await this.bidWindow();
    const tab = await chrome.tabs.create({ windowId, url: job.lastUrl || job.url, active: true });
    job.tabId = tab.id;
    job.lostTab = false;
    if (tab.id !== undefined) await this.af.bidLink(tab.id, this.linkOf(job)).catch(() => undefined);
    await this.group(job);
    for (const t of await chrome.tabs.query({ windowId, url: 'about:blank' })) if (t.id !== undefined && t.id !== tab.id) await chrome.tabs.remove(t.id).catch(() => undefined);
    await chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
    this.note(job, 'Tab opened again on its last page (the form may be empty: press "Again" to fill it).');
    return { reopened: true };
  }

  /** Open the lost job tabs again (in the Auto bid window); `fill`: each goes back in line to be filled again. */
  private async reopen(fill: boolean) {
    const run = this.run;
    if (!run) throw new AppError('NOT_FOUND', 'No Auto bid run.');
    const lost = run.jobs.filter((j) => j.lostTab && j.tabId === undefined);
    if (!lost.length) return { reopened: 0 };
    const windowId = await this.bidWindow();
    for (const j of lost) {
      const tab = await chrome.tabs.create({ windowId, url: j.lastUrl || j.url, active: false });
      j.tabId = tab.id;
      j.lostTab = false;
      if (tab.id !== undefined) await this.af.bidLink(tab.id, this.linkOf(j)).catch(() => undefined);
      await this.group(j);
      this.note(j, fill && !j.applied ? 'Tab opened again after Chrome was closed: filling it again.' : 'Tab opened again after Chrome was closed (the form may be empty: press "Again" to fill it).');
      if (fill && !j.applied && (j.state === 'ready' || j.state === 'needs' || j.state === 'failed')) await this.again(j);
    }
    for (const t of await chrome.tabs.query({ windowId, url: 'about:blank' })) if (t.id !== undefined && lost.every((j) => j.tabId !== t.id)) await chrome.tabs.remove(t.id).catch(() => undefined);
    await this.save();
    return { reopened: lost.length };
  }

  // ---------------------------------------------------------------- for the Auto agent (docs/PLAN-v6-agent.md)

  /** The line as it is now (the agent only reads it). */
  async agentView(): Promise<BidRun | null> {
    await this.loaded;
    return this.run;
  }

  /** Jobs the agent chose go to the end of its profile's line (refused while the line is paused or stopped). */
  async agentAdd(profileId: string, profileName: string, jobs: BidStartJob[]) {
    return this.start(
      profileId,
      profileName,
      jobs.map((j) => ({ ...j, byAgent: true })),
      { agent: true }
    );
  }

  /** Close the tabs of these jobs left for you (Needs you / Failed); the jobs stay in the list ("Open tab"). */
  async agentCloseTabs(jobIds: string[], why: string): Promise<number> {
    await this.loaded;
    let n = 0;
    for (const id of jobIds) {
      const job = this.run?.jobs.find((j) => j.jobId === id);
      if (!job || job.tabId === undefined || (job.state !== 'needs' && job.state !== 'failed')) continue;
      await this.closeTab(job);
      this.note(job, why);
      n++;
    }
    return n;
  }

  /** The one automatic "Again" of a Failed job (only while the line runs: it never starts a paused line). */
  async agentRetry(jobId: string): Promise<boolean> {
    await this.loaded;
    const run = this.run;
    const job = run?.jobs.find((j) => j.jobId === jobId);
    if (!run || !job || job.state !== 'failed' || job.autoRetried || job.applied) return false;
    if (run.status !== 'running' && run.status !== 'done') return false;
    job.autoRetried = true;
    await this.again(job, true);
    return true;
  }

  /** The agent pauses the line (3 of its jobs Failed in a row). Quiet: the agent notifies. False = it was not running. */
  async agentPauseLine(p: RunProblem): Promise<boolean> {
    await this.loaded;
    if (this.run?.status !== 'running') return false;
    await this.pauseRun(p, undefined, true);
    return true;
  }

  /** The agent goes on again: the line it paused runs again (a pause of another kind is left as it is). */
  async agentResumeLine(code: string): Promise<void> {
    await this.loaded;
    const run = this.run;
    if (run?.status !== 'paused' || run.problem?.code !== code) return;
    run.status = 'running';
    run.problem = null;
    run.message = '';
    this.startTimer();
    await this.save();
    void this.tick();
  }

  /**
   * The agent gives up on a job (Failed twice, or left for you too long): it leaves this tab and goes back to the Jobs
   * tab with the reason; no agent picks it again (you may send it again).
   */
  async agentGiveUp(jobId: string, reason: string): Promise<boolean> {
    await this.loaded;
    const run = this.run;
    const job = run?.jobs.find((j) => j.jobId === jobId);
    if (!run || !job || job.applied || isActive(job.state)) return false;
    // the server first: offline, the job stays here and the agent tries again at its next housekeeping
    await apiCall('/agent/release', { body: { profileId: run.profileId, jobIds: [jobId], gaveUp: { reason } } });
    await this.drop(job);
    if (job.tabId !== undefined) await chrome.tabs.remove(job.tabId).catch(() => undefined);
    run.jobs = run.jobs.filter((j) => j !== job);
    await this.save();
    return true;
  }

  /**
   * The line's jobs still in it (not applied, not skipped) keep their claims fresh on the server, at most every
   * `everyMs`: they stay out of the Jobs tab and no other computer takes them.
   */
  async refreshClaims(everyMs = 30 * 60_000): Promise<void> {
    await this.loaded;
    const run = this.run;
    if (!run || Date.now() - this.claimsRefreshedAt < everyMs) return;
    const ids = run.jobs.filter((j) => j.state !== 'applied' && j.state !== 'skipped' && !j.applied).map((j) => j.jobId);
    this.claimsRefreshedAt = Date.now();
    if (!ids.length) return;
    for (let i = 0; i < ids.length; i += 500) {
      await apiCall('/agent/refresh', { body: { profileId: run.profileId, jobIds: ids.slice(i, i + 500) } }).catch(() => {
        this.claimsRefreshedAt = 0; // offline: tried again at the next tick
      });
    }
  }

  /** Jobs that left the line by your hand: the server forgets their claims (they are back in the Jobs tab). */
  private async release(jobIds: string[]) {
    if (!this.run || !jobIds.length) return;
    await apiCall('/agent/release', { body: { profileId: this.run.profileId, jobIds } }).catch(() => undefined);
  }

  /** The list stays short while the agent adds jobs all day (finished jobs with no tab, beyond the newest `keep`). */
  async agentPrune(keep: number): Promise<number> {
    await this.loaded;
    if (!this.run) return 0;
    const n = pruneFinished(this.run, keep);
    if (n) await this.save();
    return n;
  }

  // ---------------------------------------------------------------- the line

  async tick(): Promise<void> {
    await this.loaded;
    const run = this.run;
    if (!run || this.ticking) return;
    void this.refreshClaims();
    // a network-type problem: try again by itself
    if (run.status === 'paused' && run.problem?.retryAt && Date.now() >= run.problem.retryAt) {
      run.status = 'running';
      run.problem = null;
      run.message = 'Trying again…';
    }
    if (run.status !== 'running') return;
    this.ticking = true;
    try {
      const s = await getSettings();
      this.captchaMs = Math.max(1, s.bid.captchaMin ?? 3) * 60_000;
      // 1) emails for jobs set aside (also looked for every few seconds while a job works), and the ones that waited too long
      await this.mailRound();
      // 2) the next job (one at a time)
      if (!this.working && run.status === 'running') {
        const job = pickNext(run, s.bid.maxTabs);
        if (job) this.startTurn(job);
        else if (run.jobs.some((j) => j.state === 'queued')) run.message = `Tab limit (${s.bid.maxTabs}) reached: submit or close some Auto bid tabs to go on.`;
      }
      // 3) finished?
      if (!this.working && isFinished(run)) {
        run.status = 'done';
        const c = counts(run);
        run.message = `Done: ${c.applied ? `${c.applied} submitted ✓, ` : ''}${c.ready} ready to submit, ${c.needs + c.failed} need you, ${c.skipped} skipped.`;
        this.stopTimer();
        // the Auto agent adds the next jobs soon: no "finished" every time the line empties
        if (!(await this.deps.agentOn?.().catch(() => false))) {
          chrome.notifications.create(`bid-${run.id}`, { type: 'basic', iconUrl: chrome.runtime.getURL('/icon/128.png'), title: 'Auto bid finished', message: run.message });
        }
      }
      await this.save();
    } catch (e) {
      const info = toErrorInfo(e);
      const p = runProblem(info.code, info.message);
      if (p) await this.pauseRun(p);
      else run.message = info.message;
      await this.save();
    } finally {
      this.ticking = false;
    }
  }

  private startTurn(job: BidJob) {
    this.workingJob = job.jobId;
    this.working = this.turn(job)
      .catch((e) => this.onTurnError(job, e))
      .finally(() => {
        this.working = null;
        this.workingJob = null;
        if (this.run) this.run.current = null;
        void this.save();
        setTimeout(() => void this.tick(), 500);
      });
  }

  /** One job's turn: its resume (when it has none yet), then the site. */
  private async turn(job: BidJob): Promise<void> {
    const run = this.run!;
    run.current = job.jobId;
    this.dropped.delete(job.jobId);
    job.startedAt ??= Date.now();
    job.front = false;
    job.reason = undefined;
    job.lastProgressAt = Date.now();
    if (job.readyResumeId && !(await this.resumeStillThere(job))) {
      job.readyResumeId = null;
      job.resumeVersionId = null;
      job.taskId = undefined;
      if (job.stages) delete job.stages.resume;
      this.note(job, 'Its resume is gone on the server: making the resume again.', 'warn');
    }
    if (await this.companyApplied(job)) return;
    if (!job.companyOk && (await this.companyInLine(job))) return;
    if (!job.readyResumeId && !(await this.resumeStep(job))) return;
    const bad = unsupported(job.url);
    if (bad) return this.finish(job, 'skipped', bad);
    await this.watched(job, this.work(job));
  }

  /**
   * This profile applied to the job's company already (this job or another one of it, saved on the server): not bid,
   * shown as already applied, its tab closed. True = the job ended. When the server cannot tell, the job goes on.
   * This job applied: done anyway when it was added again (`force`); another job of its company: done anyway only
   * after a person's "Again" on it (`companyOk`).
   */
  private async companyApplied(job: BidJob): Promise<boolean> {
    if (job.force && job.companyOk) return false;
    const run = this.run!;
    const r = await apiCall<{ applied: boolean; sameJob?: boolean; title?: string; company?: string; appliedAt?: string | null }>(
      `/applications/company-check?profileId=${encodeURIComponent(run.profileId)}&jobId=${encodeURIComponent(job.jobId)}`
    ).catch(() => null);
    if (!r?.applied) return false;
    if (r.sameJob ? job.force : job.companyOk) return false;
    const when = r.appliedAt ? ` on ${new Date(r.appliedAt).toLocaleDateString()}` : '';
    if (r.sameJob) {
      job.applied = true;
      await this.finish(job, 'skipped', `Already applied to this job${when}: not bid again.`);
      return true;
    }
    // another job of a company applied to: deleted like the row's "Delete" (its resume / cover letter removed, marked
    // deleted for this profile), so it leaves the Todo tab and the Jobs tab (the user's decision, 2026-12-07)
    const del = await this.notBid(job);
    await this.finish(
      job,
      'skipped',
      `Already applied to ${r.company ?? job.company}${when} ("${r.title ?? 'another job'}"): this company is not bid again. ${del ?? 'The job could not be deleted on the server: delete it in the Todo tab.'}`
    );
    return true;
  }

  /**
   * One application per company: another job of this company in the line is applied, ready for your Submit, waiting
   * for you or for its email. This one is skipped (not deleted: the other may still not go through). "Again" (by a
   * person) bids it anyway. True = the job ended.
   */
  private async companyInLine(job: BidJob): Promise<boolean> {
    const other = sameCompanyInLine(this.run!, job);
    if (!other) return false;
    const where = other.applied ? 'applied' : stateWord(other.state);
    await this.finish(
      job,
      'skipped',
      `Another job of ${job.company} is in this line: "${other.title}" (${where}). One application per company: this one is not bid. Press "Again" to bid it anyway.`
    );
    return true;
  }

  /**
   * Not bidding this job: a resume still being made is cancelled, then the server removes its resume / cover letter
   * and marks it deleted for this profile (it leaves Todo and is not fetched as new again). The note, or null on failure.
   */
  private async notBid(job: BidJob): Promise<string | null> {
    if (job.taskId && (job.state === 'resume' || !job.readyResumeId)) await apiCall(`/tasks/${job.taskId}/cancel`, { body: {} }).catch(() => undefined);
    try {
      const r = await apiCall<{ resumes: number }>(`/jobs/${job.jobId}/dismiss`, { body: { profileId: this.run!.profileId } });
      return `Deleted: ${r.resumes} resume(s) removed, the job is marked deleted (gone from Todo and the Jobs list).`;
    } catch {
      return null;
    }
  }

  /** The job's resume is still on the server (it can be deleted in the dashboard meanwhile). */
  private async resumeStillThere(job: BidJob): Promise<boolean> {
    if (!job.readyResumeId) return true;
    try {
      const { resume } = await apiCall<{ resume: { ready: boolean } }>(`/resumes/${job.readyResumeId}`);
      return resume.ready;
    } catch (e) {
      if (toErrorInfo(e).code === 'NOT_FOUND') return false;
      throw e;
    }
  }

  private async onTurnError(job: BidJob, e: unknown) {
    if (!this.run?.jobs.includes(job)) return; // removed meanwhile
    if (e instanceof Stalled || e instanceof NeedsYou) return this.finish(job, 'needs', e.message);
    if (e instanceof Paused) return this.pauseRun(e.problem, job);
    const info = toErrorInfo(e);
    if (e instanceof Stop || info.code === 'ABORTED') {
      if (this.dropped.has(job.jobId)) return;
      if (isActive(job.state)) await this.requeue(job, this.run.status === 'stopped' ? 'Stopped here: it continues from this page.' : 'Paused here: it continues from this page.');
      return;
    }
    const p = runProblem(info.code, info.message);
    if (p) return this.pauseRun(p, job);
    if (info.code === 'TAB_CLOSED' && job.tabId === undefined) return this.finish(job, 'skipped', 'Tab closed.');
    await this.finish(job, 'failed', info.message);
  }

  private async requeue(job: BidJob, text: string) {
    job.front = true;
    await this.setState(job, 'queued', text, 'warn', true);
  }

  /**
   * A problem that stops every job: the run pauses; the job goes first again when you press Resume.
   * `quiet`: no notification (the Auto agent sends its own).
   */
  private async pauseRun(p: RunProblem, job?: BidJob, quiet = false) {
    const run = this.run;
    if (!run) return;
    run.status = 'paused';
    run.problem = p;
    run.message = p.text;
    if (job && isActive(job.state)) {
      job.front = true;
      job.state = 'queued';
      this.note(job, `Paused here: ${p.text}`, 'warn');
    }
    if (!quiet) chrome.notifications.create(`bid-problem-${run.id}`, { type: 'basic', iconUrl: chrome.runtime.getURL('/icon/128.png'), title: 'Auto bid paused', message: p.text });
    await this.save();
  }

  /** The job is over: steps, form report, state + tab group. */
  private async finish(job: BidJob, state: 'ready' | 'applied' | 'needs' | 'failed' | 'skipped', reason: string) {
    // stopped with Cloudflare's box on the page (any site, any step): said in the job's line, once
    if ((state === 'needs' || state === 'failed') && job.tabId !== undefined && !this.cfSeen.has(job.jobId)) {
      const url = await within(this.cloudflareShown(job), 8000).catch(() => null);
      if (url && url !== TIMED_OUT) {
        await this.noteCloudflare(job, url, false);
        if (!/cloudflare/i.test(reason)) reason = `${reason} Cloudflare's box is on this page: click it, then press "Again".`;
      }
    }
    closeStages(job, state === 'ready' || state === 'applied' ? state : state === 'skipped' ? 'skipped' : 'stopped');
    this.primed.delete(job.jobId); // an Outlook reading of this turn is not kept for a later one
    job.reason = state === 'ready' || state === 'applied' ? undefined : reason;
    job.finishedAt = Date.now();
    job.front = false;
    job.wait = state === 'needs' && job.wait ? job.wait : undefined;
    this.collect(job);
    await this.setState(job, state, reason, state === 'ready' || state === 'applied' || state === 'skipped' ? 'info' : 'error', true);
    // applied, submitted before, or not bid (company applied, job closed): its tab is not needed any more
    if (state === 'applied' || state === 'skipped') await this.closeTab(job);
  }

  /**
   * Waiting for a CAPTCHA to be solved: `end` = until when. Cloudflare's box still there after CF_GRACE_MS is written
   * in the job's line ONCE, and the job gets a full CAPTCHA_WAIT_MS from then for the box to be passed.
   */
  /** The CAPTCHA wait in minutes, as the job's line says it ("up to 3 min"). */
  private captchaMins(): string {
    return String(Math.max(1, Math.round(this.captchaMs / 60_000)));
  }

  private captchaWatch(job: BidJob) {
    const start = Date.now();
    const w = {
      end: start + this.captchaMs,
      noted: false,
      /** After each look: `cloudflare` = it is Cloudflare's box that is waiting. */
      see: async (cloudflare: boolean, url: string) => {
        if (w.noted || !cloudflare || Date.now() - start < CF_GRACE_MS) return;
        w.noted = true;
        await this.noteCloudflare(job, url);
        w.end = Math.max(w.end, Date.now() + this.captchaMs);
      }
    };
    return w;
  }

  /**
   * Cloudflare's box waits for a click: it is only written in the job's line (the user's request, 2026-12-29: no
   * notification, and the tab is not brought to the front). The extension never clicks the box itself: a person does.
   */
  private async noteCloudflare(job: BidJob, url: string, waiting = true) {
    const site = siteLabel(url || job.lastUrl || job.url);
    this.cfSeen.add(job.jobId);
    this.note(
      job,
      waiting
        ? `Cloudflare's box is still there after ${CF_GRACE_MS / 1000} s (${site}). Waiting up to ${this.captchaMins()} min for it to be passed…`
        : `Cloudflare's box is on this page (${site}): click it in this tab.`,
      'warn'
    );
  }

  /** Why the job stops when a sign-in / sign-up page's CAPTCHA box was not solved in its minute. */
  private boxStuck(job: BidJob, page: string, cloudflare: boolean): string {
    return cloudflare || this.cfSeen.has(job.jobId)
      ? `Cloudflare's box on the ${page} page was not passed: click it in this tab, then press "Again".`
      : `The ${page} page has a CAPTCHA box that was not solved in ${this.captchaMins()} min: solve it, then press "Again".`;
  }

  /** Cloudflare's box shown, not solved, on the job's page (any frame): that frame's address; null = none. */
  private async cloudflareShown(job: BidJob): Promise<string | null> {
    if (job.tabId === undefined) return null;
    for (const f of await this.af.bidFrames(job.tabId)) {
      const r = await this.af.bidCall<{ info: PageInfo; url: string }>(job.tabId, f, { type: 'af-frame-page' });
      if (r?.info?.cloudflare && (r.info.kind === 'captcha' || r.info.captchaBox)) return r.url || job.lastUrl || job.url;
    }
    return null;
  }

  /**
   * Cloudflare's box is on the page the job is on (a step of the form): said in the job's line after CF_GRACE_MS,
   * then a minute for the click. True = it is gone (passed).
   */
  private async waitCloudflare(job: BidJob, url: string): Promise<boolean> {
    const w = this.captchaWatch(job);
    let at = url;
    // the box's own frame drops out for a moment while Cloudflare checks (ERR_EMPTY_RESPONSE on
    // challenges.cloudflare.com, UKG 2026-12-30: one look said 'passed' 2 s in, and the still-blocked page was
    // filled again): two looks in a row without it
    let clear = 0;
    while (Date.now() < w.end) {
      await sleep(2000);
      this.guard(job);
      job.lastProgressAt = Date.now();
      const still = await within(this.cloudflareShown(job), STATE_LOOK_MS).catch(() => null);
      if (still === null) {
        if (++clear >= 2) return true;
        continue;
      }
      clear = 0;
      if (still !== TIMED_OUT) at = still;
      await w.see(true, at);
    }
    return false;
  }

  /**
   * An unsolved CAPTCHA box on a sign-in / sign-up page (a page of its own, not a CAPTCHA page): waited for ONCE per
   * page kind before the form is sent, up to a minute (a captcha helper, or you; Cloudflare's box is said in the
   * line after CF_GRACE_MS and gets a minute from then). 'passed' = solved (the page is read again), 'stuck' = not solved.
   */
  private async boxWait(job: BidJob, pg: { info: PageInfo; url: string }): Promise<'none' | 'passed' | 'stuck'> {
    const kind = pg.info.kind;
    if (!pg.info.captchaBox || job.boxWaited?.includes(kind)) return 'none';
    job.boxWaited = [...(job.boxWaited ?? []), kind];
    const page = kind === 'signup' ? 'sign-up' : kind === 'signin' ? 'sign-in' : kind.replace('_', ' ');
    this.note(job, `The ${page} page has a CAPTCHA box${pg.info.cloudflare ? " (Cloudflare's)" : ''}: waiting up to ${this.captchaMins()} min for it to be solved (a captcha helper, or you)…`);
    const w = this.captchaWatch(job);
    let cf = !!pg.info.cloudflare;
    let url = pg.url;
    while (Date.now() < w.end) {
      await w.see(cf, url);
      await sleep(2000);
      this.guard(job);
      job.lastProgressAt = Date.now();
      const p = await this.look(job);
      if (!p || p.info.kind !== kind || !p.info.captchaBox) {
        this.note(job, 'The CAPTCHA is solved: going on.');
        return 'passed';
      }
      cf = !!p.info.cloudflare;
      url = p.url;
    }
    return 'stuck';
  }

  /** The site thanked you on this tab (you pressed Submit). */
  private async siteSubmitted(tabId: number) {
    await this.loaded;
    const job = this.run?.jobs.find((j) => j.tabId === tabId);
    if (!job) return;
    job.applied = true;
    await this.appliedByYou(job, 'Submitted ✓ (the site confirms it)');
  }

  /**
   * A job became applied outside the runner (you pressed Submit, or marked it applied): a job left for you
   * (Ready / Needs you / Failed) becomes Applied ✓ and its tab is closed. A job the runner is still on is left to it.
   */
  private async appliedByYou(job: BidJob, how: string) {
    if (leftForYou(job)) await this.finish(job, 'applied', how);
    else if (job.state === 'applied' || job.state === 'skipped') await this.closeTab(job);
  }

  /** Close a finished job's tab (not counted as "you closed the tab"). */
  private async closeTab(job: BidJob) {
    const tabId = job.tabId;
    if (tabId === undefined) return;
    job.tabId = undefined;
    job.lostTab = false;
    this.af.bidForget(tabId);
    for (const [parent, child] of this.children) if (parent === tabId || child === tabId) this.children.delete(parent);
    await chrome.tabs.remove(tabId).catch(() => undefined);
    void this.save();
  }

  /**
   * Slow work that is not a hang: the no-progress timer is kept quiet while it runs.
   */
  private async alive<T>(job: BidJob, work: Promise<T>): Promise<T> {
    job.lastProgressAt = Date.now();
    const beat = setInterval(() => (job.lastProgressAt = Date.now()), 3000);
    try {
      return await work;
    } finally {
      clearInterval(beat);
      job.lastProgressAt = Date.now();
    }
  }

  /**
   * The no-progress timer around a job's site work: a step with no sign of progress for `stallSec`
   * (the fill engine's long steps and DeepSeek have their own limits) gives the job up.
   */
  private async watched<T>(job: BidJob, work: Promise<T>): Promise<T> {
    work.catch(() => undefined); // it may end after the timer gave up
    const s = await getSettings();
    const limit = Math.max(20, s.bid.stallSec || 60) * 1000;
    let timer: ReturnType<typeof setInterval> | undefined;
    const watchdog = new Promise<never>((_, reject) => {
      timer = setInterval(() => {
        const act = job.tabId !== undefined ? this.af.bidActivity(job.tabId) : null;
        // DeepSeek needs you (logged out / human check): every job would wait for it, so the run pauses now
        const human = /DeepSeek is logged out|DeepSeek shows a human check/.exec(act?.last ?? '');
        if (human) {
          this.dropped.add(job.jobId);
          if (job.tabId !== undefined) this.af.bidStop(job.tabId);
          const code = human[0].includes('logged out') ? 'LOGGED_OUT' : 'CAPTCHA';
          reject(new Paused(runProblem(code, human[0])!));
          return;
        }
        if (!stalled(job, Date.now(), limit, act, (this.mailBusy.get(job.jobId) ?? 0) > 0)) return;
        this.dropped.add(job.jobId);
        if (job.tabId !== undefined) this.af.bidStop(job.tabId);
        const step = job.stage ? STAGE_LABEL[job.stage] : 'Starting';
        const last = (act?.last || job.note || '').replace(/^Auto bid: /, '').slice(0, 160);
        reject(new Stalled(`No progress for ${Math.round(limit / 1000)} s (${step})${last ? `. Last step: "${last}"` : ''}.`));
      }, 2000);
    });
    try {
      return await Promise.race([work, watchdog]);
    } finally {
      clearInterval(timer);
    }
  }

  // ---------------------------------------------------------------- resume step

  /** Make (or reuse) the job's resume. True = go on to the site; false = the job ended. */
  private async resumeStep(job: BidJob): Promise<boolean> {
    const run = this.run!;
    this.step(job, 'resume');
    await this.setState(job, 'resume', job.taskId ? 'Making the resume…' : 'Queueing its resume…');
    if (!job.taskId) {
      const r = await apiCall<QueueResult>('/tasks', { body: { profileId: run.profileId, jobIds: [job.jobId], batchId: `bid-${run.id}` } });
      const skip = r.skipped?.[0];
      if (r.created[0]) {
        job.taskId = r.created[0].id;
        this.deps.kick();
        this.note(job, 'Resume queued: the DeepSeek runner is making it.');
      } else if (r.duplicates[0]) {
        job.taskId = r.duplicates[0].taskId;
        this.note(job, 'Its resume is already in the queue.');
      } else if (skip?.reason === 'applied' && !job.force) {
        job.applied = true;
        await this.finish(job, 'skipped', 'Already applied.');
        return false;
      } else if (skip?.reason === 'company_applied' && !job.companyOk) {
        // one application per company (the company check before its turn could not reach the server)
        const del = await this.notBid(job);
        await this.finish(
          job,
          'skipped',
          `Already applied to ${skip.company ?? job.company} ("${skip.appliedTitle ?? 'another job'}"): this company is not bid again. ${del ?? 'The job could not be deleted on the server: delete it in the Todo tab.'}`
        );
        return false;
      } else if ((skip?.reason === 'applied' || skip?.reason === 'company_applied') && !skip?.taskId) {
        // added again by you, applied (or its company is), but no resume of yours: a new one is made
        const again = await apiCall<QueueResult>('/tasks', { body: { profileId: run.profileId, jobIds: [job.jobId], batchId: `bid-${run.id}`, force: true } });
        const id = again.created[0]?.id ?? again.duplicates[0]?.taskId;
        if (!id) throw new AppError('UNKNOWN', 'The server did not queue the resume.');
        job.taskId = id;
        this.deps.kick();
        this.note(job, skip.reason === 'applied' ? 'Applied already, done again: its resume is being made.' : 'Its company is applied to already, done anyway (you asked): its resume is being made.');
      } else if (skip?.taskId) {
        job.taskId = skip.taskId;
        this.note(job, 'Resume already made: using it.');
      } else throw new AppError('UNKNOWN', 'The server did not queue the resume.');
    }
    let runningSince: number | null = null;
    let lastStep = '';
    let lastRunnerCheck = 0;
    for (;;) {
      if (this.run?.status !== 'running' || this.dropped.has(job.jobId)) throw new Stop();
      const { task } = await apiCall<{ task: TaskInfo }>(`/tasks/${job.taskId}`);
      const next = resumeNext(task, !!job.force);
      if (next.kind === 'applied') {
        job.applied = true;
        await this.finish(job, 'skipped', 'Already applied.');
        return false;
      }
      if (next.kind === 'ready') {
        job.url = next.url;
        // the Auto agent does not apply with a resume marked "needs review" (a person checks it, then "Again")
        if (next.review && job.byAgent && !job.force) {
          job.reviewStop = true;
          await this.finish(job, 'needs', 'Its resume is marked "needs review": the Auto agent does not apply with it. Check the resume in the Todo tab, then press "Again" here (it goes on with that resume).');
          return false;
        }
        job.readyResumeId = task.readyResumeId;
        job.resumeVersionId = task.resumeVersionId ?? null;
        (job.stages ??= {}).resume = 'done';
        const bad = unsupported(job.url);
        if (bad) {
          await this.finish(job, 'skipped', bad);
          return false;
        }
        this.note(job, 'Resume ready ✓');
        return true;
      }
      if (next.kind === 'failed') {
        job.taskId = undefined; // Again / Resume makes a new one
        const p = runProblem(next.code, next.text);
        if (p) throw new Paused(p);
        await this.finish(job, 'failed', `Resume ${next.text}`);
        return false;
      }
      if (task.status === 'running') runningSince ??= Date.now();
      if (runningSince && Date.now() - runningSince > RESUME_MAX_MS) {
        await this.finish(job, 'failed', `The resume took more than ${RESUME_MAX_MS / 60_000} minutes.`);
        return false;
      }
      if (task.step && task.step !== lastStep) {
        lastStep = task.step;
        job.note = task.status === 'queued' ? 'Resume in the queue (other resumes first).' : `Making the resume: ${task.step.replace(/_/g, ' ')}`;
        job.updatedAt = Date.now();
        void this.save();
      }
      if (Date.now() - lastRunnerCheck > 10_000) {
        lastRunnerCheck = Date.now();
        const p = runnerProblem(await this.deps.runnerStatus().catch(() => null));
        if (p) throw new Paused(p);
      }
      await sleep(3000);
    }
  }

  // ---------------------------------------------------------------- server rows

  private async latestTasks(run: BidRun) {
    const r = await apiCall<{ tasks: TaskRow[] }>(`/tasks?mine=1&profileId=${run.profileId}&limit=200`);
    return newestByJob(r.tasks);
  }

  /** The applied mark of every job, from the server. */
  private async refreshApplied(run: BidRun) {
    const latest = await this.latestTasks(run);
    let changed = false;
    for (const job of run.jobs) {
      const t = latest.get(job.jobId);
      if (!t) continue;
      const applied = isAppliedStatus(t.applicationStatus);
      if (applied !== !!job.applied) {
        job.applied = applied;
        changed = true;
        // marked applied in the Todo tab / dashboard: its tab is not needed any more
        if (applied) await this.appliedByYou(job, 'Marked applied ✓').catch(() => undefined);
      }
      if (t.resumeVersionId && !job.resumeVersionId) job.resumeVersionId = t.resumeVersionId;
    }
    if (changed) await this.save();
  }

  /** Between jobs: did the email of a job set aside arrive? */
  private async checkMail(run: BidRun, waits: BidJob[]) {
    const list: MailWait[] = waits.map((j) => ({ jobId: j.jobId, host: j.host ?? '', company: j.company, kind: j.wait!.kind, since: j.wait!.since, codeLength: j.wait!.codeLength }));
    this.useHits(await this.mail.check(list));
  }

  /** The jobs set aside for their email (not `except`), as the mail watcher wants them. */
  private parkedWaits(except?: string): MailWait[] {
    return (this.run?.jobs ?? [])
      .filter((j) => j.jobId !== except && j.state === 'waiting' && j.wait && !j.wait.found)
      .map((j) => ({ jobId: j.jobId, host: j.host ?? '', company: j.company, kind: j.wait!.kind, since: j.wait!.since, codeLength: j.wait!.codeLength }));
  }

  /** Emails found for jobs set aside: each continues next. */
  private useHits(hits: Array<{ jobId: string; link?: string; code?: string; subject: string }>) {
    for (const h of hits) {
      const job = this.run?.jobs.find((j) => j.jobId === h.jobId);
      if (!job?.wait || job.state !== 'waiting') continue;
      job.wait.found = { link: h.link, code: h.code };
      // another job is working: the code is typed (the link opened) in this job's own tab now, not after it
      if (this.working && this.workingJob !== job.jobId) {
        this.note(job, `Email arrived ("${h.subject}").`);
        this.useAside(job);
      } else this.note(job, `Email arrived ("${h.subject}"): it continues next.`);
    }
  }

  /**
   * Jobs set aside for their email: Outlook is looked at every few seconds (and at once when it shows a new email),
   * also while another job works; jobs that waited too long need you. A job waiting in place looks for them itself.
   */
  private async mailRound(now = false): Promise<void> {
    const run = this.run;
    if (!run || run.status !== 'running' || this.mailChecking || this.mailBusy.size) return;
    this.mailChecking = true;
    try {
      const s = await getSettings();
      for (const j of expiredWaits(run, Date.now())) {
        await this.finish(j, 'needs', `The verification email did not arrive in ${s.bid.waitMin} min. Check the mailbox, then press "Again".`);
      }
      const waits = run.jobs.filter((j) => j.state === 'waiting' && j.wait && !j.wait.found);
      if (!waits.length || (!now && Date.now() - this.lastMailCheck < MAIL_ROUND_MS - 500)) return;
      this.lastMailCheck = Date.now();
      // no job on screen (only jobs set aside for their email): Outlook is shown, Chrome does not draw it hidden. While
      // a job works its tab stays on screen (Outlook is read hidden then; the next wait in place shows it again)
      if (!this.working) await this.mail.bringToFront(waits.find((j) => j.tabId !== undefined)?.tabId).catch(() => undefined);
      await this.checkMail(run, waits);
    } catch (e) {
      const info = toErrorInfo(e);
      const p = runProblem(info.code, info.message);
      // with a job working it is not stopped for this: it meets the problem itself if it needs Outlook
      if (p && !this.working) await this.pauseRun(p);
      else this.runMsg(`Outlook: ${info.message}`);
    } finally {
      this.mailChecking = false;
    }
  }

  private useAside(job: BidJob) {
    this.asideChain = this.asideChain.then(() => this.aside(job)).catch(() => undefined);
  }

  /**
   * The email of a job set aside came while another job works: its code is typed (its link opened) right away in
   * its own tab, so a short-lived code never waits for the other job. It then goes first in line, to check the
   * site's answer. Marked "working" meanwhile, so it is not picked twice.
   */
  private async aside(job: BidJob): Promise<void> {
    const run = this.run;
    const got = job.wait?.found;
    if (!run || run.status !== 'running' || job.state !== 'waiting' || !got || job.tabId === undefined || this.workingJob === job.jobId) return;
    const saved = job.wait;
    await this.setState(job, 'working', got.code ? 'Typing the emailed code in its tab now…' : 'Opening the emailed link in its tab now…');
    try {
      await this.useMail(job, got);
      job.front = true;
      await this.setState(job, 'queued', got.code ? "Code typed: next in line to check the site's answer." : 'Link opened: next in line to go on.');
    } catch (e) {
      if (e instanceof NeedsYou) return this.finish(job, 'needs', e.message);
      job.wait = saved; // its own turn uses the email (it is next in line)
      job.state = 'waiting';
      this.note(job, `Could not use the email right now (${toErrorInfo(e).message}): it is used on its turn.`, 'warn');
    }
    void this.save();
  }

  // ---------------------------------------------------------------- one job on its site

  private async bidWindow(): Promise<number> {
    const run = this.run!;
    if (run.windowId !== undefined && (await chrome.windows.get(run.windowId).catch(() => null))) return run.windowId;
    const w = await chrome.windows.create({ focused: false, state: 'normal', url: 'about:blank' });
    if (w?.id === undefined) throw new AppError('UNKNOWN', 'Could not open the Auto bid window.');
    run.windowId = w.id;
    await this.save();
    return w.id;
  }

  private async group(job: BidJob) {
    const run = this.run;
    const kind = groupFor(job.state);
    if (!run || job.tabId === undefined || !kind) return;
    try {
      const tab = await chrome.tabs.get(job.tabId);
      let gid = run.groups[kind];
      if (gid !== undefined) {
        const g = await chrome.tabGroups.get(gid).catch(() => null);
        if (!g || g.windowId !== tab.windowId) gid = undefined;
      }
      if (gid === undefined) {
        gid = await chrome.tabs.group({ tabIds: [job.tabId], createProperties: { windowId: tab.windowId } });
        run.groups[kind] = gid;
        await chrome.tabGroups.update(gid, { title: GROUPS[kind].title, color: GROUPS[kind].color, collapsed: false });
      } else await chrome.tabs.group({ tabIds: [job.tabId], groupId: gid });
    } catch {
      /* tab groups are only a help */
    }
  }

  private guard(job: BidJob) {
    if (this.dropped.has(job.jobId) || this.run?.status !== 'running') throw new Stop();
    if (job.tabId === undefined) throw new AppError('TAB_CLOSED', 'The tab was closed.');
  }

  /**
   * Until the page is there: "complete", or (after 3 s) its document is ready while slow parts (trackers, images
   * through the proxy) still load. The page check after this tries again when the form is not drawn yet.
   */
  private async waitTab(tabId: number) {
    const start = Date.now();
    for (let i = 0; i < 100; i++) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) throw new AppError('TAB_CLOSED', 'The tab was closed.');
      if (t.status === 'complete' && i === 0) return; // loaded already: nothing to wait for
      if (t.status === 'complete') break;
      if (Date.now() - start > 30_000) break;
      if (Date.now() - start > 3000 && i % 3 === 0) {
        const r = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => document.readyState }).catch(() => null);
        if (r?.[0]?.result === 'complete' || r?.[0]?.result === 'interactive') break;
      }
      await sleep(300);
    }
    await sleep(600); // single-page apps render after the page itself
  }

  /**
   * The page, once it really loaded. The connection to job sites sometimes breaks (the proxy / VPN drops it:
   * ERR_TUNNEL_CONNECTION_FAILED): Chrome's error page is reloaded up to 5 times (3–15 s apart); a page that loaded
   * without parts of itself (not recognized, or nothing answers) up to 2 times. Still down after that: when the
   * internet itself does not answer the run pauses (and tries again by itself in 2 min), else this job fails.
   */
  private async look(job: BidJob): Promise<{ frameId: number; info: PageInfo; url: string } | null> {
    let partial = 0;
    for (let tryNo = 1; ; tryNo++) {
      await this.waitTab(job.tabId!);
      let down = this.net.mainError(job.tabId!);
      const best = down ? null : await this.lookFrames(job);
      // Workday past its first step: a reload starts the application over at step 1, so the page is never reloaded
      // for a part that did not load (only Chrome's error page below is)
      if (best && laterStep(best.info)) return best;
      if (best && best.info.kind !== 'unknown') {
        // the application form sits in a frame of the page (an ATS form on the company site) and THAT did not load
        const frames = best.info.kind === 'form' ? [] : this.net.broken(job.tabId!, best.url, 'site').filter((f) => f.type === 'sub_frame');
        if (!frames.length || partial >= MAX_PAGE_RELOADS) return best;
        partial++;
        this.note(job, `The application form inside the page did not load (${describeFails(frames)}): reloading it…`, 'warn');
        await this.reloadTab(job);
        continue;
      }
      if (!best && !down && (await showsErrorPage(job.tabId!))) down = "Chrome's error page";
      if (down) {
        if (tryNo >= PAGE_TRIES) return this.siteDown(down);
        const wait = PAGE_RETRY_WAIT_MS[Math.min(tryNo - 1, PAGE_RETRY_WAIT_MS.length - 1)]!;
        this.note(job, `The page did not load (${down}): reloading it in ${wait / 1000} s (try ${tryNo + 1} of ${PAGE_TRIES})…`, 'warn');
        await sleep(wait);
        this.guard(job);
        await this.reloadTab(job);
        continue;
      }
      // it loaded, but it is not recognized (or nothing answers): did parts of it fail to load?
      const url = best?.url ?? (await chrome.tabs.get(job.tabId!).catch(() => null))?.url ?? '';
      const broken = this.net.broken(job.tabId!, url, 'any');
      if ((best && !broken.length) || partial >= MAX_PAGE_RELOADS) return best;
      partial++;
      this.note(job, broken.length ? `The page did not load fully (${describeFails(broken)}): reloading it…` : 'The page does not answer: reloading it…', 'warn');
      await this.reloadTab(job);
    }
  }

  /** The page does not load after every try: the internet itself (the run pauses and tries again), or only this site. */
  private async siteDown(err: string): Promise<never> {
    if (!(await internetWorks())) {
      throw new AppError('CONNECTION_FAILED', `Job sites do not load (${err}) and the internet does not answer either: check the connection / proxy / VPN`);
    }
    throw new AppError('SITE_DOWN', `The site does not load (${err}) after ${PAGE_TRIES} tries, while the internet works: press "Again" later.`);
  }

  /**
   * Chrome hardly runs a page whose window is minimized or covered (its app then never draws the form): the Auto bid
   * window is shown again and, when its page is not drawn, brought to the front.
   */
  private async keepDrawn(job: BidJob) {
    const tab = await chrome.tabs.get(job.tabId!).catch(() => null);
    if (!tab) return;
    await keepShown(tab.windowId);
    if (!tab.active) await chrome.tabs.update(tab.id!, { active: true }).catch(() => undefined);
    if (!(await isDrawn(tab.id!))) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  }

  /** Load the tab's page again (what failed before is forgotten; the page script is put in again). */
  private async reloadTab(job: BidJob) {
    const tabId = job.tabId!;
    this.net.clear(tabId);
    this.af.bidForget(tabId);
    await chrome.tabs.reload(tabId).catch(() => undefined);
    await sleep(1200);
    await this.waitTab(tabId);
  }

  /** The page check in every frame; the most useful answer wins (an iframe form beats its job page). */
  private async lookFrames(job: BidJob): Promise<{ frameId: number; info: PageInfo; url: string } | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const frames = await this.af.bidFrames(job.tabId!);
      let best: { frameId: number; info: PageInfo; url: string } | null = null;
      for (const f of frames) {
        const r = await this.af.bidCall<{ info: PageInfo; url: string }>(job.tabId!, f, { type: 'af-frame-page', title: job.title });
        if (!r?.info) continue;
        if (!best || kindRank(r.info) > kindRank(best.info) || (r.info.kind === best.info.kind && r.info.fields > best.info.fields)) best = { frameId: f, info: r.info, url: r.url };
      }
      if (best && best.info.kind !== 'unknown') return best;
      if (best && attempt === 2) return best;
      await sleep(2500); // still loading / rendering
    }
    return null;
  }

  /**
   * `shown`: the button's text as the page check read it (used in the log when the click navigates away and the
   * page can no longer answer; it once logged the inner action name: 'Clicked "manual"' for "Autofill with Resume").
   */
  private async act(job: BidJob, frameId: number, action: PageAction, shown?: string): Promise<{ done: boolean; label?: string; error?: string }> {
    this.lastAct.set(job.jobId, Date.now());
    const r = await this.af.bidCall<{ done: boolean; label?: string; error?: string }>(job.tabId!, frameId, { type: 'af-frame-act', action });
    job.lastProgressAt = Date.now();
    if (r === null) {
      // the page navigated away during the action (that is the normal result of most clicks)
      this.af.bidForget(job.tabId!);
      await this.waitTab(job.tabId!);
      return { done: true, label: shown || actName(action) };
    }
    return r;
  }

  /**
   * Cookie sheets in every frame of the tab (or only `only`), the top page first: the page around an embedded form has
   * its own (Playlist's TrustArc sheet lay over the Ashby form, 2026-12-07: Submit was pressed on the sheet, "the
   * form is still there"). A frame without one answers "nothing done".
   */
  private async clearCookies(job: BidJob, only?: number[]): Promise<void> {
    if (job.tabId === undefined) return;
    const frames = only ?? [...(await this.af.bidFrames(job.tabId).catch(() => [] as number[]))].sort((a, b) => a - b);
    for (const f of frames) {
      const r = await within(this.af.bidCall<{ done: boolean; label?: string }>(job.tabId, f, { type: 'af-frame-act', action: { act: 'cookies' } }), 8000).catch(() => null);
      if (r && r !== TIMED_OUT && r.done) this.note(job, `Cookie banner: pressed "${r.label || 'Accept'}".`);
    }
  }

  /** After clicking Apply: the form may have opened in a new tab or popup window. Follow it. */
  private async followNewTab(job: BidJob, before: number) {
    const old = job.tabId!;
    for (let i = 0; i < 10; i++) {
      const child = this.children.get(old);
      if (child !== undefined && child !== before) {
        this.children.delete(old);
        const run = this.run!;
        const tab = await chrome.tabs.get(child).catch(() => null);
        if (!tab) return;
        if (run.windowId !== undefined && tab.windowId !== run.windowId) {
          await chrome.tabs.move(child, { windowId: run.windowId, index: -1 }).catch(() => undefined);
        }
        await chrome.tabs.update(child, { active: true }).catch(() => undefined);
        job.tabId = child;
        await this.af.bidLink(child, this.linkOf(job));
        await chrome.tabs.remove(old).catch(() => undefined); // the job description tab is not needed any more
        this.note(job, 'The application opened in a new tab: following it.');
        await this.group(job);
        return;
      }
      await sleep(400);
    }
  }

  private linkOf(job: BidJob) {
    return { jobId: job.jobId, profileId: this.run!.profileId, title: job.title, company: job.company, profileName: this.run!.profileName };
  }

  private async account(job: BidJob) {
    const host = job.host!;
    return apiCall<{ email: string; password: string | null; account: { status: 'created' | 'verified' } | null }>(
      `/apply/account?profileId=${this.run!.profileId}&host=${encodeURIComponent(host)}`
    );
  }

  private async saveAccount(job: BidJob, status: 'created' | 'verified') {
    await apiCall('/apply/account', { method: 'PUT', body: { profileId: this.run!.profileId, host: job.host, status } }).catch(() => undefined);
  }

  /**
   * Before anything that sends an email: check once that Outlook shows the profile's mailbox, and
   * remember the mailbox as it is now (`prime`). Outlook logged out = a run problem (pauses the run).
   */
  private async readyMail(job: BidJob, prime: boolean) {
    await this.mailTask(job, async () => {
      if (!this.mailAccountChecked) {
        const acc = await this.mail.account();
        if (acc.login) throw new AppError('MAIL_LOGIN', `Outlook is not logged in: log into ${this.run!.email} in the pinned Outlook tab.`);
        if (acc.emails.length && !acc.emails.includes(this.run!.email)) {
          throw new AppError('MAIL_LOGIN', `Outlook shows ${acc.emails.join(', ')}, not ${this.run!.email}: log into the profile's mailbox.`);
        }
        this.mailAccountChecked = true;
      }
      // an email that already came for a job set aside stays new for it
      // started before Submit: what arrives after the press stays new (Submit does not wait for a slow Outlook)
      const before = job.submittedAt;
      if (prime) await this.mail.prime(this.parkedWaits(job.jobId), () => (job.submittedAt && job.submittedAt !== before ? job.submittedAt : undefined));
    });
    await chrome.tabs.update(job.tabId!, { active: true }).catch(() => undefined);
  }

  /**
   * Outlook work (reading it can take a while on a slow connection): the no-progress timer does not count it,
   * and starts fresh when it ends (a long read never counts as "no progress" right after).
   */
  private async mailTask<T>(job: BidJob, fn: () => Promise<T>): Promise<T> {
    this.mailBusy.set(job.jobId, (this.mailBusy.get(job.jobId) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const n = (this.mailBusy.get(job.jobId) ?? 1) - 1;
      if (n > 0) this.mailBusy.set(job.jobId, n);
      else this.mailBusy.delete(job.jobId);
      job.lastProgressAt = Date.now();
    }
  }

  /**
   * Wait here for this job's email (checked every 2 s). Outlook is ON SCREEN meanwhile: Chrome does not draw a hidden
   * tab, so Outlook showed a new email (and an opened one) only once its tab was clicked. The job's tab comes back
   * at the end (the code is typed there).
   */
  private async waitMailHere(job: BidJob, kind: 'link' | 'code', since: number, ms: number, codeLength?: number): Promise<{ link?: string; code?: string } | null> {
    try {
      return await this.mailTask(job, async () => {
        await this.mail.bringToFront(job.tabId).catch(() => undefined);
        const end = Date.now() + ms;
        for (;;) {
          this.guard(job);
          // the jobs set aside are looked for too: each email goes to the job it fits best (this one when unclear)
          const hits = await this.mail.check([{ jobId: job.jobId, host: job.host ?? '', company: job.company, kind, since, codeLength }, ...this.parkedWaits(job.jobId)], job.jobId);
          this.useHits(hits.filter((x) => x.jobId !== job.jobId));
          const h = hits.find((x) => x.jobId === job.jobId && (x.link || x.code));
          if (h) {
            this.note(job, `Email arrived ("${h.subject}").`);
            return { link: h.link, code: h.code };
          }
          if (Date.now() >= end) return null;
          await this.mail.waitChange(MAIL_POLL_MS); // sooner when Outlook shows a new email
        }
      });
    } finally {
      if (job.tabId !== undefined) await chrome.tabs.update(job.tabId, { active: true }).catch(() => undefined);
    }
  }

  /**
   * The site sent an email (link or code): wait here up to 1 min. Nothing yet: press "Resend" once and set
   * the job aside (it comes back between jobs). True = the email was used here, go on with the page.
   */
  private async emailStep(job: BidJob, frameId: number, kind: 'link' | 'code', text: string, since0?: number, codeLength?: number): Promise<boolean> {
    if (!job.submittedAt) this.step(job, 'email'); // after Submit it stays the Submit step
    const since = since0 ?? job.mailSince ?? (this.lastAct.get(job.jobId) ?? Date.now()) - 60_000;
    await this.readyMail(job, false);
    const s = await getSettings();
    this.note(job, `${text} Waiting here up to ${s.bid.resendMin} min…`);
    const got = await this.waitMailHere(job, kind, since, s.bid.resendMin * 60_000, codeLength);
    if (got) {
      await this.useMail(job, got);
      return true;
    }
    const r = await this.act(job, frameId, { act: 'resend' }).catch(() => ({ done: false }));
    if (r.done) this.note(job, 'No email in the first minute: pressed "Resend".');
    await this.park(job, kind, since, codeLength);
    return false;
  }

  /** Set the job aside until its email arrives (5 min after it was sent); the next job starts. */
  private async park(job: BidJob, kind: 'link' | 'code', since: number, codeLength?: number) {
    const s = await getSettings();
    const now = Date.now();
    const deadline = Math.max(since + s.bid.waitMin * 60_000, now + 60_000);
    job.wait = { kind, since: Math.min(since, now), deadline, resendAt: deadline, resent: true, codeLength };
    job.mailSince = undefined;
    closeStages(job, 'waiting');
    const until = new Date(deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    await this.setState(job, 'waiting', `Set aside until the email arrives (until ${until}); the next job starts.`);
  }

  /** Open the verification link in the job's own tab, or type the code. */
  private async useMail(job: BidJob, got: { link?: string; code?: string }) {
    job.wait = undefined;
    if (got.link) {
      this.note(job, 'Opening the verification link in this tab…');
      // (only a short fingerprint of it is kept: a refused link is never opened again)
      job.lastLink = linkKey(got.link);
      job.linkRefused = undefined;
      this.af.bidForget(job.tabId!);
      await chrome.tabs.update(job.tabId!, { url: got.link });
      await sleep(1500);
      await this.waitTab(job.tabId!);
      await this.saveAccount(job, 'verified');
      return;
    }
    if (got.code) {
      // after Submit the code box can sit on the form itself (Greenhouse): its frame is the one asking for it, found at
      // once (the full page check before typing took seconds and could even reload the page that asks for the code)
      let frameId = job.submittedAt ? (await this.submitStateOf(job))?.frameId : undefined;
      if (frameId === undefined) frameId = (await this.look(job))?.frameId;
      const r = frameId !== undefined ? await this.act(job, frameId, { act: 'code', code: got.code, submit: !!job.submittedAt }) : { done: false, error: 'the page did not load' };
      if (!r.done) throw new NeedsYou(`Type the verification code ${got.code} yourself (${r.error ?? 'no code box found'}).`);
      job.codeAt = Date.now(); // the site gets a moment to take it before "it still asks" counts
      job.lastCode = got.code;
      this.note(job, r.label && r.label !== 'code typed' ? `Verification code typed, pressed "${r.label}".` : 'Verification code typed.');
    }
  }

  private async work(job: BidJob): Promise<void> {
    const started = Date.now();
    const found = job.wait?.found;
    this.cfSeen.delete(job.jobId); // a new turn: Cloudflare's box is written in the line again
    job.boxWaited = undefined; // (and a sign-in page's own CAPTCHA box is waited for again)
    job.cfFillWaited = undefined;
    await this.setState(job, 'working', found ? 'Email arrived: continuing.' : 'Opening the job…');
    if (job.tabId !== undefined && !(await chrome.tabs.get(job.tabId).catch(() => null))) job.tabId = undefined;
    if (job.tabId === undefined) {
      const windowId = await this.bidWindow();
      const tab = await chrome.tabs.create({ windowId, url: (job.lostTab && job.lastUrl) || job.url, active: true });
      job.tabId = tab.id!;
      job.lostTab = false;
      // the empty first tab of a new bid window
      for (const t of await chrome.tabs.query({ windowId, url: 'about:blank' })) if (t.id !== tab.id) await chrome.tabs.remove(t.id!).catch(() => undefined);
    } else await chrome.tabs.update(job.tabId, { active: true }).catch(() => undefined);
    // a job page that loads slowly (the proxy: over a minute for ProShop on Rippling, 2026-12-07) is not "no progress":
    // up to 90 s for its loading and the page script, the no-progress timer quiet meanwhile
    const tabId = job.tabId;
    await this.alive(
      job,
      within(
        (async () => {
          await this.group(job);
          await this.waitTab(tabId);
          await this.af.bidLink(tabId, this.linkOf(job));
        })(),
        90_000
      )
    );
    if (found) {
      if (!job.submittedAt) this.step(job, 'email'); // after Submit it stays the Submit step
      await this.useMail(job, found);
    } else if (!job.stage || job.stage === 'resume') this.step(job, 'apply');
    try {
      await this.drive(job, started);
    } finally {
      job.activeMs = (job.activeMs ?? 0) + (Date.now() - started);
    }
  }

  /** Page by page until the form is filled (ready / needs you), or the job is set aside for its email. */
  private async drive(job: BidJob, started: number): Promise<void> {
    // Submit was pressed already (back from its email, or the run paused): never pressed again, only checked
    if (job.submittedAt) return this.confirmSubmit(job);
    if (job.submitOnly) {
      job.submitOnly = undefined;
      if ((await this.submitFrame(job)) !== null) return this.submitStep(job);
      this.note(job, 'No Submit button on the page its tab shows: going through the form again first.', 'warn');
    }
    let unknown = 0;
    let loadingSince = 0;
    let loadingReloads = 0;
    let lastKind = '';
    let sameKind = 0;
    for (let i = 0; i < MAX_ACTIONS; i++) {
      this.guard(job);
      if ((job.activeMs ?? 0) + (Date.now() - started) > MAX_ACTIVE_MS) {
        return this.finish(job, 'needs', `Took longer than ${MAX_ACTIVE_MS / 60_000} minutes: check this tab.`);
      }
      const pg = await this.look(job);
      this.guard(job);
      if (!pg) return this.finish(job, 'failed', 'The page did not load.');
      const { info, frameId } = pg;
      try {
        job.host = new URL(pg.url).hostname.toLowerCase();
      } catch {
        /* keep */
      }
      sameKind = info.kind === lastKind ? sameKind + 1 : 0;
      lastKind = info.kind;
      // the emailed code was just typed: the code page stays a few seconds while the site checks it
      const settling = info.kind === 'verify_code' && !!job.codeAt && Date.now() - job.codeAt < CODE_SETTLE_MS;
      // those seconds are not "the same page three times": counting them used up the whole allowance before the code
      // could be looked at, and the job stopped with "Stuck on the verify code page" instead of asking for a new code
      // (Marco Technologies on ADP, 2026-12-30: a wrong code was typed and no new one was ever waited for)
      if (settling) sameKind = 0;
      if (info.kind !== 'verify_code') job.codeAt = undefined;
      if (sameKind >= 3 && info.kind !== 'form' && info.kind !== 'unknown' && !settling) {
        return this.finish(job, 'needs', `Stuck on the ${info.kind.replace('_', ' ')} page${info.accountError ? ` (${info.accountError.replace('_', ' ')})` : ''}.`);
      }
      if (info.cookieBanner) {
        const ck = await this.act(job, frameId, { act: 'cookies' });
        // a consent page standing in front of the form (Jobvite's "Data Consent": choose the country, then the
        // "I Accept" it draws): what it leads to is read at once. The page was unknown before the click, and the
        // unknown branch would have reloaded it — which throws the consent away and shows the same page again
        // (Abrigo, 2026-12-30: "no form fields and no Apply button … buttons: Back, Powered by Jobvite")
        if (ck.done && info.kind === 'unknown') {
          this.note(job, `A consent page in front of the form: ${ck.label ?? 'accepted'}.`);
          await sleep(1500);
          lastKind = '';
          unknown = 0;
          continue;
        }
      }
      // the page around an embedded form has a cookie sheet of its own (Playlist's TrustArc sheet over the Ashby form)
      else if (frameId !== 0) await this.clearCookies(job, [0]);

      switch (info.kind) {
        case 'captcha': {
          // a full-page "are you human" check: once, a minute for a captcha helper (or the check passing by itself);
          // Cloudflare's check still there after 8 s is written in the job's line, on any site
          let cf = !!info.cloudflare;
          if (!job.captchaWaited) {
            job.captchaWaited = true;
            this.note(job, `A CAPTCHA / "are you human" check${cf ? " (Cloudflare's)" : ''}: waiting up to ${this.captchaMins()} min for it to be solved (a captcha helper, or you)…`);
            const w = this.captchaWatch(job);
            let url = pg.url;
            let still = true;
            while (still && Date.now() < w.end) {
              await sleep(3000);
              this.guard(job);
              job.lastProgressAt = Date.now();
              const p = await this.look(job);
              still = !p || p.info.kind === 'captcha';
              if (p?.info.kind === 'captcha') {
                cf = !!p.info.cloudflare;
                url = p.url;
              }
              if (still) await w.see(cf, url);
            }
            if (!still) {
              this.note(job, 'The check is passed: going on.');
              lastKind = '';
              sameKind = 0;
              break;
            }
          }
          return this.finish(
            job,
            'needs',
            cf
              ? `Cloudflare's "are you human" check was not passed: click its box in this tab, then press "Again".`
              : 'CAPTCHA / "are you human" check: solve it, then press "Again".'
          );
        }
        case 'submitted':
          return this.finish(job, 'skipped', 'The site says this application was already submitted.');
        case 'form': {
          // the account is still being created: the site asks for the name / phone before the application (UKG's
          // "Almost there! Please provide your name to set up your account", 2026-12-30). The same filling does it —
          // the boxes are the profile's own — but it belongs to the account step, and its CAPTCHA box is waited for
          // before anything is typed
          if (info.accountStep) {
            this.step(job, 'account');
            const box = await this.boxWait(job, pg);
            if (box === 'stuck') return this.finish(job, 'needs', this.boxStuck(job, 'account', !!info.cloudflare));
            if (box === 'passed') break;
          }
          // parts of the form's site did not load (then its upload / search fails, e.g. Greenhouse "…reading
          // 'uploadFile'"): a fresh page first, before anything is typed
          const broken = this.net.broken(job.tabId!, pg.url, 'site');
          if (broken.length && (job.pageReloads ?? 0) < MAX_PAGE_RELOADS && !laterStep(info)) {
            job.pageReloads = (job.pageReloads ?? 0) + 1;
            this.note(job, `Parts of the form's page did not load (${describeFails(broken)}): reloading it before filling (${job.pageReloads} of ${MAX_PAGE_RELOADS})…`, 'warn');
            await this.reloadTab(job);
            break;
          }
          if ((await this.fill(job, !!info.accountStep)) === 'again') break;
          return;
        }
        case 'choose_method': {
          this.step(job, 'apply');
          // Workday "Start Your Application": Autofill with Resume (info.label is the button it found)
          const r = await this.act(job, frameId, { act: 'manual' }, info.label);
          this.note(job, r.done ? `The site asks how to apply: clicked "${r.label}".` : (r.error ?? 'No "Autofill with Resume" button.'));
          break;
        }
        case 'choose_login': {
          // Google / Apple / LinkedIn / … / email: the profile's email account
          this.step(job, 'account');
          const r = await this.act(job, frameId, { act: 'email-way' }, info.label);
          this.note(job, r.done ? `The site offers several ways to sign in: clicked "${r.label}".` : (r.error ?? 'No "Sign in with email" button.'));
          if (!r.done) return this.finish(job, 'needs', 'The site offers sign-in ways (Google, Apple…) and no email one was found: choose email yourself, then press "Again".');
          break;
        }
        case 'job_list': {
          // the apply link went to the company's list of open jobs: this job's entry is opened (never another row's Apply)
          this.step(job, 'apply');
          if (info.listMiss || !info.label) {
            return this.finish(
              job,
              'needs',
              `The page lists the company's open jobs and "${job.title}" is not among them (closed, or on another page of the list): open it yourself, then press "Again".`
            );
          }
          const before = this.children.get(job.tabId!) ?? -1;
          const r = await this.act(job, frameId, { act: 'open-job', title: job.title }, info.label);
          if (!r.done) return this.finish(job, 'needs', r.error ?? `Could not open "${job.title}" in the list of jobs.`);
          this.note(job, `The page lists the company's open jobs: clicked "${r.label}"${info.listSame ? ` (${info.listSame + 1} jobs have this title: the first was taken)` : ''}.`);
          await this.followNewTab(job, before);
          break;
        }
        case 'job': {
          this.step(job, 'apply');
          const before = this.children.get(job.tabId!) ?? -1;
          const r = await this.act(job, frameId, { act: 'apply' });
          if (!r.done) return this.finish(job, 'needs', r.error ?? 'Could not find the Apply button.');
          this.note(job, `Clicked "${r.label}".`);
          await this.followNewTab(job, before);
          break;
        }
        case 'signup': {
          this.step(job, 'account');
          const acc = await this.account(job);
          // its own CAPTCHA box: waited for once before the form is sent
          const box = await this.boxWait(job, pg);
          if (box === 'stuck') return this.finish(job, 'needs', this.boxStuck(job, 'sign-up', !!info.cloudflare));
          if (box === 'passed') {
            lastKind = '';
            break;
          }
          if (info.accountError === 'exists') {
            await this.saveAccount(job, 'created');
            // we came here because the sign-in was refused: the account IS there, so its password is not ours
            if (job.signupAfterBadLogin && job.passwordReset) {
              return this.finish(
                job,
                'needs',
                `${job.host} wants the password of ${acc.email} reset (an administrator request), and it does not allow a new account with the same email. Press "Forgot Password" on the site, set the job-site password, then press "Again".`
              );
            }
            if (job.signupAfterBadLogin) {
              return this.finish(
                job,
                'needs',
                `An account with ${acc.email} exists on ${job.host}, but it does not take the profile's job-site password. Reset it on the site ("Forgot your password?") to the job-site password, then press "Again".`
              );
            }
            const r = await this.act(job, frameId, { act: 'to-signin' });
            this.note(job, r.done ? 'An account exists already: going to sign in.' : 'An account exists already.');
            if (!r.done) return this.finish(job, 'needs', 'The site says the account exists, and there is no "Sign in" link.');
            break;
          }
          // (not when the sign-in was just refused: that is why we are creating the account)
          if (acc.account && !job.signedUp && !job.signupAfterBadLogin) {
            const r = await this.act(job, frameId, { act: 'to-signin' });
            if (r.done) {
              this.note(job, 'An account on this site exists already: going to sign in.');
              break;
            }
          }
          if (job.signedUp) return this.finish(job, 'needs', 'Account creation did not go through (the site still shows the sign-up form). Check its message.');
          if (!acc.password) return this.finish(job, 'needs', 'This site needs an account: set the job-site password on the dashboard profile page.');
          await this.readyMail(job, true);
          const r = await this.act(job, frameId, { act: 'signup', email: acc.email, password: acc.password });
          if (!r.done) return this.finish(job, 'needs', r.error ?? 'Could not fill the sign-up form.');
          job.signedUp = true;
          job.mailSince = this.lastAct.get(job.jobId)! - 5_000;
          await this.saveAccount(job, 'created');
          this.note(job, `Account created with ${acc.email} on ${job.host}.`);
          break;
        }
        case 'signin': {
          this.step(job, 'account');
          const acc = await this.account(job);
          const box = await this.boxWait(job, pg);
          if (box === 'stuck') return this.finish(job, 'needs', this.boxStuck(job, 'sign-in', !!info.cloudflare));
          if (box === 'passed') {
            lastKind = '';
            break;
          }
          // the emailed verification link was refused (Workday "Invalid Token", Stryker 2026-12-07): no wrong
          // password, the sign-in goes on; if the site then wants the account verified, a NEWER email is used
          if (info.accountError === 'bad_link' && !job.linkRefused) {
            job.linkRefused = true;
            this.note(job, 'The site did not take the emailed verification link (it says "Invalid Token" or that the link expired): signing in; if it asks to verify the account first, a newer email is used.', 'warn');
          }
          if (info.accountError === 'unverified') {
            // "Verify your account before you sign in": the account was made in an earlier try and its email came
            // then. That email (already in the mailbox) is used first: its link opened here, then sign in again.
            if (!job.lookedBack) {
              job.lookedBack = true;
              this.step(job, 'email');
              await this.readyMail(job, false);
              this.note(job, 'The site wants the account verified first: looking for its verification email in the mailbox…');
              await this.mail.bringToFront(job.tabId).catch(() => undefined); // (a hidden Outlook tab is not drawn)
              const old = await this.alive(job, this.mailTask(job, () => this.mail.findRecent({ jobId: job.jobId, host: job.host ?? '', company: job.company, kind: 'link', since: Date.now() }))).catch(() => null);
              await chrome.tabs.update(job.tabId!, { active: true }).catch(() => undefined);
              // (never the link the site just refused: "Invalid Token" again)
              const refused = !!old?.link && job.linkRefused && job.lastLink === linkKey(old.link);
              if (old?.link && !refused) {
                this.note(job, `The verification email is in the mailbox ("${old.subject}"): opening its link, then signing in again.`);
                await this.useMail(job, old);
                break;
              }
              // none there (or only the refused one): ask for a new one at once (the page's "Resend Account
              // Verification"), then wait for it
              const r = await this.act(job, frameId, { act: 'resend' }).catch(() => ({ done: false }));
              if (r.done) {
                this.note(job, refused ? 'The newest verification email has the link the site refused: pressed "Resend" for a new one.' : 'No verification email in the mailbox: pressed "Resend" for a new one.');
                if (!(await this.emailStep(job, frameId, 'link', 'Waiting for the new verification email.', Date.now() - 5_000))) return;
                break;
              }
            }
            if (!(await this.emailStep(job, frameId, 'link', 'The site wants the email confirmed first.'))) return;
            break;
          }
          if (info.accountError === 'reset') {
            // "You need to reset your password due to an administrator request": the site locked this account's
            // password. Signing in again cannot work: make a new account instead (at once, no second sign-in try).
            if (!job.signedUp && !job.signupAfterBadLogin) {
              const r = await this.act(job, frameId, { act: 'to-signup' }, 'Create Account');
              if (r.done) {
                job.signupAfterBadLogin = true;
                job.passwordReset = true;
                this.note(job, `The site wants this account's password reset (an administrator request): creating a new account with ${acc.email} instead.`, 'warn');
                break;
              }
            }
            return this.finish(
              job,
              'needs',
              `${job.host} wants the password of ${acc.email} reset (an administrator request)` +
                (job.signupAfterBadLogin || job.signedUp ? ', and a new account could not be made.' : ', and the page has no "Create Account" link.') +
                ' Press "Forgot Password" on the site, set the job-site password, then press "Again".'
            );
          }
          if (info.accountError === 'bad_login' && (job.signinTries ?? 0) >= 1) {
            // "wrong email or password": maybe there is no account here at all (an earlier sign-up that did not go
            // through, while we remembered one). Create it once; if the site says it exists, the password is the problem.
            if (!job.signedUp && !job.signupAfterBadLogin) {
              const r = await this.act(job, frameId, { act: 'to-signup' }, 'Create Account');
              if (r.done) {
                job.signupAfterBadLogin = true;
                this.note(job, `The site refused the sign-in (maybe there is no account on ${job.host} yet): creating one with ${acc.email}.`, 'warn');
                break;
              }
            }
            return this.finish(
              job,
              'needs',
              job.signupAfterBadLogin || job.signedUp
                ? `Sign-in failed on ${job.host}, also after creating the account: check the job-site password (or reset it on the site).`
                : `Sign-in failed on ${job.host} and the page has no "Create Account" link: check the job-site password (or reset it on the site).`
            );
          }
          // no account here yet: create one (when the page has the link)
          if (!acc.account && !job.signedUp && !(job.signinTries ?? 0)) {
            const r = await this.act(job, frameId, { act: 'to-signup' });
            if (r.done) {
              this.note(job, 'No account on this site yet: creating one.');
              break;
            }
          }
          if (!acc.password) return this.finish(job, 'needs', 'This site asks to sign in: set the job-site password on the dashboard profile page.');
          job.signinTries = (job.signinTries ?? 0) + 1;
          if (job.signinTries > 3) return this.finish(job, 'needs', `Could not sign in on ${job.host}.`);
          const r = await this.act(job, frameId, { act: 'signin', email: acc.email, password: acc.password });
          this.note(job, r.done ? `Signed in with ${acc.email}.` : (r.error ?? 'Could not fill the sign-in form.'));
          if (!r.done) return this.finish(job, 'needs', r.error ?? 'Could not sign in.');
          break;
        }
        case 'email_sent':
          if (!(await this.emailStep(job, frameId, 'link', 'The site sent a verification email.'))) return;
          break;
        case 'verify_code': {
          if (settling) {
            await sleep(3000);
            break;
          }
          let since: number | undefined;
          let text = info.needsSend ? 'Verification code requested.' : 'The site sent a verification code.';
          if (job.codeAt) {
            // typed, and the page still asks for it after a while: refused (wrong / expired): a new code
            job.codeAt = undefined;
            job.codeTries = (job.codeTries ?? 0) + 1;
            if (job.codeTries >= MAX_CODE_TRIES) return this.finish(job, 'needs', 'The site did not take the emailed code: type the newest code from Outlook yourself, then press "Again".');
            await this.readyMail(job, true);
            const r = await this.act(job, frameId, { act: 'resend' }).catch(() => ({ done: false }));
            text = `The site did not take the code${job.lastCode ? ` "${job.lastCode}"` : ''} that was typed${r.done ? ': pressed "Resend" for a new one' : ''}. Waiting for a new email…`;
            since = Date.now() - 5_000;
          } else if (info.needsSend) {
            this.step(job, 'email');
            await this.readyMail(job, true);
            const r = await this.act(job, frameId, { act: 'send-code' });
            this.note(job, r.done ? `Clicked "${r.label}".` : 'No "Send code" button.');
            since = Date.now() - 5_000;
          }
          if (!(await this.emailStep(job, frameId, 'code', text, since, info.codeLength))) return;
          break;
        }
        case 'unknown':
        default: {
          if (info.closed) return this.finish(job, 'skipped', `The site says this job is closed or no longer there ("${info.title}").`);
          if (info.blocked) return this.finish(job, 'skipped', `The site does not take an application from this profile for this job (it says: "${info.blocked.slice(0, 200)}").`);
          if (info.loading) {
            // still drawing (blank / spinner): not a missing form yet. Waited for, then reloaded; never counted as a step
            i--;
            unknown = 0;
            if (!loadingSince) {
              loadingSince = Date.now();
              this.note(job, 'The page is still loading (blank or a spinner): waiting for its form…');
            }
            await this.keepDrawn(job);
            // Workday past step 1: waited for longer and never reloaded (a reload starts over at step 1)
            const later = laterStep(info);
            if (Date.now() - loadingSince < (later ? LOADING_WAIT_MS * 3 : LOADING_WAIT_MS)) {
              await sleep(2000);
              break;
            }
            if (later) {
              return this.finish(job, 'needs', `Workday did not draw step ${info.step! + 1} for ${(LOADING_WAIT_MS * 3) / 1000} s. Not reloaded (Workday would start the application over at step 1): check this tab.`);
            }
            if (loadingReloads < LOADING_RELOADS) {
              loadingReloads++;
              loadingSince = Date.now();
              this.note(job, `The page stayed blank for ${LOADING_WAIT_MS / 1000} s: reloading it (${loadingReloads} of ${LOADING_RELOADS})…`, 'warn');
              await this.reloadTab(job);
              break;
            }
            if (!(await internetWorks())) throw new AppError('CONNECTION_FAILED', 'The job page stays blank and the internet does not answer either: check the connection / proxy / VPN');
            return this.finish(job, 'needs', `The page never finished loading ("${info.title}": still blank after ${LOADING_RELOADS} reloads). The site or the proxy is slow: press "Again" later.`);
          }
          loadingSince = 0;
          unknown++;
          if (unknown >= 3) {
            // one fresh load before giving up (a half-drawn page shows neither a form nor an Apply button)
            if ((job.pageReloads ?? 0) < MAX_PAGE_RELOADS && !laterStep(info)) {
              job.pageReloads = (job.pageReloads ?? 0) + 1;
              unknown = 0;
              this.note(job, `No application form or Apply button on this page yet: reloading it (${job.pageReloads} of ${MAX_PAGE_RELOADS})…`, 'warn');
              await this.reloadTab(job);
              break;
            }
            return this.finish(job, 'needs', `Could not find the application form on this page ("${info.title}"): no form fields and no Apply button.${shownOn(info)} Check this tab.`);
          }
          await sleep(3000);
        }
      }
    }
    return this.finish(job, 'needs', 'Too many steps: check this tab.');
  }

  /**
   * Auto fill (every page, the Apply tab's engine), then the final check. 'again' = the page was reloaded
   * (the site's own upload failed because its page did not load fully): it is looked at and filled again.
   */
  /** `account` = the page is the last step of creating the account (the name / phone the site asks for before
   *  the application): the same filling, under the Account step and with its own words in the job's line. */
  private async fill(job: BidJob, account = false): Promise<'again' | void> {
    this.step(job, account ? 'account' : 'fill');
    this.note(
      job,
      account
        ? 'The account is not finished: the site asks for the name and phone first. Filling it and pressing "Create account", then the application form…'
        : 'Application form found: filling every page…'
    );
    if (job.signedUp || job.signinTries) await this.saveAccount(job, 'verified');
    // Outlook is read DURING the fill (not right before Submit): nothing is emailed for this job before Submit
    if ((await getSettings()).bid.autoSubmit && !this.primed.has(job.jobId)) {
      this.primed.set(
        job.jobId,
        this.readyMail(job, true).then(
          () => null,
          (e) => e
        )
      );
    }
    const out = await this.af.bidFill(job.tabId!);
    this.collect(job);
    // this job needs DeepSeek no more: the next job's resume is made now, while this one is submitted
    if (out.result === 'ready' || out.result === 'needs') void this.resumeAhead(job);
    if (out.result === 'stopped') throw new Stop();
    if (out.result === 'error') {
      const p = runProblem(out.code, out.message);
      if (p) throw new Paused(p);
      return this.finish(job, 'failed', out.message);
    }
    // the fill stopped on a step with Cloudflare's box (any site): the job waits for a person to click it, then
    // the page is filled again (its Next / Submit goes on). The box comes back on the next step and after a
    // reload too (UKG / Chimes, 2026-12-30: it was waited for once, the wait ended on a hiccup of its frame, and
    // the job then stopped with "click it, then press Again" although the person was clicking it): up to
    // CF_FILL_WAITS times per turn.
    if (out.result === 'needs' && (job.cfFillWaits ?? 0) < CF_FILL_WAITS) {
      const url = await within(this.cloudflareShown(job), STATE_LOOK_MS).catch(() => null);
      if (url && url !== TIMED_OUT) {
        job.cfFillWaits = (job.cfFillWaits ?? 0) + 1;
        job.cfFillWaited = true;
        this.note(job, "The form's page shows Cloudflare's box: waiting for it to be clicked (nothing is typed or submitted until it is passed)…");
        if (await this.waitCloudflare(job, url)) {
          this.note(job, "Cloudflare's box is passed: filling the page again…");
          return 'again';
        }
        return this.finish(job, 'needs', `Cloudflare's box was not passed: click it in this tab, then press "Again". (${out.message || 'The form stopped.'})`);
      }
    }
    // Workday past step 1: never reloaded (it would start over at step 1 and fill everything again, endlessly)
    const now = out.reload ? await this.lookFrames(job).catch(() => null) : null;
    if (out.reload && now && laterStep(now.info)) {
      return this.finish(job, 'needs', `${out.reload} Not reloaded: Workday would start the application over at step 1. Attach the file by hand, then press Submit / "Again".`);
    }
    if (out.reload && (job.pageReloads ?? 0) < MAX_PAGE_RELOADS) {
      job.pageReloads = (job.pageReloads ?? 0) + 1;
      this.note(job, `${out.reload} Reloading the page and filling it again (${job.pageReloads} of ${MAX_PAGE_RELOADS})…`, 'warn');
      await this.reloadTab(job);
      return 'again';
    }
    this.step(job, 'check');
    if (out.result === 'ready') {
      this.note(job, 'Final check: no required field is left, and this is the last page.');
      if ((await getSettings()).bid.autoSubmit) return this.submitStep(job);
      return this.finish(job, 'ready', `${out.message} Review the form and press Submit.`);
    }
    return this.finish(job, 'needs', out.message || 'Check this tab.');
  }

  // ---------------------------------------------------------------- Submit (setting "Submit by itself")

  /** "Submit" on ready jobs: each goes first in line and its turn only presses Submit on the page its tab shows. */
  private async submitLater(jobId?: string) {
    const run = this.run;
    if (!run) throw new AppError('NOT_FOUND', 'No Auto bid run.');
    const list = jobId ? [this.find(jobId)] : run.jobs.filter((j) => j.state === 'ready' && !j.applied);
    let n = 0;
    for (const j of list) {
      if ((j.state !== 'ready' && j.state !== 'needs' && j.state !== 'failed') || j.tabId === undefined) continue;
      j.submitOnly = true;
      j.submittedAt = undefined;
      j.front = true;
      j.reason = undefined;
      j.finishedAt = undefined;
      if (j.stages) delete j.stages.submit;
      this.dropped.delete(j.jobId);
      await this.setState(j, 'queued', "Submit: next in line (Submit is pressed on the page its tab shows, then the site's answer is checked).", 'info', true);
      n++;
    }
    if (!n) throw new AppError('VALIDATION', jobId ? 'This job has no open tab with its form.' : 'No ready job with an open tab.');
    run.status = 'running';
    run.problem = null;
    this.startTimer();
    void this.tick();
    return { queued: n };
  }

  /** The frame with the application's Submit button (the one with the most form fields); null = none. */
  private async submitFrame(job: BidJob): Promise<number | null> {
    await this.waitTab(job.tabId!);
    let best: { frameId: number; fields: number } | null = null;
    for (const f of await this.af.bidFrames(job.tabId!)) {
      const r = await this.af.bidCall<{ found: boolean }>(job.tabId!, f, { type: 'af-frame-submit', dry: true });
      if (!r?.found) continue;
      const pg = await this.af.bidCall<{ info: PageInfo }>(job.tabId!, f, { type: 'af-frame-page' });
      const fields = pg?.info.fields ?? 0;
      if (!best || fields > best.fields) best = { frameId: f, fields };
    }
    return best?.frameId ?? null;
  }

  /** What the page says now, after Submit (every frame; the most telling answer wins). */
  private async submitStateOf(job: BidJob): Promise<{ frameId: number; state: SubmitState; url: string } | null> {
    if (job.tabId === undefined) return null;
    await this.waitTab(job.tabId);
    let best: { frameId: number; state: SubmitState; url: string } | null = null;
    for (const f of await this.af.bidFrames(job.tabId)) {
      const r = await this.af.bidCall<{ state: SubmitState; url: string }>(job.tabId, f, { type: 'af-frame-submit-state' });
      if (!r?.state) continue;
      if (!best || SUBMIT_RANK[r.state.kind] > SUBMIT_RANK[best.state.kind]) best = { frameId: f, state: r.state, url: r.url };
    }
    return best;
  }

  /**
   * The form is filled and its Submit button is there: press it ONCE (the mailbox is read first, so a code the site
   * emails after Submit counts as new), then check the site's answer.
   */
  private async submitStep(job: BidJob): Promise<void> {
    this.step(job, 'submit');
    const frameId = await this.submitFrame(job);
    if (frameId === null) {
      return this.finish(job, 'needs', 'Filled, but the Submit button was not found: press Submit yourself (the job is marked applied when the site says "thank you").');
    }
    // the form must still show its answers: Chrome may reload or put to sleep a tab that waited (Afresh, 2026-12-07:
    // Submit was pressed on an emptied form). An emptied form is filled again first (once per job), then Submit.
    if (!job.formRefilled) {
      const kept = await within(this.af.bidFormLost(job.tabId!), STATE_LOOK_MS * 2).catch(() => null);
      if (kept && kept !== TIMED_OUT && kept.lost) {
        job.formRefilled = true;
        this.note(job, `The form does not show its answers any more (${kept.empty} of ${kept.of} empty: the page was reloaded while it waited): filling it again before Submit…`, 'warn');
        if ((await this.fill(job)) === 'again') return this.drive(job, Date.now());
        return;
      }
    }
    const pre = await this.submitStateOf(job);
    // a message already on the page before Submit is not the site's answer to it
    job.preSubmitErrors = pre?.state.kind === 'errors' ? pre.state.text : undefined;
    // a CAPTCHA on the form (the user's decision, 2026-12-07): a captcha helper extension (or you) may solve it, so
    // it gets up to a minute, then Submit is pressed ONCE whatever it shows; any error or CAPTCHA after that = Needs you
    if (pre?.state.captcha || pre?.state.kind === 'captcha') {
      job.captchaTry = true;
      let st = pre.state;
      if (st.kind === 'captcha') {
        this.note(job, `The form has a CAPTCHA: waiting up to ${this.captchaMins()} min for it to be solved (a captcha helper, or you), then Submit is pressed once.`);
        // (Cloudflare's box still there after 8 s is written in the job's line)
        const w = this.captchaWatch(job);
        let url = pre.url;
        while (st.kind === 'captcha' && Date.now() < w.end) {
          await sleep(2000);
          this.guard(job);
          job.lastProgressAt = Date.now();
          const got = await within(this.submitStateOf(job), STATE_LOOK_MS).then((x) => (x === TIMED_OUT ? null : x));
          if (got) {
            st = got.state;
            url = got.url;
          }
          if (st.kind === 'captcha') await w.see(!!st.cloudflare, url);
        }
        this.note(job, st.kind === 'captcha' ? 'The CAPTCHA does not show as solved: pressing Submit once anyway.' : 'The CAPTCHA is solved: pressing Submit.');
      } else this.note(job, 'The form has a CAPTCHA, already solved: pressing Submit once.');
    }
    // Outlook was read during the fill (else now)
    const early = this.primed.get(job.jobId) ?? this.readyMail(job, true).then(() => null, (e) => e);
    this.primed.delete(job.jobId);
    // a slow Outlook does not hold Submit up: its reading goes on (emails are told apart by their arrival time)
    const err = await within(early, PRIME_WAIT_MS);
    if (err === TIMED_OUT) this.note(job, 'Outlook is still being read: pressing Submit meanwhile.');
    else if (err) this.note(job, `Outlook could not be read (${toErrorInfo(err).message}): if the site emails a code, the run pauses for it.`, 'warn');
    this.guard(job);
    // a file still uploading (the resume): Submit waits for it (up to 90 s), else the site gets the form without it
    job.lastProgressAt = Date.now();
    if (await this.af.bidWaitUploads(job.tabId!, 90_000)) this.note(job, 'The upload finished: pressing Submit now.');
    this.guard(job);
    // the site may DROP a file it took (Dayforce showed "Import Resume" empty again with "'Resume' is required."
    // a while after the import): checked here, and attached once more, so nothing is sent without the resume
    if (await this.af.bidKeepUploads(job.tabId!).catch(() => false)) {
      this.note(job, 'The site had dropped the attached file: it was attached again before Submit.', 'warn');
      job.lastProgressAt = Date.now();
      await this.af.bidWaitUploads(job.tabId!, 90_000).catch(() => false);
    }
    this.guard(job);
    // a cookie sheet in any frame covers the Submit button (a real click lands on the sheet): accepted first
    await this.clearCookies(job);
    this.guard(job);
    job.submittedAt = Date.now();
    this.lastAct.set(job.jobId, job.submittedAt);
    this.note(job, 'Pressing Submit…');
    const r = await this.af.bidCall<{ clicked: boolean; label?: string; error?: string }>(job.tabId!, frameId, { type: 'af-frame-submit' });
    job.lastProgressAt = Date.now();
    if (r === null) {
      // the page went away at once: a normal result of a submit
      this.af.bidForget(job.tabId!);
      this.note(job, "Pressed Submit: the site is loading its answer…");
    } else if (!r.clicked) {
      job.submittedAt = undefined;
      return this.finish(job, 'needs', `${r.error ?? 'Could not press Submit.'} Press Submit yourself.`);
    } else this.note(job, `Pressed "${r.label}": checking the site's answer…`);
    return this.confirmSubmit(job);
  }

  /**
   * After Submit: wait for the site's answer. "Thank you / application submitted" = Applied ✓ (marked on the
   * server). A code by email: read in Outlook, typed, sent (or the job is set aside until it comes). Errors,
   * CAPTCHA or no answer in 90 s: Needs you with the reason (the job is never submitted twice by itself).
   */
  private async confirmSubmit(job: BidJob): Promise<void> {
    this.step(job, 'submit');
    let end = Date.now() + SUBMIT_WAIT_MS;
    let since = (job.submittedAt ?? Date.now()) - 30_000;
    const pressedAt = Date.now();
    /** Since when the site had its chance to answer: Submit pressed, or Cloudflare's box just passed (it sends then). */
    let quietSince = pressedAt;
    let pressedAgain = false;
    let silentSince = 0;
    /** A CAPTCHA after Submit (Cloudflare's box, or an image one), and whether it showed at the last look. */
    let cf: ReturnType<BidRunner['captchaWatch']> | null = null;
    let cfShown = false;
    /** Whether that CAPTCHA was Cloudflare's (for the job's line), and whether it has been solved since. */
    let captchaWasCf = false;
    let captchaDone = false;
    let loadingSaid = false;
    /** When the account the site asked for after Submit was made (it shows the same page a moment longer). */
    let accountAt = 0;
    for (;;) {
      this.guard(job);
      job.lastProgressAt = Date.now(); // this step has its own limit
      const look = await within(this.submitStateOf(job), STATE_LOOK_MS);
      job.lastProgressAt = Date.now();
      if (look === TIMED_OUT) {
        // the page does not answer (frozen, or a dialog box of the site is open)
        silentSince ||= Date.now();
        if (Date.now() - silentSince > 30_000) {
          return this.finish(job, 'needs', 'After Submit the page stopped answering (a dialog box of the site may be open): check this tab, or "Mark applied" if it was sent.');
        }
        continue;
      }
      silentSince = 0;
      const got = look;
      const st = got?.state;
      // The CAPTCHA went away (solved, or Cloudflare's box passed): the site sends the application now and its
      // answer gets its full time again. A form still standing after that is submitted ONE more time — sites that
      // ask for a CAPTCHA after Submit want the press repeated once it is solved.
      if (cfShown && st && st.kind !== 'captcha') {
        cfShown = false;
        captchaDone = true;
        quietSince = Date.now();
        end = Math.max(end, Date.now() + SUBMIT_WAIT_MS);
        this.note(job, `${captchaWasCf ? "Cloudflare's box is passed" : 'The CAPTCHA is solved'}: waiting for the site's answer…`);
      }
      // one more press: never on a form whose CAPTCHA is still unsolved (that press would be wasted), always once
      // after a solved one
      const mayPressAgain = !pressedAgain && (!job.captchaTry || captchaDone);
      // the site did not react at all (same form, no message, nothing loading): the press did not reach it
      // (a form with a CAPTCHA: pressed once only; no reaction means the site did not take it)
      if (job.captchaTry && !mayPressAgain && st?.kind === 'form' && st.submitThere && Date.now() - quietSince > NO_REACTION_MS * 2) {
        return this.finish(
          job,
          'needs',
          captchaDone
            ? 'The CAPTCHA was solved and Submit was pressed again, and the site still shows the form: press Submit yourself (or "Mark applied" if it went through).'
            : 'Submit was pressed once with the CAPTCHA, and the site did not react: solve the CAPTCHA, press Submit yourself (or "Mark applied" if it went through).'
        );
      }
      if (st?.kind === 'form' && st.submitThere && !st.loading && mayPressAgain && Date.now() - quietSince > NO_REACTION_MS) {
        pressedAgain = true;
        this.note(
          job,
          captchaDone ? 'The CAPTCHA is solved and the form is still there: pressing Submit again…' : 'The site did not react to Submit (the form is unchanged, no message): pressing it again…',
          'warn'
        );
        await this.clearCookies(job);
        // (Submit is pressed in several ways until the page reacts, so this can take ~15 s)
        const r = await within(this.af.bidCall<{ clicked: boolean; label?: string }>(job.tabId!, got!.frameId, { type: 'af-frame-submit' }), 30_000);
        if (r === null) this.af.bidForget(job.tabId!);
        end = Math.min(end, Date.now() + AFTER_REPRESS_MS);
        continue;
      }
      switch (st?.kind) {
        case 'confirmed':
          return this.confirmed(job, st.text ?? '', !!st.already);
        case 'code': {
          // the code was just typed and Submit pressed: its boxes stay while the site checks it (unless it already
          // says the code is wrong)
          // (the "Incorrect security code" line of the code before may still show for a moment after a new one is typed)
          if (job.codeAt && Date.now() - job.codeAt < (st.refused ? CODE_REFUSED_MS : CODE_SETTLE_MS)) break;
          let text = 'After Submit the site asks for the code it emailed.';
          if (job.codeAt) {
            // typed, and the site refused it (wrong / expired), or still asks for it
            job.codeAt = undefined;
            job.codeTries = (job.codeTries ?? 0) + 1;
            const says = st.refused && st.text ? ` (it says: "${st.text.slice(0, 140)}")` : '';
            if (job.codeTries >= MAX_CODE_TRIES) {
              return this.finish(job, 'needs', `The site did not take the emailed code${says}: type the newest code from Outlook ("Security code for your application to ${job.company}") and press Submit yourself (or "Mark applied" if it went through).`);
            }
            // the site may have sent this job a NEWER code already (Submit pressed twice, an earlier Resend): the newest
            // unused code of THIS company since Submit is typed first (the one typed is never used again). Outlook is
            // not "primed" here any more: that marked such a newer code as old and threw it away.
            const newer = await this.waitMailHere(job, 'code', (job.submittedAt ?? Date.now()) - 30_000, NEWER_CODE_LOOK_MS, st.codeLength);
            if (newer?.code) {
              this.note(job, `The site did not take the code${says}: typing the newer code from Outlook.`, 'warn');
              await this.useMail(job, newer);
              end = Date.now() + SUBMIT_WAIT_MS;
              continue;
            }
            const r = await this.act(job, got!.frameId, { act: 'resend' }).catch(() => ({ done: false }));
            text = `The site did not take the code${says}${r.done ? ': pressed "Resend" for a new one' : ''}.`;
            since = Date.now() - 5_000;
          }
          if (!(await this.emailStep(job, got!.frameId, 'code', text, since, st.codeLength))) return;
          end = Date.now() + SUBMIT_WAIT_MS;
          continue;
        }
        case 'email':
          if (!(await this.emailStep(job, got!.frameId, 'link', 'After Submit the site asks to confirm the email address.', since))) return;
          end = Date.now() + SUBMIT_WAIT_MS;
          continue;
        case 'account': {
          // Workday after a guest Submit: "One more step! Your application is not complete! You must create a new password
          // below to complete your application." (Pitney Bowes, 2026-12-07): the account is made with the profile's
          // job-site password (its email is filled in already), then the site's answer is read again
          if (job.accountAfterSubmit) {
            // the site takes a moment to make it (the same page for a few seconds after "Create Account")
            if (accountAt && Date.now() - accountAt < ACCOUNT_SETTLE_MS) {
              await sleep(1500);
              continue;
            }
            return this.finish(job, 'needs', `After Submit the site asks for a password to complete the application, and creating it did not go through${st.text ? ` (it says: "${st.text.slice(0, 140)}")` : ''}: check this tab.`);
          }
          job.accountAfterSubmit = true;
          this.step(job, 'account');
          const acc = await this.account(job);
          if (!acc.password) {
            return this.finish(job, 'needs', 'After Submit the site asks for a password to complete the application: set the job-site password on the dashboard profile page, then create it in this tab.');
          }
          this.note(job, 'After Submit the site asks for an account to complete the application: creating it with the job-site password…');
          await this.readyMail(job, true);
          const r = await this.act(job, got!.frameId, { act: 'signup', email: acc.email, password: acc.password });
          if (!r.done) return this.finish(job, 'needs', `After Submit the site asks for a password to complete the application: ${r.error ?? 'its form could not be filled'}.`);
          job.signedUp = true;
          accountAt = Date.now();
          await this.saveAccount(job, 'created');
          this.note(job, `Account created with ${acc.email} on ${job.host}: checking the site's answer…`);
          this.step(job, 'submit');
          since = Date.now() - 5_000;
          quietSince = Date.now();
          end = Date.now() + SUBMIT_WAIT_MS;
          continue;
        }
        case 'captcha':
          // (a solved reCAPTCHA box is drawn again empty for a moment while the page answers: a few seconds first)
          if (job.captchaTry && Date.now() - pressedAt < 6000) {
            await sleep(1500);
            continue;
          }
          // An image CAPTCHA the site asks for after Submit ("Select every animal that is swimming", with a captcha
          // helper working on it): it gets the same wait as one on the form, instead of stopping the job at once
          // (the user's request, 2026-12-29). When it goes away, the site's answer is waited for, and a form still
          // standing there is submitted once more (see "the CAPTCHA is gone" below).
          if (!st.cloudflare) {
            if (!cf) {
              cf = this.captchaWatch(job);
              captchaWasCf = false;
              this.note(job, `After Submit the site shows a CAPTCHA: waiting up to ${this.captchaMins()} min for it to be solved (a captcha helper, or you)…`);
            }
            cfShown = true;
            if (Date.now() < cf.end) {
              await sleep(2000);
              continue;
            }
          }
          // Cloudflare's box (Rippling shows it after Apply): it often passes by itself; still there after 8 s, it is
          // written in the job's line and the wait is given for the click; the site then sends by itself
          if (st.cloudflare) {
            if (!cf) {
              cf = this.captchaWatch(job);
              captchaWasCf = true;
              this.note(job, "After Submit the site shows Cloudflare's box: waiting for it to pass…");
            }
            cfShown = true;
            if (Date.now() < cf.end) {
              await cf.see(true, got!.url);
              await sleep(1500);
              continue;
            }
            return this.finish(
              job,
              'needs',
              `Cloudflare's box was not passed: click it in this tab (press Submit again if the site asks). The job is marked applied when the site says "thank you", or press "Mark applied".`
            );
          }
          return this.finish(
            job,
            'needs',
            job.captchaTry
              ? `Submit was pressed once with the CAPTCHA, and the site still asks for it${st.text ? ` (it says: "${st.text.slice(0, 140)}")` : ''}: solve it and press Submit yourself. The job is marked applied when the site says "thank you", or press "Mark applied".`
              : 'After Submit the site shows a CAPTCHA: solve it (press Submit again if it asks). The job is marked applied when the site says "thank you", or press "Mark applied".'
          );
        case 'errors':
          // the site refuses an application from this person (Ashby: "We couldn't submit your application. No need to
          // apply to every role…"): nothing to fix, no second Submit
          if (st.blocked) return this.finish(job, 'skipped', `The site did not take the application: it takes one per person (it says: "${(st.text ?? '').slice(0, 200)}").`);
          // the same message the page showed BEFORE Submit (a note left on it): not the site's answer yet, it gets 20 s
          if (job.preSubmitErrors && st.text === job.preSubmitErrors && Date.now() - pressedAt < 20_000) {
            await sleep(1500);
            continue;
          }
          // the site points at questions (a location typed but not picked, a box it emptied): filled once more, then Submit
          // (with a CAPTCHA: stop at the first error, the user's decision; a second Submit needs a new CAPTCHA anyway)
          if (st.fields?.length && !(job.submitFixes ?? 0) && !job.captchaTry) {
            job.submitFixes = 1;
            job.submittedAt = undefined;
            this.note(job, `Submit did not go through: ${st.text} Filling ${st.fields.length > 1 ? 'them' : 'it'} again, then Submit once more…`, 'warn');
            if ((await this.fill(job)) === 'again') return this.drive(job, Date.now());
            return;
          }
          return this.finish(job, 'needs', `Submit did not go through. The site says: ${st.text}`);
      }
      if (Date.now() > end) {
        // the page is still loading the site's answer (a blank page or a spinner: Payscale's Ashby page behind the slow
        // proxy answered after 3 min, 2026-12-07; Workable's "Submitting…" button): waited for, up to SUBMIT_LOADING_MS
        if ((st?.kind === 'other' || st?.kind === 'form') && st.loading && Date.now() - pressedAt < SUBMIT_LOADING_MS) {
          if (!loadingSaid) {
            loadingSaid = true;
            this.note(job, 'The site is still loading its answer (a slow connection): waiting longer for it…');
          }
          await sleep(1500);
          continue;
        }
        const why =
          st?.kind === 'form'
            ? 'Pressed Submit, but the form is still there and the site shows no message.'
            : 'Pressed Submit, but the site did not show a "thank you / application submitted" message.';
        return this.finish(job, 'needs', `${why} Check this tab: press Submit yourself, or "Mark applied" if it was sent.`);
      }
      await sleep(1500);
    }
  }

  /**
   * The next job in line gets its resume made NOW (the job before it needs DeepSeek no more: it is being
   * submitted). DeepSeek still makes one answer at a time; its turn then starts with the resume ready.
   */
  private async resumeAhead(after: BidJob): Promise<void> {
    const run = this.run;
    if (!run || run.status !== 'running') return;
    const queued = run.jobs.filter((j) => j.state === 'queued' && j !== after);
    const next = queued.find((j) => j.front) ?? queued[0];
    if (!next || next.readyResumeId || next.taskId) return;
    try {
      const r = await apiCall<QueueResult>('/tasks', { body: { profileId: run.profileId, jobIds: [next.jobId], batchId: `bid-${run.id}` } });
      const id = r.created[0]?.id ?? r.duplicates[0]?.taskId ?? r.skipped?.[0]?.taskId;
      if (!id || next.taskId || next.state !== 'queued') return;
      next.taskId = id;
      this.deps.kick();
      if (r.created[0]) this.note(next, 'Resume being made ahead (while the job before it is submitted).');
    } catch {
      /* its turn queues it as before */
    }
  }

  /** The site confirmed: marked applied on the server. */
  /** `already`: the site says it had this application already (received before, e.g. the same posting saved twice). */
  private async confirmed(job: BidJob, text: string, already = false) {
    await apiCall('/applications', { body: { jobId: job.jobId, profileId: this.run!.profileId, status: 'applied', resumeVersionId: job.resumeVersionId ?? null } });
    job.applied = true;
    this.note(
      job,
      already
        ? 'The site says it already has this application (received before): marked applied on the server ✓'
        : 'The site confirms the application: marked applied on the server ✓'
    );
    const words = text.replace(/\s+/g, ' ').trim().slice(0, 160);
    await this.finish(job, 'applied', `${already ? 'Applied ✓ (the site already had this application)' : 'Submitted ✓'}${words ? ` The site says: "${words}"` : ''}`);
  }

  /** Copy the fill engine's form report and new log lines into the job. */
  private collect(job: BidJob) {
    if (job.tabId === undefined) return;
    const r = this.af.bidReport(job.tabId);
    if (r.fields.length) job.fields = r.fields;
    const since = job.engineLogAt ?? 0;
    const fresh = r.log.filter((l) => l.at > since && !l.text.startsWith('Auto bid: '));
    if (!fresh.length) return;
    const stage = job.stage === 'check' ? 'fill' : job.stage;
    job.log = [...job.log, ...fresh.map((l) => ({ at: l.at, text: l.text, stage }))].sort((a, b) => a.at - b.at).slice(-LOG_MAX);
    job.engineLogAt = fresh[fresh.length - 1]!.at;
  }
}
