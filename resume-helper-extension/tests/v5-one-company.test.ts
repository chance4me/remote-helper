/**
 * V5-177 One application per company per profile: the Auto agent's pick (src/bid/agent-plan.ts), the Auto bid line
 * (src/bid/plan.ts, src/bid/bid-runner.ts) and the resume queue's "company already applied" answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutobidSite } from 'resume-helper-shared';
import { chooseJobs, lineCompanies, type AgentCandidate } from '../src/bid/agent-plan';
import { companyRepeats, sameCompanyInLine, type BidJob, type BidRun } from '../src/bid/plan';

const store: Record<string, unknown> = {};
let posted: Array<{ path: string; body: Record<string, unknown> }> = [];
let task: Record<string, unknown> = {};
/** Jobs in another computer's Auto bid line (the server's hold answers them as taken). */
let elsewhere = new Set<string>();

vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (k: string | string[]) => (Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] }),
      set: async (o: Record<string, unknown>) => void Object.assign(store, o),
      remove: async (k: string) => void delete store[k]
    }
  },
  tabs: {
    onCreated: { addListener: () => undefined },
    onRemoved: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
    query: async () => [],
    get: async () => null,
    update: async () => null,
    create: async () => ({ id: 21 }),
    remove: async () => undefined
  },
  windows: { get: async () => null, create: async () => ({ id: 9 }), update: async () => ({}) },
  runtime: { onStartup: { addListener: () => undefined }, onMessage: { addListener: () => undefined }, getURL: (p: string) => p },
  alarms: { onAlarm: { addListener: () => undefined }, create: () => undefined, clear: async () => true },
  notifications: { create: () => undefined }
});
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
  const u = new URL(url);
  const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
  if (init?.method === 'POST') posted.push({ path: u.pathname, body });
  if (u.pathname.startsWith('/api/profiles/')) return json({ profile: { email: 'pat@outlook.com', hasSitePassword: true, fields: { phone: '1', city: 'x', state: 'y' } } });
  if (u.pathname === '/api/tasks' && init?.method === 'POST') {
    if (body.force) return json({ created: [{ id: 't9', jobId: (body.jobIds as string[])[0], status: 'queued' }], duplicates: [], skipped: [] });
    const jobId = (body.jobIds as string[])[0]!;
    return json({ created: [], duplicates: [], skipped: [{ jobId, title: 'T', reason: 'company_applied', taskId: null, resumeVersionId: null, company: 'Acme, Inc.', appliedTitle: 'Data Analyst' }] });
  }
  if (u.pathname === '/api/agent/hold') {
    const ids = body.jobIds as string[];
    return json({ held: ids.filter((id) => !elsewhere.has(id)), taken: ids.filter((id) => elsewhere.has(id)) });
  }
  if (u.pathname === '/api/agent/release' || u.pathname === '/api/agent/refresh') return json({ ok: true });
  if (/^\/api\/jobs\/[^/]+\/dismiss$/.test(u.pathname)) return json({ resumes: 1 });
  if (u.pathname.startsWith('/api/tasks/')) return json({ task });
  if (u.pathname.startsWith('/api/resumes/')) return json({ resume: { id: u.pathname.split('/').pop(), ready: true }, fileBase: 'Pat_Resume' });
  return json({ error: { code: 'NOT_FOUND', message: 'no route' } }, 404);
});

vi.useFakeTimers(); // the line's own timers never fire here
const { BidRunner } = await import('../src/bid/bid-runner');

const job = (id: string, patch: Partial<BidJob> = {}): BidJob => ({ jobId: id, title: `T-${id}`, company: 'Acme', url: 'https://jobs.lever.co/acme/1', state: 'queued', note: '', updatedAt: 0, log: [], ...patch });
const run = (jobs: BidJob[], patch: Partial<BidRun> = {}): BidRun => ({ id: 'r', profileId: 'p', profileName: 'Pat', email: 'pat@outlook.com', createdAt: 0, status: 'running', message: '', groups: {}, jobs, ...patch });
const af = { bidLog: () => undefined, bidStop: () => undefined, bidForget: () => undefined, bidLink: async () => undefined, bidAsk: async () => null, bidActivity: () => null, bidReport: () => ({ fields: [], log: [] }) };
type Inside = { ticking: boolean; turn(j: BidJob): Promise<void>; resumeStep(j: BidJob): Promise<boolean> };

async function make(r: BidRun) {
  store.bidRun = r;
  const b = new BidRunner(af as never, { kick: () => undefined, runnerStatus: async () => ({ enabled: true, phase: 'idle', deepseek: 'ok' }) as never, agentOn: async () => true });
  await b.agentView();
  (b as unknown as Inside).ticking = true;
  return { b, inside: b as unknown as Inside, line: (await b.agentView())! };
}

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  store.settings = { serverUrl: 'http://srv', token: 'tok' };
  posted = [];
  task = {};
  elsewhere = new Set();
});

describe('V5-177 the Auto agent takes one job per company', () => {
  const now = new Date(2026, 11, 8, 12).getTime();
  const SITES: Array<Pick<AutobidSite, 'pattern' | 'kind' | 'enabled'>> = [{ pattern: 'lever', kind: 'allow', enabled: true }];
  const cand = (id: string, company: string, ageH: number, patch: Partial<AgentCandidate> = {}): AgentCandidate => ({
    id,
    url: `https://jobright.ai/jobs/info/${id}`,
    title: `T${id}`,
    company,
    applyUrl: `https://jobs.lever.co/x/${id}`,
    postedAt: new Date(now - ageH * 3_600_000).toISOString(),
    createdAt: new Date(now - ageH * 3_600_000).toISOString(),
    taskStatus: null,
    applicationStatus: null,
    ...patch
  });

  it('the newest job of a company; not a company applied to; not a company with a job in the line; "Unknown company" jobs each count alone', () => {
    const list = [
      cand('a', 'Acme, Inc.', 5),
      cand('b', 'ACME', 1),
      cand('c', 'Globex', 2, { companyApplied: { title: 'Data Analyst' } }),
      cand('d', 'Initech LLC', 3),
      cand('e', 'Initech', 4),
      cand('f', 'Unknown company', 6),
      cand('g', 'Unknown company', 7),
      cand('h', 'Hooli', 8)
    ];
    const c = chooseJobs(list, { sites: SITES, inLine: new Set(), added: new Set(), lineCompanies: new Set(['hooli']) });
    expect(c.picked.map((j) => j.id)).toEqual(['b', 'd', 'f', 'g']);
    expect(c.company).toBe(4); // a (b is newer), c (applied), e (d is newer), h (in the line)
  });

  it('the line holds a company with any job but a Skipped one (a skipped job that was applied holds it too)', () => {
    const r = run([
      job('1', { company: 'Acme', state: 'queued' }),
      job('2', { company: 'Globex Corp', state: 'failed' }),
      job('3', { company: 'Initech', state: 'skipped' }),
      job('4', { company: 'Hooli', state: 'skipped', applied: true }),
      job('5', { company: 'Confidential', state: 'needs' })
    ]);
    expect([...lineCompanies(r)].sort()).toEqual(['acme', 'globex', 'hooli']);
    expect(lineCompanies(null).size).toBe(0);
  });
});

describe('V5-177 the Auto bid line bids one job per company', () => {
  it('another job of the company that is applied, ready, needs you, waiting for its email or being worked on holds it', () => {
    for (const state of ['applied', 'ready', 'needs', 'waiting', 'working', 'resume'] as const) {
      const other = job('a', { state, company: 'Acme, Inc.' });
      expect(sameCompanyInLine(run([other, job('b')]), job('b'))).toBe(other);
    }
    // in line, failed or skipped: not an application (yet)
    for (const state of ['queued', 'failed', 'skipped'] as const) expect(sameCompanyInLine(run([job('a', { state }), job('b')]), job('b'))).toBeNull();
    // a skipped job that turned out applied holds it
    expect(sameCompanyInLine(run([job('a', { state: 'skipped', applied: true }), job('b')]), job('b'))?.jobId).toBe('a');
    // another company, no real company, the job itself
    expect(sameCompanyInLine(run([job('a', { state: 'needs', company: 'Acme Analytics' }), job('b')]), job('b'))).toBeNull();
    expect(sameCompanyInLine(run([job('a', { state: 'needs', company: 'Unknown company' })]), job('b', { company: 'Unknown company' }))).toBeNull();
    expect(sameCompanyInLine(run([job('b', { state: 'needs' })]), job('b'))).toBeNull();
  });

  it('adding several jobs of one company: the later ones are named (the first one of each company is bid)', () => {
    const add = (id: string, company: string, force?: boolean) => ({ jobId: id, title: `T-${id}`, company, url: 'https://jobs.lever.co/x/1', ...(force ? { force } : {}) });
    expect(companyRepeats(null, [add('a', 'Acme'), add('b', 'ACME, Inc.'), add('c', 'Globex'), add('d', 'Unknown company'), add('e', 'Unknown company')])).toEqual([{ title: 'T-b', company: 'ACME, Inc.' }]);
    // a job of the company in the line already (not failed / skipped); the same job added again does not count
    const r = run([job('a', { state: 'needs' }), job('g', { company: 'Globex', state: 'failed' })]);
    expect(companyRepeats(r, [add('a', 'Acme'), add('x', 'Acme'), add('y', 'Globex')])).toEqual([{ title: 'T-x', company: 'Acme' }]);
  });

  it('its turn: skipped (not deleted) while another job of the company waits for you; bid when that one failed; "Again" bids it anyway, added again from Todo does not', async () => {
    const { inside, line } = await make(run([job('a', { state: 'needs', title: 'Data Analyst' }), job('b', { readyResumeId: 'pdf1', url: 'https://www.linkedin.com/jobs/view/1' })]));
    const b = line.jobs[1]!;
    await inside.turn(b);
    expect(b.state).toBe('skipped');
    expect(b.reason).toBe('Another job of Acme is in this line: "Data Analyst" (Needs you). One application per company: this one is not bid. Press "Again" to bid it anyway.');
    expect(posted.some((p) => p.path.endsWith('/dismiss'))).toBe(false);

    // the other one failed: this one goes on (here it stops at the LinkedIn link, past the company checks)
    const failed = await make(run([job('a', { state: 'failed' }), job('b', { readyResumeId: 'pdf1', url: 'https://www.linkedin.com/jobs/view/1' })]));
    const b2 = failed.line.jobs[1]!;
    await failed.inside.turn(b2);
    expect(b2.reason).toMatch(/^LinkedIn is not supported/);

    // "Again" by a person (force + companyOk): bid anyway
    const again = await make(run([job('a', { state: 'needs' }), job('b', { readyResumeId: 'pdf1', url: 'https://www.linkedin.com/jobs/view/1', force: true, companyOk: true })]));
    const b3 = again.line.jobs[1]!;
    await again.inside.turn(b3);
    expect(b3.reason).toMatch(/^LinkedIn is not supported/);

    // added again from the Todo / Jobs tab (force only, as rerun sets it): still one application per company
    const readded = await make(run([job('a', { state: 'needs' }), job('b', { readyResumeId: 'pdf1', url: 'https://www.linkedin.com/jobs/view/1', force: true })]));
    const b4 = readded.line.jobs[1]!;
    await readded.inside.turn(b4);
    expect(b4.reason).toMatch(/^Another job of Acme is in this line/);
  });

  it('"Again" marks the job so the company rule lets it through; adding a finished job again does not', async () => {
    const { b, line } = await make(run([job('s', { state: 'skipped', reason: 'Another job of Acme is in this line' })], { status: 'done' }));
    await (b as unknown as { again(j: BidJob): Promise<unknown> }).again(line.jobs[0]!);
    expect(line.jobs[0]).toMatchObject({ state: 'queued', force: true, companyOk: true });

    const re = await make(run([job('s', { state: 'skipped', companyOk: true })], { status: 'done' }));
    await re.b.agentView();
    await (re.b as unknown as { start(p: string, n: string, j: unknown[]): Promise<unknown> }).start('p', 'Pat', [{ jobId: 's', title: 'T-s', company: 'Acme', url: 'https://jobs.lever.co/acme/1' }]);
    expect(re.line.jobs[0]).toMatchObject({ state: 'queued', force: true });
    expect(re.line.jobs[0]!.companyOk).toBeUndefined();
  });

  it('the resume queue answers "company already applied": skipped and deleted; with "Again" its resume is made anyway', async () => {
    const { inside, line } = await make(run([job('b'), job('c', { force: true, companyOk: true })]));
    const [b, c] = line.jobs as [BidJob, BidJob];
    expect(await inside.resumeStep(b)).toBe(false);
    expect(b.state).toBe('skipped');
    expect(b.reason).toMatch(/^Already applied to Acme, Inc\. \("Data Analyst"\): this company is not bid again\. Deleted: 1 resume\(s\) removed/);
    expect(posted.some((p) => p.path === '/api/jobs/b/dismiss')).toBe(true);

    task = { id: 't9', status: 'ready', readyResumeId: 'pdf9', resumeVersionId: 'v9', lastError: null, applicationStatus: null, applyUrl: 'https://jobs.lever.co/acme/2', jobUrl: 'https://jobright.ai/jobs/info/2' };
    expect(await inside.resumeStep(c)).toBe(true);
    expect(c).toMatchObject({ taskId: 't9', readyResumeId: 'pdf9', url: 'https://jobs.lever.co/acme/2' });
    expect(posted.filter((p) => p.path === '/api/tasks').map((p) => !!p.body.force)).toEqual([false, false, true]);
    expect(c.log.map((l) => l.text).join(' ')).toMatch(/Its company is applied to already, done anyway \(you asked\)/);
  });
});

describe('V7 the Auto bid tab is a queue: claims on the server', () => {
  type Priv = {
    start(p: string, n: string, j: unknown[], o?: { agent?: boolean }): Promise<{ added: number; warnings: string[] }>;
    onPanel(m: unknown): Promise<unknown>;
  };
  const sj = (id: string) => ({ jobId: id, title: `T-${id}`, company: `Co-${id}`, url: `https://jobs.lever.co/x/${id}` });
  const paths = (p: string) => posted.filter((x) => x.path === p).map((x) => x.body);

  it('sent by you: held on the server (they leave the Jobs list); a job in another computer\'s line is not added; all taken = refused', async () => {
    const { b } = await make(run([], { status: 'done' }));
    elsewhere = new Set(['y']);
    const r = await (b as unknown as Priv).start('p', 'Pat', [sj('x'), sj('y')]);
    expect(paths('/api/agent/hold')).toEqual([{ profileId: 'p', jobIds: ['x', 'y'] }]);
    expect(r.warnings.join(' ')).toMatch(/1 job\(s\) are in another computer's Auto bid line/);
    expect((await b.agentView())!.jobs.map((j) => j.jobId)).toEqual(['x']);
    await expect((b as unknown as Priv).start('p', 'Pat', [sj('y')])).rejects.toThrow(/another computer's Auto bid line/);
  });

  it('the agent\'s own jobs are not held again (it claimed them)', async () => {
    const { b } = await make(run([], { status: 'done' }));
    await (b as unknown as Priv).start('p', 'Pat', [sj('x')], { agent: true });
    expect(paths('/api/agent/hold')).toEqual([]);
  });

  it('× (remove) and Delete release the claim: the job is back in the Jobs list', async () => {
    const { b } = await make(run([job('a', { state: 'failed' }), job('d', { state: 'failed' })]));
    await (b as unknown as Priv).onPanel({ type: 'bid-remove', jobId: 'a' });
    expect(paths('/api/agent/release')).toEqual([{ profileId: 'p', jobIds: ['a'] }]);
    expect((await b.agentView())!.jobs.map((j) => j.jobId)).toEqual(['d']);
  });

  it('given up by the agent: the server marks it (with the reason) before the job leaves the line; never an applied or working job', async () => {
    const { b, line } = await make(run([job('f', { state: 'failed', byAgent: true }), job('w', { byAgent: true }), job('ap', { state: 'needs', applied: true })]));
    line.jobs[1]!.state = 'working'; // being worked on now (a line just loaded has none)
    expect(await b.agentGiveUp('f', 'Auto bid failed twice: X.')).toBe(true);
    expect(paths('/api/agent/release')).toEqual([{ profileId: 'p', jobIds: ['f'], gaveUp: { reason: 'Auto bid failed twice: X.' } }]);
    expect(await b.agentGiveUp('w', 'r')).toBe(false);
    expect(await b.agentGiveUp('ap', 'r')).toBe(false);
    expect((await b.agentView())!.jobs.map((j) => j.jobId)).toEqual(['w', 'ap']);
  });

  it('claims kept fresh: the jobs still in the line, at most every 30 min', async () => {
    const { b } = await make(run([job('q'), job('n', { state: 'needs' }), job('ap', { state: 'applied', applied: true }), job('s', { state: 'skipped' })]));
    await b.refreshClaims();
    await b.refreshClaims();
    expect(paths('/api/agent/refresh')).toEqual([{ profileId: 'p', jobIds: ['q', 'n'] }]);
  });
});
