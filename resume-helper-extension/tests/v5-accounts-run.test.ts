/**
 * The runner on sign-in pages and with Cloudflare's box on ANY site (src/bid/bid-runner.ts), with scripted pages.
 *
 * V5-149 Cloudflare on every site (the user's request, 2026-12-07: "not only Rippling: all web sites should notify
 *        that the extension met Cloudflare's CAPTCHA"): a sign-in page with Cloudflare's box waits for it and calls you
 *        after 8 s; a fill that stops on a step with the box waits for it (passed = the page is filled again); ANY stop
 *        with the box on the page calls you once ("<Site>: click the Cloudflare box", the tab in front).
 * V5-176 The apply link shows the company's list of open jobs: the job's own entry is opened (the page check is told
 *        the job's title), a list without it stops in Needs you.
 * V5-150 Stryker: "Invalid Token" after the emailed link is no wrong password (it signs in); when the site then wants
 *        the account verified, the link it refused is never opened again: "Resend" is pressed for a new one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageAction, PageInfo } from '../src/autofill/page-kind';
import type { BidJob, BidRun } from '../src/bid/plan';

const JOBDIVA = 'https://www1.jobdiva.com/portal/?a=z1jdnw#/signin?jobid=29445623';
const STRYKER = 'https://stryker.wd1.myworkdayjobs.com/strykercareers/login/error?redirect=%2Fen-US%2Fstrykercareers%2Fjob%2Fx%2Fapply';
const store: Record<string, unknown> = {};
const notes: Array<{ id: string; title: string; message: string }> = [];
const cleared: string[] = [];
const activated: number[] = [];
const on = { addListener: () => undefined };

vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (k: string | string[]) => (Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] }),
      set: async (o: Record<string, unknown>) => void Object.assign(store, o),
      remove: async (k: string) => void delete store[k]
    },
    onChanged: on
  },
  tabs: {
    onCreated: on,
    onRemoved: on,
    onUpdated: on,
    query: async () => [{ id: 7, url: url }],
    get: async (id: number) => ({ id, windowId: 3, status: 'complete', url, active: true }),
    update: async (id: number, o: { active?: boolean }) => {
      if (o.active) activated.push(id);
      return { id, windowId: 3 };
    },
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
  notifications: {
    create: (id: string, o: { title: string; message: string }) => void notes.push({ id, title: o.title, message: o.message }),
    clear: async (id: string) => void cleared.push(id),
    onClicked: { addListener: () => undefined }
  }
});
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
vi.stubGlobal('fetch', async (u: string) => {
  const path = new URL(u).pathname;
  if (path === '/api/apply/account') return json({ email: 'pat@outlook.com', password: 'Secret#123abc', account: { status: 'verified' } });
  return json({ error: { code: 'NOT_FOUND', message: 'no route' } }, 404);
});

vi.useFakeTimers();
const { BidRunner } = await import('../src/bid/bid-runner');
const { linkKey } = await import('../src/bid/plan');

/** The page the tab shows (its address and what the page check says), and what each action does to it. */
let url = JOBDIVA;
let page: Partial<PageInfo> = { kind: 'unknown' };
const acts: PageAction[] = [];
/** The job title each page check was told. */
const lookedFor: Array<string | undefined> = [];
let onAct: (a: PageAction) => { done: boolean; label?: string } = () => ({ done: true });
let fillOut: { result: string; message: string } = { result: 'needs', message: 'Step 1: the page did not change after "Next".' };
const info = (p: Partial<PageInfo>): PageInfo => ({ kind: 'unknown', fields: 0, passwords: 0, title: 'Page', ...p }) as PageInfo;
const af = {
  bidLog: () => undefined,
  bidStop: () => undefined,
  bidForget: () => undefined,
  bidLink: async () => undefined,
  bidActivity: () => null,
  bidReport: () => ({ fields: [], log: [] }),
  bidSnapshot: async () => [],
  bidFrames: async () => [0],
  bidFill: async () => fillOut,
  bidCall: async (_tab: number, _frame: number, msg: { type: string; action?: PageAction; title?: string }) => {
    if (msg.type === 'af-frame-page') {
      lookedFor.push(msg.title);
      return { info: info(page), url };
    }
    if (msg.type === 'af-frame-act') {
      acts.push(msg.action!);
      return onAct(msg.action!);
    }
    return null;
  }
};
type Inside = {
  ticking: boolean;
  drive(j: BidJob, started: number): Promise<void>;
  fill(j: BidJob): Promise<'again' | void>;
  finish(j: BidJob, state: 'needs', reason: string, opts?: { snapshot?: boolean }): Promise<void>;
  mail: Record<string, unknown>;
};

async function make(at = JOBDIVA) {
  url = at;
  const job: BidJob = { jobId: 'j1', title: 'Engineer', company: 'Mitchell Martin Inc.', url: 'https://jobright.ai/jobs/info/1', state: 'needs', note: '', updatedAt: 0, log: [], tabId: 7 };
  store.bidRun = { id: 'r', profileId: 'p', profileName: 'Pat', email: 'pat@outlook.com', createdAt: 0, status: 'done', message: '', groups: {}, jobs: [job] } satisfies BidRun;
  const b = new BidRunner(af as never, { kick: () => undefined, runnerStatus: async () => ({ enabled: true, phase: 'idle', deepseek: 'ok' }) as never, agentOn: async () => false });
  const line = (await b.agentView())!;
  const inside = b as unknown as Inside;
  inside.ticking = true;
  line.status = 'running';
  const j = line.jobs[0]!;
  j.state = 'working';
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
const CLOSED: Partial<PageInfo> = { kind: 'unknown', closed: true, title: 'Job closed' };

beforeEach(() => {
  vi.setSystemTime(new Date(2026, 11, 7, 18, 0));
  for (const k of Object.keys(store)) delete store[k];
  store.settings = { serverUrl: 'http://srv', token: 'tok', bid: { autoSubmit: false } };
  for (const a of [notes, cleared, activated, acts, lookedFor]) a.length = 0;
  onAct = () => ({ done: true });
});

describe("V5-149 Cloudflare's box on any site: you are called", () => {
  it('a sign-in page with Cloudflare\'s box (jobdiva): waits, calls you after 8 s; you click it: it signs in once', async () => {
    const { inside, job } = await make();
    page = { kind: 'signin', fields: 1, passwords: 1, captchaBox: true, cloudflare: true, title: 'Sign In' };
    onAct = (a) => {
      if (a.act === 'signin') page = CLOSED;
      return { done: true, label: 'Sign In' };
    };
    const done = inside.drive(job, Date.now());
    await vi.advanceTimersByTimeAsync(6000);
    expect(notes).toEqual([]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(notes).toEqual([{ id: 'bid-cf-j1', title: 'Jobdiva: click the Cloudflare box', message: 'Mitchell Martin Inc. · Engineer. Click the box in the tab in front: Auto bid goes on by itself.' }]);
    expect(activated).toContain(7);
    expect(acts).toEqual([]); // nothing is typed or pressed while the box waits
    page = { kind: 'signin', fields: 1, passwords: 1, title: 'Sign In' }; // you clicked it
    await until(done);
    expect(acts.map((a) => a.act)).toEqual(['signin']);
    expect(cleared).toEqual(['bid-cf-j1']);
    expect(texts(job)).toContain('The CAPTCHA is solved: going on.');
    expect(notes).toHaveLength(1);
  });

  it('not passed: Needs you a minute after the call, the reason names Cloudflare (no second notification)', async () => {
    const { inside, job } = await make();
    page = { kind: 'signup', fields: 1, passwords: 2, captchaBox: true, cloudflare: true, title: 'Register' };
    await until(inside.drive(job, Date.now()));
    expect(job.state).toBe('needs');
    expect(job.reason).toMatch(/^Cloudflare's box on the sign-up page was not passed \(you were called for it\): click it in this tab/);
    expect(acts).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it('another CAPTCHA box on a sign-in page (not Cloudflare\'s): a minute for a captcha helper, nobody called', async () => {
    const { inside, job } = await make();
    page = { kind: 'signin', fields: 1, passwords: 1, captchaBox: true, title: 'Sign In' };
    await until(inside.drive(job, Date.now()));
    expect(job.reason).toBe('The sign-in page has a CAPTCHA box that was not solved in 1 min: solve it, then press "Again".');
    expect(notes).toEqual([]);
  });

  it('the fill stops on a step with Cloudflare\'s box: you are called; once it is passed the page is filled again', async () => {
    const { inside, job } = await make('https://acme.wd1.myworkdayjobs.com/en-US/acme/job/x/apply');
    page = { kind: 'form', fields: 9, captchaBox: true, cloudflare: true };
    const done = inside.fill(job);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(notes.map((n) => n.title)).toEqual(['Workday: click the Cloudflare box']);
    page = { kind: 'form', fields: 9 };
    let out: unknown;
    void done.then((r) => (out = r));
    await until(done);
    expect(out).toBe('again');
    expect(texts(job)).toContain("Cloudflare's box is passed: filling the page again…");
  });

  it('any stop with Cloudflare\'s box on the page (a site never seen before) calls you once and says so', async () => {
    const { inside, job } = await make('https://careers.example-corp.com/apply/123');
    page = { kind: 'job', fields: 0, captchaBox: true, cloudflare: true, title: 'Engineer' };
    await inside.finish(job, 'needs', 'Stuck on the job page.', { snapshot: false });
    expect(notes.map((n) => n.title)).toEqual(['example-corp.com: click the Cloudflare box']);
    expect(job.reason).toBe('Stuck on the job page. Cloudflare\'s box is on this page: click it, then press "Again".');
    expect(activated).toContain(7);
    // the same turn: not called twice
    await inside.finish(job, 'needs', 'Stuck again.');
    expect(notes).toHaveLength(1);
  });

  it('the notification names the site: a known one by its name, any other by its address', async () => {
    const { siteLabel } = await import('../src/bid/plan');
    expect(siteLabel(JOBDIVA)).toBe('Jobdiva');
    expect(siteLabel('https://www1.hireflow.example.org/jobs/9')).toBe('hireflow.example.org');
    expect(siteLabel('https://careers.example-corp.com/apply/123')).toBe('example-corp.com');
  });

  it('a stop without Cloudflare\'s box calls nobody', async () => {
    const { inside, job } = await make('https://careers.example-corp.com/apply/123');
    page = { kind: 'job', fields: 0, captchaBox: true, title: 'Engineer' }; // a reCAPTCHA
    await inside.finish(job, 'needs', 'Stuck on the job page.');
    expect(notes).toEqual([]);
    expect(job.reason).toBe('Stuck on the job page.');
  });
});

describe('V5-150 the emailed link refused ("Invalid Token", Stryker)', () => {
  it('no "wrong password": it signs in (the account may be verified already)', async () => {
    const { inside, job } = await make(STRYKER);
    job.signedUp = true; // the account was just made in this turn
    page = { kind: 'signin', fields: 1, passwords: 1, accountError: 'bad_link', title: 'Sign In' };
    onAct = (a) => {
      if (a.act === 'signin') {
        url = 'https://stryker.wd1.myworkdayjobs.com/en-US/strykercareers/job/x/apply/autofillWithResume';
        page = CLOSED;
      }
      return { done: true, label: 'Sign In' };
    };
    await until(inside.drive(job, Date.now()));
    expect(acts.map((a) => a.act)).toEqual(['signin']);
    expect(job.reason ?? '').not.toMatch(/Sign-in failed/);
    expect(texts(job).some((t) => t.startsWith('The site did not take the emailed verification link'))).toBe(true);
  });

  it('then "verify your account first": the newest email has the refused link: not opened again, "Resend" pressed', async () => {
    const { inside, job } = await make(STRYKER);
    const link = 'https://stryker.wd1.myworkdayjobs.com/strykercareers/activate/abc123?redirect=x';
    job.lastLink = linkKey(link);
    job.linkRefused = true;
    let opened = 0;
    inside.mail = {
      account: async () => ({ login: false, emails: ['pat@outlook.com'] }),
      prime: async () => 0,
      bringToFront: async () => undefined,
      findRecent: async () => ({ jobId: 'j1', subject: 'Verify your candidate account', link }),
      check: async () => [],
      waitChange: (ms: number) => new Promise((r) => setTimeout(r, ms))
    };
    const tabsUpdate = (globalThis as unknown as { chrome: { tabs: { update: (id: number, o: { url?: string }) => unknown } } }).chrome.tabs;
    const real = tabsUpdate.update;
    tabsUpdate.update = async (id: number, o: { url?: string; active?: boolean }) => {
      if (o.url) opened++;
      return real(id, o);
    };
    page = { kind: 'signin', fields: 1, passwords: 1, accountError: 'unverified', title: 'Sign In' };
    onAct = (a) => ({ done: a.act === 'resend', label: 'Resend Account Verification' });
    await until(inside.drive(job, Date.now()));
    tabsUpdate.update = real;
    expect(opened).toBe(0);
    expect(acts[0]).toEqual({ act: 'resend' });
    expect(texts(job)).toContain('The newest verification email has the link the site refused: pressed "Resend" for a new one.');
  });
});

describe("V5-176 the company's list of open jobs", () => {
  it("the job's entry is opened, then its page goes on as usual", async () => {
    const { inside, job } = await make('https://jobs.lever.co/acme');
    page = { kind: 'job_list', label: 'Engineer', listCount: 12, title: 'Acme jobs' };
    onAct = (a) => {
      if (a.act === 'open-job') {
        url = 'https://jobs.lever.co/acme/aaaaaaaa-1111-2222-3333-444444444444';
        page = CLOSED;
      }
      return { done: true, label: 'Engineer' };
    };
    await until(inside.drive(job, Date.now()));
    expect(lookedFor[0]).toBe('Engineer');
    expect(acts).toEqual([{ act: 'open-job', title: 'Engineer' }]);
    expect(texts(job)).toContain(`The page lists the company's open jobs: clicked "Engineer".`);
  });

  it('the same title twice: the first is taken, and the log says so', async () => {
    const { inside, job } = await make('https://jobs.lever.co/acme');
    page = { kind: 'job_list', label: 'Engineer', listSame: 1 };
    onAct = () => {
      page = CLOSED;
      return { done: true, label: 'Engineer' };
    };
    await until(inside.drive(job, Date.now()));
    expect(texts(job)).toContain(`The page lists the company's open jobs: clicked "Engineer" (2 jobs have this title: the first was taken).`);
  });

  it('a list without the job: Needs you, nothing clicked', async () => {
    const { inside, job } = await make('https://careers.example-corp.com/jobs');
    page = { kind: 'job_list', listMiss: true, listCount: 8 };
    await until(inside.drive(job, Date.now()));
    expect(acts).toEqual([]);
    expect(job.state).toBe('needs');
    expect(job.reason).toBe(`The page lists the company's open jobs and "Engineer" is not among them (closed, or on another page of the list): open it yourself, then press "Again".`);
  });
});
