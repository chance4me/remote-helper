/**
 * The runner after Submit (src/bid/bid-runner.ts, confirmSubmit), with a page whose answers are scripted.
 *
 * V5-140 Cloudflare's box after Submit (Rippling draws it when Apply is pressed, 2026-12-07; the user's request: "a
 * Chrome notification, 'Rippling: click the Cloudflare box', that brings the tab to the front as soon as the box is
 * waiting"). The box passes by itself within 8 s: nobody is called. Still there after 8 s: the notification, and the
 * job's tab in front (its window shown again when minimized). Passed: the site's answer is read (Applied ✓) and the
 * notification goes. Not passed a minute after the call: Needs you. Clicking the notification brings the tab to the
 * front again. The extension never clicks the box itself.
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
  bidSnapshot: async () => [],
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

  it('still there after 8 s: the notification and the tab in front (window shown again); you click it: Applied ✓, the notification goes', async () => {
    winState = 'minimized';
    const { inside, job } = await make();
    page = BOX;
    const done = inside.confirmSubmit(job);
    await vi.advanceTimersByTimeAsync(6000);
    expect(notes).toEqual([]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(notes).toEqual([
      { id: 'bid-cf-j1', title: 'Rippling: click the Cloudflare box', message: 'ProShop ERP · Senior Software Engineer. Click the box in the tab in front: Auto bid goes on by itself.' }
    ]);
    expect(activated).toEqual([7]);
    expect(focused).toEqual([{ state: 'normal', focused: true }]);
    expect(texts(job).at(-1)).toMatch(/^Cloudflare's box is still there after 8 s: you are called \(notification "Rippling: click the Cloudflare box", this tab in front\)/);

    // 40 s later it is still waiting (called once only); then you click the box and Rippling sends
    await vi.advanceTimersByTimeAsync(40_000);
    expect(job.state).toBe('working');
    expect(notes).toHaveLength(1);
    page = { kind: 'form', captcha: true, cloudflare: true, submitThere: true };
    await vi.advanceTimersByTimeAsync(3000);
    expect(cleared).toEqual(['bid-cf-j1']);
    page = THANKS;
    await until(done);
    expect(job.state).toBe('applied');
    expect(job.reason).toBeUndefined();
  });

  it('not passed: Needs you one minute after the call (the notification stays)', async () => {
    const { inside, job } = await make();
    const t0 = Date.now();
    page = BOX;
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('needs');
    expect(job.reason).toMatch(/^Cloudflare's box was not passed \(you were called for it\): click it in this tab/);
    expect(job.finishedAt! - t0).toBeGreaterThanOrEqual(68_000);
    expect(job.finishedAt! - t0).toBeLessThan(75_000);
    expect(notes).toHaveLength(1);
    expect(cleared).toEqual([]);
  });

  it('another CAPTCHA after Submit (not Cloudflare\'s): Needs you at once, nobody called (as before)', async () => {
    const { inside, job } = await make();
    page = { kind: 'captcha', captcha: true, submitThere: true };
    await until(inside.confirmSubmit(job));
    expect(job.state).toBe('needs');
    expect(job.reason).toMatch(/^After Submit the site shows a CAPTCHA/);
    expect(notes).toEqual([]);
  });

  it('clicking the notification brings that job\'s tab to the front', async () => {
    await make();
    clickNote!('bid-cf-j1');
    await vi.advanceTimersByTimeAsync(10);
    expect(activated).toEqual([7]);
    expect(focused).toEqual([{ focused: true }]);
    expect(cleared).toEqual(['bid-cf-j1']);

    clickNote!('bid-r'); // another notification of Auto bid: not this one's business
    await vi.advanceTimersByTimeAsync(10);
    expect(activated).toEqual([7]);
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
