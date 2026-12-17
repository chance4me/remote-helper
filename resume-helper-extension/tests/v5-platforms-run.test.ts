/**
 * V5-163 The runner after Submit (bid-runner.ts, confirmSubmit) on the 8 platforms' cases, 2026-12-07:
 * - Ashby's "We couldn't submit your application" (Assured): Skipped with the site's words, no second Submit;
 * - a site still loading its answer after 90 s (Payscale's blank page, Workable's "Submitting…"): waited for (up to
 *   4 min), then Applied when the thank-you comes;
 * - a busy Submit button that still counts as there (Rippling's "Apply" with its spinner): never pressed again;
 * - Workday's "You must create a new password below to complete your application" (Pitney Bowes): the account is
 *   made with the job-site password, then the thank-you = Applied.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubmitState } from '../src/autofill/page-kind';
import type { BidJob, BidRun } from '../src/bid/plan';

const URL0 = 'https://jobs.ashbyhq.com/assured/123/application';
const store: Record<string, unknown> = {};
const posted: string[] = [];
const acts: Array<Record<string, unknown>> = [];
let submits = 0;
const on = { addListener: () => undefined };

vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (k: string | string[]) => (Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] }),
      set: async (o: Record<string, unknown>) => void Object.assign(store, o),
      remove: async (k: string) => void delete store[k]
    }
  },
  tabs: {
    onCreated: on,
    onRemoved: on,
    onUpdated: on,
    query: async () => [{ id: 7, url: URL0 }],
    get: async (id: number) => ({ id, windowId: 3, status: 'complete', url: URL0 }),
    update: async (id: number) => ({ id, windowId: 3 }),
    remove: async () => undefined,
    group: async () => 1,
    captureVisibleTab: async () => {
      throw new Error('no screen in tests');
    }
  },
  tabGroups: { get: async () => null, update: async () => undefined },
  windows: { get: async (id: number) => ({ id, state: 'normal' }), update: async () => undefined },
  runtime: { onStartup: on, onMessage: on, getURL: (p: string) => p },
  alarms: { onAlarm: on, create: () => undefined, clear: async () => true },
  notifications: { create: () => undefined, clear: async () => undefined, onClicked: on }
});
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
vi.stubGlobal('fetch', async (url: string) => {
  const u = new URL(url);
  posted.push(u.pathname);
  if (u.pathname === '/api/applications') return json({ application: { id: 'a1' } }, 201);
  return json({ error: { code: 'NOT_FOUND', message: 'no route' } }, 404);
});

vi.useFakeTimers();
const { BidRunner } = await import('../src/bid/bid-runner');

/** What the page says at each look after Submit. */
let page: SubmitState;
const THANKS: SubmitState = { kind: 'confirmed', text: 'Thank you for applying!', submitThere: false };
const af = {
  bidLog: () => undefined,
  bidStop: () => undefined,
  bidForget: () => undefined,
  bidLink: async () => undefined,
  bidActivity: () => null,
  bidReport: () => ({ fields: [], log: [] }),
  bidSnapshot: async () => [],
  bidFrames: async () => [0],
  bidCall: async (_tab: number, _frame: number, msg: { type: string; action?: Record<string, unknown> }) => {
    if (msg.type === 'af-frame-submit-state') return { state: page, url: URL0 };
    if (msg.type === 'af-frame-submit') {
      submits++;
      return { clicked: true, label: 'Submit Application' };
    }
    if (msg.type === 'af-frame-act') {
      acts.push(msg.action!);
      return msg.action!.act === 'signup' ? { done: true, label: 'Create Account' } : { done: false };
    }
    return null;
  }
};
type Inside = {
  ticking: boolean;
  confirmSubmit(j: BidJob): Promise<void>;
  account(j: BidJob): Promise<{ email: string; password: string | null; account: null }>;
  readyMail(j: BidJob, prime: boolean): Promise<void>;
};

async function make(host = 'jobs.ashbyhq.com') {
  const job: BidJob = { jobId: 'j1', title: 'Account Executive', company: 'Assured', url: 'https://jobright.ai/jobs/info/1', state: 'needs', note: '', updatedAt: 0, log: [], tabId: 7 };
  store.bidRun = { id: 'r', profileId: 'p', profileName: 'Pat', email: 'pat@outlook.com', createdAt: 0, status: 'done', message: '', groups: {}, jobs: [job] } satisfies BidRun;
  const b = new BidRunner(af as never, { kick: () => undefined, runnerStatus: async () => ({ enabled: true, phase: 'idle', deepseek: 'ok' }) as never, agentOn: async () => false });
  const line = (await b.agentView())!;
  const inside = b as unknown as Inside;
  inside.ticking = true;
  inside.account = async () => ({ email: 'pat@outlook.com', password: 'Job-site#Pass1', account: null });
  inside.readyMail = async () => undefined;
  line.status = 'running';
  const j = line.jobs[0]!;
  j.state = 'working';
  j.host = host;
  j.submittedAt = Date.now();
  return { inside, job: j };
}

async function until(p: Promise<unknown>, maxMs = 400_000) {
  let over = false;
  p.then(
    () => (over = true),
    () => (over = true)
  );
  for (let t = 0; t < maxMs && !over; t += 500) await vi.advanceTimersByTimeAsync(500);
  await p;
}

const texts = (j: BidJob) => j.log.map((l) => l.text);

beforeEach(() => {
  vi.setSystemTime(new Date(2026, 11, 7, 20, 0));
  for (const k of Object.keys(store)) delete store[k];
  store.settings = { serverUrl: 'http://srv', token: 'tok' };
  posted.length = 0;
  acts.length = 0;
  submits = 0;
});

describe('V5-163 after Submit on the 8 platforms', () => {
  it("Assured: the site refuses (one application per person): Skipped with its words, no second Submit", async () => {
    const { inside, job } = await make();
    page = { kind: 'errors', blocked: true, submitThere: false, text: "We couldn't submit your application No need to apply to every role, we have got you covered." };
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('skipped');
    expect(job.reason).toMatch(/^The site did not take the application: it takes one per person \(it says: "We couldn't submit your application/);
    expect(submits).toBe(0);
    expect(posted).not.toContain('/api/applications');
  });

  it('Payscale / Workable: still loading after 90 s: waited for, then Applied', async () => {
    const { inside, job } = await make();
    const t0 = Date.now();
    page = { kind: 'other', loading: true, submitThere: false };
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(150_000);
    expect(job.state).toBe('working');
    expect(texts(job)).toContain('The site is still loading its answer (a slow connection): waiting longer for it…');
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(Date.now() - t0).toBeGreaterThan(150_000);
    expect(posted).toContain('/api/applications');
  });

  it('still loading after 4 min: Needs you (as before, only later)', async () => {
    const { inside, job } = await make();
    const t0 = Date.now();
    page = { kind: 'other', loading: true, submitThere: false };
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('needs');
    expect(job.finishedAt! - t0).toBeGreaterThanOrEqual(4 * 60_000);
    expect(job.reason).toMatch(/did not show a "thank you \/ application submitted" message/);
  });

  it('Rippling: a busy Apply that still shows is never pressed again; the thank-you = Applied', async () => {
    const { inside, job } = await make('ats.rippling.com');
    page = { kind: 'form', loading: true, submitThere: true };
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(submits).toBe(0);
    expect(texts(job).some((t) => /did not react to Submit/.test(t))).toBe(false);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
  });

  it('an unchanged form that is NOT busy is pressed again once (as before)', async () => {
    const { inside, job } = await make();
    page = { kind: 'form', submitThere: true };
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(submits).toBe(1);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
  });

  it('Pitney Bowes: "create a new password below to complete your application": the account is made, then Applied', async () => {
    const { inside, job } = await make('pitneybowes.wd1.myworkdayjobs.com');
    page = { kind: 'account', submitThere: false, text: 'You must create a new password below to complete your application.' };
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(3000);
    expect(acts.filter((a) => a.act === 'signup')).toEqual([{ act: 'signup', email: 'pat@outlook.com', password: 'Job-site#Pass1' }]);
    expect(job.signedUp).toBe(true);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(texts(job)).toContain('Account created with pat@outlook.com on pitneybowes.wd1.myworkdayjobs.com: checking the site\'s answer…');
    // the password is never written into the log
    expect(texts(job).join(' ')).not.toContain('Job-site#Pass1');
  });

  it('the account page again after it was made: Needs you (never a second account)', async () => {
    const { inside, job } = await make('pitneybowes.wd1.myworkdayjobs.com');
    page = { kind: 'account', submitThere: false, text: 'You must create a new password below to complete your application.' };
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('needs');
    expect(job.reason).toMatch(/creating it did not go through/);
    expect(acts.filter((a) => a.act === 'signup')).toHaveLength(1);
  });
});
