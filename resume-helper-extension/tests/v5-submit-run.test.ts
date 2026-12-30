/**
 * The runner after Submit (src/bid/bid-runner.ts, confirmSubmit), with a page whose answers are scripted.
 *
 * V5-140 Cloudflare's box after Submit (Rippling draws it when Apply is pressed). The box passes by itself within
 * 8 s: nothing is said about it. Still there after 8 s: the job's line says so, once — no notification is sent and
 * the tab is left where it is (the user's request, 2026-12-29). Passed: the site's answer is read (Applied ✓). Not
 * passed a minute later: Needs you. The extension never clicks the box itself.
 *
 * V5-141 the site already had this application (Lever's "already-received" page): Applied ✓, marked on the server.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubmitState } from '../src/autofill/page-kind';
import type { BidJob, BidRun } from '../src/bid/plan';

const RIPPLING = 'https://ats.rippling.com/proshop/jobs/e3c4b91f/apply?jobBoardSlug=proshop&step=application';
const store: Record<string, unknown> = {};
const notes: Array<{ id: string; title: string; message: string }> = [];
const cleared: string[] = [];
const activated: number[] = [];
const focused: Array<Record<string, unknown>> = [];
const posted: string[] = [];
let winState = 'normal';
let clickNote: ((id: string) => void) | null = null;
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
    query: async () => [{ id: 7, url: RIPPLING }],
    get: async (id: number) => ({ id, windowId: 3, status: 'complete', url: RIPPLING }),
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
  windows: { get: async (id: number) => ({ id, state: winState }), update: async (_id: number, o: Record<string, unknown>) => void focused.push(o) },
  runtime: { onStartup: on, onMessage: on, getURL: (p: string) => p },
  alarms: { onAlarm: on, create: () => undefined, clear: async () => true },
  notifications: {
    create: (id: string, o: { title: string; message: string }) => void notes.push({ id, title: o.title, message: o.message }),
    clear: async (id: string) => void cleared.push(id),
    onClicked: { addListener: (fn: (id: string) => void) => void (clickNote = fn) }
  }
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
const BOX: SubmitState = { kind: 'captcha', captcha: true, cloudflare: true, submitThere: true };
const THANKS: SubmitState = { kind: 'confirmed', text: 'Thank you for applying to ProShop ERP!', submitThere: false };
const af = {
  bidLog: () => undefined,
  bidStop: () => undefined,
  bidForget: () => undefined,
  bidLink: async () => undefined,
  bidActivity: () => null,
  bidReport: () => ({ fields: [], log: [] }),
  bidFrames: async () => [0],
  bidCall: async (_tab: number, _frame: number, msg: { type: string }) =>
    msg.type === 'af-frame-submit-state' ? { state: page, url: RIPPLING } : msg.type === 'af-frame-submit' ? { clicked: true, label: 'Apply' } : null
};
type Inside = { ticking: boolean; confirmSubmit(j: BidJob): Promise<void> };

/** A line on its Rippling job, Apply just pressed (its other steps never start by themselves here). */
async function make() {
  const job: BidJob = { jobId: 'j1', title: 'Senior Software Engineer', company: 'ProShop ERP', url: 'https://jobright.ai/jobs/info/1', state: 'needs', note: '', updatedAt: 0, log: [], tabId: 7 };
  store.bidRun = { id: 'r', profileId: 'p', profileName: 'Pat', email: 'pat@outlook.com', createdAt: 0, status: 'done', message: '', groups: {}, jobs: [job] } satisfies BidRun;
  const b = new BidRunner(af as never, { kick: () => undefined, runnerStatus: async () => ({ enabled: true, phase: 'idle', deepseek: 'ok' }) as never, agentOn: async () => false });
  const line = (await b.agentView())!;
  const inside = b as unknown as Inside;
  inside.ticking = true;
  line.status = 'running';
  const j = line.jobs[0]!;
  j.state = 'working';
  j.submittedAt = Date.now();
  return { inside, job: j };
}

/** Let the fake clock run until `p` is over. */
async function until(p: Promise<unknown>, maxMs = 200_000) {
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
  vi.setSystemTime(new Date(2026, 11, 7, 18, 0));
  for (const k of Object.keys(store)) delete store[k];
  store.settings = { serverUrl: 'http://srv', token: 'tok' };
  for (const a of [notes, cleared, activated, focused, posted]) a.length = 0;
  winState = 'normal';
});

describe("V5-140 Cloudflare's box after Submit", () => {
  it('passes by itself within 8 s: nobody is called, the thank-you page = Applied ✓', async () => {
    const { inside, job } = await make();
    page = BOX;
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(5000);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(notes).toEqual([]);
    expect(focused).toEqual([]);
    expect(posted).toContain('/api/applications');
    expect(texts(job)).toContain("Cloudflare's box is passed: waiting for the site's answer…");
  });

  it("still there after 8 s: the job's line says so (no notification, the tab is left where it is); you click it: Applied ✓", async () => {
    winState = 'minimized';
    const { inside, job } = await make();
    page = BOX;
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(6000);
    expect(texts(job).some((t) => /still there after 8 s/.test(t))).toBe(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(texts(job).at(-1)).toMatch(/^Cloudflare's box is still there after 8 s \(Rippling\)\./);
    expect(notes).toEqual([]);
    expect(activated).toEqual([]);
    expect(focused).toEqual([]);

    // 40 s later it is still waiting (said once only); then you click the box and Rippling sends
    await vi.advanceTimersByTimeAsync(40_000);
    expect(job.state).toBe('working');
    expect(texts(job).filter((t) => /still there after 8 s/.test(t))).toHaveLength(1);
    expect(notes).toEqual([]);
    page = { kind: 'form', captcha: true, cloudflare: true, submitThere: true };
    await vi.advanceTimersByTimeAsync(3000);
    expect(cleared).toEqual([]);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(job.reason).toBeUndefined();
  });

  it("not passed: Needs you after the CAPTCHA wait (the Bid tab's setting, 3 min by default), with no notification", async () => {
    const { inside, job } = await make();
    const t0 = Date.now();
    page = BOX;
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('needs');
    expect(job.reason).toMatch(/^Cloudflare's box was not passed: click it in this tab/);
    expect(job.finishedAt! - t0).toBeGreaterThanOrEqual(188_000);
    expect(job.finishedAt! - t0).toBeLessThan(200_000);
    expect(notes).toEqual([]);
    expect(cleared).toEqual([]);
  });

  it('another CAPTCHA after Submit (not Cloudflare\'s): Needs you only after the whole wait, never at once', async () => {
    const { inside, job } = await make();
    const t0 = Date.now();
    page = { kind: 'captcha', captcha: true, submitThere: true };
    await until(inside.confirmSubmit(job), 400_000);
    expect(job.state).toBe('needs');
    expect(job.reason).toMatch(/^After Submit the site shows a CAPTCHA/);
    expect(job.finishedAt! - t0).toBeGreaterThanOrEqual(180_000);
    expect(notes).toEqual([]);
  });
});

/**
 * V8-7 an image CAPTCHA the site asks for after Submit ("Select every animal that is swimming", solved by a captcha
 * helper extension, 2026-12-29). Before this the job stopped the moment it showed; now it gets the Bid tab's
 * CAPTCHA wait, and when it is solved the form standing there is submitted once more.
 */
describe('V8-7 an image CAPTCHA after Submit is waited for', () => {
  const IMAGE: SubmitState = { kind: 'captcha', captcha: true, submitThere: true };
  const FORM: SubmitState = { kind: 'form', submitThere: true };

  it('solved while waiting, form still there: Submit is pressed again and the thank-you page = Applied ✓', async () => {
    const { inside, job } = await make();
    page = IMAGE;
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(job.state).toBe('working'); // still waiting, not given up on
    expect(texts(job).some((t) => /After Submit the site shows a CAPTCHA: waiting up to 3 min/.test(t))).toBe(true);
    // the helper solves it; the site still shows the form
    page = FORM;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(texts(job)).toContain("The CAPTCHA is solved: waiting for the site's answer…");
    expect(texts(job).some((t) => /The CAPTCHA is solved and the form is still there: pressing Submit again/.test(t))).toBe(true);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(posted).toContain('/api/applications');
  });

  it('solved while waiting and the site answers by itself: Applied ✓, with no second press', async () => {
    const { inside, job } = await make();
    page = IMAGE;
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(30_000);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(texts(job).some((t) => /pressing Submit again/.test(t))).toBe(false);
  });
});

describe('V5-141 the site already had this application', () => {
  it("Lever's \"already-received\" page after Submit: Applied ✓, marked on the server, with the site's words", async () => {
    const { inside, job } = await make();
    page = { kind: 'confirmed', already: true, text: 'Your application was already submitted. Thank you for your continued interest in Basis Technologies!', submitThere: false };
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('applied');
    expect(posted).toContain('/api/applications');
    expect(texts(job)).toContain('The site says it already has this application (received before): marked applied on the server ✓');
    expect(job.note).toBe('Applied ✓ (the site already had this application) The site says: "Your application was already submitted. Thank you for your continued interest in Basis Technologies!"');
  });
});
