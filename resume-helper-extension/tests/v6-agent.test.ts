/**
 * V6-12 the Auto agent's rounds (src/bid/auto-agent.ts) with a fake Auto bid line and a fake server: it does not
 * fetch, it looks at the Jobs list with the Jobs tab's filters; what it moves to the Auto bid tab and in which order,
 * when it waits (full line, daily limit, paused line; no working hours), when it pauses and goes on again (3 Failed
 * in a row, server unreachable), housekeeping (the automatic Again, giving up, claims kept fresh), Start / Stop, and
 * going on by itself after Chrome restarts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, type AutobidSite } from 'resume-helper-shared';
import type { AgentState } from '../src/bid/agent-plan';
import type { BidJob, BidRun, BidStartJob, RunProblem } from '../src/bid/plan';

// ---------------------------------------------------------------- fake Chrome
const store: Record<string, unknown> = {};
const notes: Array<{ id: string; title: string; message: string }> = [];
const alarms = new Map<string, unknown>();
const awake = { on: false };
type Listener = (msg: unknown, sender: unknown, send: (r: unknown) => void) => unknown;
let onMsg: Listener | null = null;
let openTabs: Array<{ id: number; active: boolean; windowId: number; lastAccessed?: number }> = [];

vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (k: string | string[]) => (Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] }),
      set: async (o: Record<string, unknown>) => void Object.assign(store, structuredClone(o))
    }
  },
  alarms: {
    onAlarm: { addListener: () => undefined },
    get: async (n: string) => alarms.get(n),
    create: async (n: string, o: unknown) => void alarms.set(n, o),
    clear: async (n: string) => alarms.delete(n)
  },
  runtime: { onMessage: { addListener: (fn: Listener) => void (onMsg = fn) }, getURL: (p: string) => `chrome-extension://id${p}` },
  notifications: { create: (id: string, o: { title: string; message: string }) => void notes.push({ id, title: o.title, message: o.message }) },
  windows: { getLastFocused: async () => ({ id: 1 }) },
  tabs: { query: async () => openTabs },
  power: { requestKeepAwake: () => void (awake.on = true), releaseKeepAwake: () => void (awake.on = false) }
});

// ---------------------------------------------------------------- fake server
const GH = (n: number) => `https://job-boards.greenhouse.io/acme/jobs/${n}`;
const SITES: AutobidSite[] = ['greenhouse', 'ashby', 'lever', 'workday', 'gusto'].map((p, i) => ({ id: `s${i}`, pattern: p, kind: 'allow', enabled: true, note: '' }));
const server = {
  applied: 0,
  /** The daily limit the server sends (undefined = an older server that sends none). */
  limit: 100 as number | undefined,
  jobs: [] as Array<Record<string, unknown>>,
  sites: SITES,
  /** Jobs another computer claimed. */
  taken: new Set<string>(),
  claims: [] as Array<{ profileId: string; jobIds: string[]; want: number; since?: string }>,
  jobQueries: [] as string[],
  down: false
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
vi.stubGlobal('fetch', async (url: string, init: { body?: string } = {}) => {
  if (server.down) throw new TypeError('fetch failed');
  const u = new URL(url);
  if (u.pathname === '/api/agent/today') return json(server.limit === undefined ? { applied: server.applied } : { applied: server.applied, limit: server.limit });
  if (u.pathname === '/api/jobs') {
    server.jobQueries.push(u.search);
    return json({ jobs: server.jobs });
  }
  if (u.pathname === '/api/autobid-sites') return json({ sites: server.sites });
  if (u.pathname === '/api/agent/claim') {
    const b = JSON.parse(init.body!) as { profileId: string; jobIds: string[]; want: number };
    server.claims.push(b);
    return json({ granted: b.jobIds.filter((id) => !server.taken.has(id)).slice(0, b.want) });
  }
  return json({ error: { code: 'NOT_FOUND', message: 'no route' } }, 404);
});

// ---------------------------------------------------------------- fake Auto bid line
const job = (id: string, patch: Partial<BidJob> = {}): BidJob => ({ jobId: id, title: `T-${id}`, company: 'Acme', url: 'https://x.com/j', state: 'queued', note: '', updatedAt: 0, log: [], ...patch });
const run = (jobs: BidJob[], patch: Partial<BidRun> = {}): BidRun => ({ id: 'r', profileId: 'p', profileName: 'Pat', email: 'p@outlook.com', createdAt: 0, status: 'running', message: '', groups: {}, jobs, ...patch });
const line = {
  run: null as BidRun | null,
  adds: [] as BidStartJob[][],
  refuse: null as string | null,
  closed: [] as string[],
  retried: [] as string[],
  pausedWith: [] as RunProblem[],
  resumedWith: [] as string[],
  givenUp: [] as Array<[string, string]>,
  refreshed: 0
};
const bid = {
  agentView: async () => line.run,
  agentAdd: async (profileId: string, profileName: string, jobs: BidStartJob[]) => {
    if (line.refuse) throw new AppError('CONFLICT', line.refuse);
    line.adds.push(jobs);
    line.run ??= run([], { profileId, profileName });
    for (const j of jobs) line.run.jobs.push(job(j.jobId, { byAgent: true }));
    return { added: jobs.length, already: 0, total: line.run.jobs.length, appended: true, warnings: [] };
  },
  agentCloseTabs: async (ids: string[]) => {
    line.closed.push(...ids);
    for (const id of ids) line.run!.jobs.find((x) => x.jobId === id)!.tabId = undefined;
    return ids.length;
  },
  agentRetry: async (id: string) => {
    line.retried.push(id);
    Object.assign(line.run!.jobs.find((x) => x.jobId === id)!, { autoRetried: true, state: 'queued' });
    return true;
  },
  agentPauseLine: async (p: RunProblem) => {
    line.pausedWith.push(p);
    Object.assign(line.run!, { status: 'paused', problem: p });
    return true;
  },
  agentResumeLine: async (code: string) => {
    line.resumedWith.push(code);
    if (line.run?.problem?.code === code) Object.assign(line.run, { status: 'running', problem: null });
  },
  agentGiveUp: async (id: string, reason: string) => {
    line.givenUp.push([id, reason]);
    line.run!.jobs = line.run!.jobs.filter((x) => x.jobId !== id);
    return true;
  },
  refreshClaims: async () => void line.refreshed++,
  agentPrune: async () => 0
};

vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => vi.useRealTimers());
const { AutoAgent } = await import('../src/bid/auto-agent');

let agent: InstanceType<typeof AutoAgent>;
const state = () => store.autoAgent as AgentState;
const send = (msg: unknown) => new Promise<{ ok: boolean; message?: string }>((resolve) => onMsg!(msg, {}, resolve as (r: unknown) => void));
/** The round Start began is over. */
const idle = () =>
  vi.waitFor(() => {
    if ((agent as unknown as { busy: boolean }).busy) throw new Error('busy');
  });
const cand = (id: string, applyUrl: string | null, ageH: number) => ({
  id,
  url: `https://jobright.ai/jobs/info/${id}`,
  title: `T${id}`,
  company: `C${id}`,
  applyUrl,
  postedAt: new Date(Date.now() - ageH * 3600_000).toISOString(),
  createdAt: new Date(Date.now() - ageH * 3600_000).toISOString(),
  taskStatus: null,
  applicationStatus: null
});
const START = { type: 'agent-start', profileId: 'p', profileName: 'Pat' };
const FETCH_ON = { enabled: true, url: 'https://jobright.ai/jobs/recommend', jobright: true };

/** A new agent (as after a Chrome start), with this state saved before. */
async function make(patch?: Partial<AgentState>) {
  if (patch) {
    store.autoAgent = {
      on: true,
      profileId: 'p',
      profileName: 'Pat',
      startedAt: Date.now(),
      everyMin: 10,
      nextRoundAt: Date.now(),
      streakFrom: Date.now() - 3600_000,
      added: [],
      today: { day: '2026-12-07', added: 0 },
      pause: null,
      ...patch
    } satisfies AgentState;
  }
  agent = new AutoAgent(bid as never);
  await agent.isOn();
}

beforeEach(() => {
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0));
  for (const k of Object.keys(store)) delete store[k];
  store.settings = { serverUrl: 'http://srv', token: 'tok', autoFetch: FETCH_ON };
  notes.length = 0;
  alarms.clear();
  awake.on = false;
  openTabs = [];
  Object.assign(line, { run: null, adds: [], refuse: null, closed: [], retried: [], pausedWith: [], resumedWith: [], givenUp: [], refreshed: 0 });
  Object.assign(server, { applied: 0, limit: 100, jobs: [], sites: SITES, taken: new Set(), claims: [], jobQueries: [], down: false });
});

describe('V6-12 the Auto agent', () => {
  it('Start: refused with no Allow site and while another profile\'s line is going; then on, its alarm, the computer kept awake', async () => {
    await make();
    server.sites = [{ id: 'x', pattern: 'greenhouse', kind: 'block', enabled: true, note: '' }];
    expect(await send(START)).toMatchObject({ ok: false, message: expect.stringMatching(/no Allow entry/) });
    server.sites = SITES;
    line.run = run([job('x')], { profileId: 'q', profileName: 'Quinn' });
    expect(await send(START)).toMatchObject({ ok: false, message: expect.stringMatching(/still going for Quinn/) });
    line.run = null;
    expect(await send(START)).toMatchObject({ ok: true });
    await idle();
    expect(state()).toMatchObject({ on: true, profileId: 'p', profileName: 'Pat', pause: null });
    expect(alarms.has('agent-tick')).toBe(true);
    expect(awake.on).toBe(true);
  });

  it('a round: no fetch; the Jobs list with the Jobs tab filters (queued jobs hidden), allowed sites only, any age, newest first, the claim with the room, moved to the Auto bid tab', async () => {
    server.applied = 2;
    server.jobs = [
      cand('a', GH(1), 5),
      cand('b', 'https://www.acme.com/careers?gh_jid=1', 1),
      cand('c', 'https://jobs.ashbyhq.com/x/1', 2),
      cand('d', 'https://app.rippling.com/x/1', 1),
      cand('e', 'https://jobs.lever.co/x/1', 100)
    ];
    store.jobFilters = { q: 'engineer', site: '', postedWithinDays: '', foundedMin: '', size: '' };
    await make();
    await send(START);
    await idle();
    const q = new URLSearchParams(server.jobQueries[0]);
    expect(Object.fromEntries(q)).toMatchObject({ limit: '500', profileId: 'p', q: 'engineer', hideApplied: '1', hideAppliedCompany: '1', hideGenerated: '1', hideQueued: '1' });
    expect(server.claims[0]).toEqual({ profileId: 'p', jobIds: ['b', 'c', 'a', 'e'], want: 10, since: new Date(2026, 11, 7).toISOString() });
    expect(line.adds[0]).toEqual([
      { jobId: 'b', title: 'Tb', company: 'Cb', url: 'https://jobright.ai/jobs/info/b' },
      { jobId: 'c', title: 'Tc', company: 'Cc', url: 'https://jobright.ai/jobs/info/c' },
      { jobId: 'a', title: 'Ta', company: 'Ca', url: 'https://jobright.ai/jobs/info/a' },
      { jobId: 'e', title: 'Te', company: 'Ce', url: 'https://jobright.ai/jobs/info/e' }
    ]);
    expect(state()).toMatchObject({ everyMin: 10, appliedToday: 2, added: ['b', 'c', 'a', 'e'], today: { day: '2026-12-07', added: 4 } });
    // (vi.waitFor moves the fake clock on a little while it waits)
    expect(Math.abs(state().nextRoundAt - (Date.now() + 10 * 60_000))).toBeLessThan(1000);
    expect(state().lastResult).toBe('10:00: 5 job(s) in the Jobs list fit the filters, 4 to bid (1 on other sites); 4 moved to the Auto bid tab.');
  });

  it('the interval is the setting next to Auto-fetch; it says so when Auto-fetch is off (no new jobs come)', async () => {
    store.settings = { serverUrl: 'http://srv', token: 'tok', agent: { everyMin: 30 } };
    server.jobs = [cand('a', GH(1), 5)];
    await make({});
    await agent.tick();
    expect(state().everyMin).toBe(30);
    expect(state().nextRoundAt).toBe(Date.now() + 30 * 60_000);
    expect(state().lastResult).toMatch(/1 moved to the Auto bid tab\. Auto-fetch is off: no new jobs come into the Jobs list/);
  });

  it('the next round: never a job twice, not one another computer took; a refusing line keeps the jobs for later', async () => {
    server.jobs = [cand('a', GH(1), 5), cand('b', GH(2), 1), cand('f', GH(3), 1)];
    server.taken.add('f');
    await make({ added: ['a', 'b'] });
    line.run = run([job('a', { byAgent: true }), job('b', { byAgent: true })]);
    await agent.tick();
    expect(server.claims.at(-1)).toMatchObject({ profileId: 'p', jobIds: ['f'], want: 8 });
    expect(line.adds).toHaveLength(0);
    expect(state().lastResult).toMatch(/0 moved to the Auto bid tab \(others were taken by another computer\)\.$/);

    server.taken.clear();
    line.refuse = 'The Auto bid line is paused.';
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await agent.tick();
    expect(state().lastResult).toMatch(/0 moved to the Auto bid tab; not added: The Auto bid line is paused\.$/);
    expect(state().added).toEqual(['a', 'b']); // offered again next round
    line.refuse = null;
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await agent.tick();
    expect(line.adds.at(-1)!.map((j) => j.jobId)).toEqual(['f']);
  });

  it('waits: a full line, the daily limit, a paused line; never for the time of day', async () => {
    await make({});
    line.run = run(Array.from({ length: 10 }, (_, i) => job(`q${i}`)));
    await agent.tick();
    expect(server.jobQueries).toHaveLength(0);
    expect(state().waiting).toBe('The line is full (10 jobs waiting): no jobs added this round.');

    // Failed and Needs-you jobs do not fill the line
    line.run = run([...Array.from({ length: 12 }, (_, i) => job(`f${i}`, { state: 'failed' })), job('n', { state: 'needs' })]);
    server.jobs = [cand('a', GH(1), 1)];
    vi.setSystemTime(new Date(2026, 11, 7, 23, 30)); // night: it works on
    await agent.tick();
    expect(state().waiting).toBeUndefined();
    expect(line.adds.at(-1)!.map((j) => j.jobId)).toEqual(['a']);

    vi.setSystemTime(new Date(2026, 11, 8, 3, 0));
    line.run = null;
    server.applied = 100;
    await agent.tick();
    expect(state().waiting).toBe(
      'Daily limit reached: 100 applications today (limit 100, set on the dashboard). It goes on after midnight, or sooner if the admin raises the limit (checked every 15 minutes).'
    );
    expect(Math.abs(state().nextRoundAt - new Date(2026, 11, 8, 3, 15).getTime())).toBeLessThan(1000);

    vi.setSystemTime(new Date(2026, 11, 9, 7, 0));
    server.applied = 0;
    const before = server.jobQueries.length;
    line.run = run([job('z', { state: 'needs' })], { status: 'paused', problem: { code: 'MAIL_LOGIN', text: 'Outlook is not logged in.', at: 0 } });
    await agent.tick();
    expect(state().waiting).toBe('The Auto bid line is paused: Outlook is not logged in. It adds jobs again when the line runs.');
    expect(server.jobQueries).toHaveLength(before);
  });

  it('3 of its jobs Failed in a row: the line and the agent pause (one notification) and go on by themselves after 15 min', async () => {
    const t0 = Date.now();
    await make({ nextRoundAt: t0 + 3600_000, streakFrom: t0 - 10 * 60_000 });
    line.run = run([
      job('f1', { byAgent: true, state: 'failed', finishedAt: t0 - 3 * 60_000, reason: 'The page did not load.' }),
      job('f2', { byAgent: true, state: 'failed', finishedAt: t0 - 2 * 60_000, reason: 'The page did not load.' }),
      job('f3', { byAgent: true, state: 'failed', finishedAt: t0 - 60_000, reason: 'ERR_TUNNEL_CONNECTION_FAILED' }),
      job('q1')
    ]);
    await agent.tick();
    expect(line.pausedWith).toEqual([expect.objectContaining({ code: 'AGENT_FAILS', retryAt: t0 + 15 * 60_000 })]);
    expect(state().pause).toMatchObject({ retryAt: t0 + 15 * 60_000, pausedLine: true });
    expect(state().pause!.reason).toMatch(/^3 jobs in a row Failed \(last: "ERR_TUNNEL_CONNECTION_FAILED"\)/);
    expect(notes.filter((n) => n.title === 'Auto agent paused')).toHaveLength(1);

    vi.setSystemTime(t0 + 10 * 60_000);
    await agent.tick();
    expect(state().pause).not.toBeNull();
    vi.setSystemTime(t0 + 15 * 60_000 + 1);
    await agent.tick();
    expect(line.resumedWith).toEqual(['AGENT_FAILS']);
    expect(line.run.status).toBe('running');
    expect(state().pause).toBeNull();
    expect(state().streakFrom).toBe(t0 + 15 * 60_000 + 1); // the same 3 do not pause it again
    expect(notes.filter((n) => n.title === 'Auto agent paused')).toHaveLength(1);
  });

  it('the server unreachable 3 rounds in a row: paused, tries again by itself after 15 min', async () => {
    server.down = true;
    await make({});
    await agent.tick();
    expect(state()).toMatchObject({ offline: 1, waiting: 'The server could not be reached (1 of 3 tries): trying again in 5 min.' });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await agent.tick();
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await agent.tick();
    expect(state().pause).toMatchObject({ reason: expect.stringMatching(/could not be reached 3 rounds in a row/), retryAt: Date.now() + 15 * 60_000 });
    server.down = false;
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await agent.tick();
    expect(state()).toMatchObject({ pause: null, offline: 0 });
    expect(server.jobQueries).toHaveLength(1);
  });

  it('housekeeping: a Failed agent job tried once more after 30 min, given up on when it fails again; 24 h Needs-you given up on; tabs closed after 30 min, not the one in use; claims kept fresh', async () => {
    const t0 = Date.now();
    await make({ nextRoundAt: t0 + 3600_000 });
    line.run = run([
      job('n1', { state: 'needs', tabId: 11, finishedAt: t0 - 40 * 60_000 }),
      job('n2', { state: 'needs', tabId: 12, finishedAt: t0 - 40 * 60_000 }),
      job('n3', { state: 'needs', tabId: 15, finishedAt: t0 - 40 * 60_000 }),
      job('f1', { state: 'failed', tabId: 13, byAgent: true, finishedAt: t0 - 31 * 60_000 }),
      job('r1', { state: 'ready', tabId: 14, finishedAt: t0 - 60 * 60_000 }),
      job('f2', { state: 'failed', byAgent: true, autoRetried: true, reason: 'No Submit button', finishedAt: t0 - 60_000 }),
      job('n4', { state: 'needs', byAgent: true, finishedAt: t0 - 25 * 3600_000 }),
      job('n5', { state: 'needs', byAgent: true, tabId: 12, finishedAt: t0 - 25 * 3600_000 }), // its tab is in use: stays
      job('f3', { state: 'failed', autoRetried: true, finishedAt: t0 - 60_000 }) // a person's job: stays
    ]);
    openTabs = [
      { id: 12, active: true, windowId: 1 }, // shown in the window in front
      { id: 15, active: false, windowId: 2, lastAccessed: t0 - 5 * 60_000 }, // looked at 5 min ago
      { id: 11, active: false, windowId: 2, lastAccessed: t0 - 35 * 60_000 }
    ];
    await agent.tick();
    expect(line.retried).toEqual(['f1']);
    expect(line.givenUp).toEqual([
      ['f2', 'Auto bid failed twice: No Submit button.'],
      ['n4', 'Auto bid waited 24 h for you.']
    ]);
    expect(state().today.gaveUp).toBe(2);
    expect(line.closed).toEqual(['n1']);
    expect(line.refreshed).toBe(1);
    expect(server.jobQueries).toHaveLength(0); // its round is not due yet
  });

  it('Stop: no alarm, the computer may sleep; after a Chrome restart an agent that was on goes on by itself', async () => {
    await make({ nextRoundAt: Date.now() + 3600_000 });
    expect(alarms.has('agent-tick')).toBe(true);
    expect(awake.on).toBe(true);
    expect(await send({ type: 'agent-stop' })).toMatchObject({ ok: true });
    expect(state().on).toBe(false);
    expect(alarms.has('agent-tick')).toBe(false);
    expect(awake.on).toBe(false);
    expect(await agent.isOn()).toBe(false);

    alarms.clear();
    await make({ nextRoundAt: Date.now() + 3600_000 });
    expect(alarms.has('agent-tick')).toBe(true);
    expect(awake.on).toBe(true);
  });
});

describe('V6-15 the daily limit set on the server', () => {
  it('the agent uses the server limit: limit 5 with 3 applied asks for 2; limit 0 adds nothing; an older server falls back to 100', async () => {
    server.limit = 5;
    server.applied = 3;
    server.jobs = [cand('a', GH(1), 1), cand('b', GH(2), 2), cand('c', GH(3), 3)];
    await make();
    await send(START);
    await idle();
    expect(server.claims[0]).toMatchObject({ profileId: 'p', want: 2 });
    expect(state().dailyLimit).toBe(5);
    expect(line.adds[0]).toHaveLength(2);

    server.limit = 0;
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await agent.tick();
    expect(state().waiting).toBe("This profile's daily limit is 0 (set on the dashboard, Auto agent page): no jobs are added. It checks again every 15 minutes.");
    expect(server.claims).toHaveLength(1);

    server.limit = undefined;
    server.applied = 100;
    vi.setSystemTime(Date.now() + 20 * 60_000);
    await agent.tick();
    expect(state().dailyLimit).toBe(100);
    expect(state().waiting).toMatch(/^Daily limit reached: 100 applications today \(limit 100, set on the dashboard\)/);
  });
});
