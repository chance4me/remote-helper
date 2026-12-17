/**
 * V6-13 the Auto bid line's side of the agent (src/bid/bid-runner.ts): it never starts a paused or stopped line and
 * never puts a job of the line back in it; it marks the agent's jobs; it closes only Needs-you / Failed tabs; its
 * automatic "Again" is not forced and never starts a paused line; its pause is quiet and lifted only by itself; a
 * resume marked "needs review" stops an agent job ("Again" goes on with that resume); "Open tab" opens a closed
 * job tab again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BidJob, BidRun, BidStartJob } from '../src/bid/plan';

const store: Record<string, unknown> = {};
const removed: number[] = [];
const created: Array<{ windowId?: number; url?: string; active?: boolean }> = [];
const notes: string[] = [];
let openTabs: number[] = [];
let task: Record<string, unknown> = {};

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
    query: async (q: { url?: string } = {}) => (q.url ? [] : openTabs.map((id) => ({ id, url: `https://site/${id}` }))),
    get: async () => null,
    update: async () => null,
    create: async (o: { windowId?: number; url?: string; active?: boolean }) => {
      created.push(o);
      return { id: 21, windowId: o.windowId };
    },
    remove: async (id: number) => void removed.push(id)
  },
  windows: { get: async () => null, create: async () => ({ id: 9 }), update: async () => ({}) },
  runtime: { onStartup: { addListener: () => undefined }, onMessage: { addListener: () => undefined }, getURL: (p: string) => p },
  alarms: { onAlarm: { addListener: () => undefined }, create: () => undefined, clear: async () => true },
  notifications: { create: (_id: string, o: { title: string }) => void notes.push(o.title) }
});
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
vi.stubGlobal('fetch', async (url: string) => {
  const u = new URL(url);
  if (u.pathname.startsWith('/api/profiles/')) return json({ profile: { email: 'pat@outlook.com', hasSitePassword: true, fields: { phone: '1', city: 'x', state: 'y' } } });
  if (u.pathname.startsWith('/api/tasks/')) return json({ task });
  return json({ error: { code: 'NOT_FOUND', message: 'no route' } }, 404);
});

vi.useFakeTimers(); // the line's own timers never fire here
const { BidRunner } = await import('../src/bid/bid-runner');

const job = (id: string, patch: Partial<BidJob> = {}): BidJob => ({ jobId: id, title: `T-${id}`, company: 'Acme', url: 'https://x.com/j', state: 'queued', note: '', updatedAt: 0, log: [], ...patch });
const run = (jobs: BidJob[], patch: Partial<BidRun> = {}): BidRun => ({ id: 'r', profileId: 'p', profileName: 'Pat', email: 'pat@outlook.com', createdAt: 0, status: 'running', message: '', groups: {}, jobs, ...patch });
const add = (id: string): BidStartJob => ({ jobId: id, title: `T-${id}`, company: 'Acme', url: `https://jobright.ai/jobs/info/${id}` });
const af = { bidLog: () => undefined, bidStop: () => undefined, bidForget: () => undefined, bidLink: async () => undefined, bidAsk: async () => null, bidActivity: () => null, bidReport: () => ({ fields: [], log: [] }) };
type Inside = { ticking: boolean; resumeStep(j: BidJob): Promise<boolean>; again(j: BidJob, auto?: boolean): Promise<unknown>; onPanel(m: unknown): Promise<unknown> };

/** A line as Chrome starts it from what was saved; its next steps never start by themselves here. */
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
  removed.length = 0;
  created.length = 0;
  notes.length = 0;
  openTabs = [];
});

describe('V6-13 the Auto bid line and the agent', () => {
  it('adding: never starts a paused or stopped line, never re-runs a job of the line, marks the agent\'s jobs', async () => {
    const paused = await make(run([job('a', { state: 'needs' })], { status: 'paused', problem: { code: 'MAIL_LOGIN', text: 'Outlook is not logged in.', at: 0 } }));
    await expect(paused.b.agentAdd('p', 'Pat', [add('x')])).rejects.toMatchObject({ code: 'CONFLICT', message: 'The Auto bid line is paused: Outlook is not logged in.' });
    expect(paused.line.jobs.map((j) => j.jobId)).toEqual(['a']);
    expect(paused.line.status).toBe('paused');

    const stopped = await make(run([job('a', { state: 'needs' })], { status: 'stopped' }));
    await expect(stopped.b.agentAdd('p', 'Pat', [add('x')])).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/stopped: press Resume in the Bid tab/) });

    const done = await make(run([job('a', { state: 'needs', reason: 'Fix me' })], { status: 'done' }));
    expect(await done.b.agentAdd('p', 'Pat', [add('a')])).toMatchObject({ added: 0 });
    expect(done.line.jobs[0]).toMatchObject({ state: 'needs', reason: 'Fix me' });
    expect(await done.b.agentAdd('p', 'Pat', [add('a'), add('x')])).toMatchObject({ added: 1 });
    expect(done.line.status).toBe('running');
    expect(done.line.jobs.map((j) => [j.jobId, j.state, !!j.byAgent])).toEqual([
      ['a', 'needs', false],
      ['x', 'queued', true]
    ]);
  });

  it('closing tabs: only Needs-you / Failed ones; the job stays, with a note', async () => {
    openTabs = [5, 6, 7];
    const { b, line } = await make(run([job('n', { state: 'needs', tabId: 5 }), job('f', { state: 'failed', tabId: 6 }), job('r', { state: 'ready', tabId: 7 })], { status: 'done' }));
    expect(await b.agentCloseTabs(['n', 'f', 'r'], 'Tab closed by the Auto agent.')).toBe(2);
    expect(removed).toEqual([5, 6]);
    expect(line.jobs.map((j) => [j.jobId, j.state, j.tabId ?? null])).toEqual([
      ['n', 'needs', null],
      ['f', 'failed', null],
      ['r', 'ready', 7]
    ]);
    expect(line.jobs[0]!.note).toBe('Tab closed by the Auto agent.');
  });

  it('the automatic "Again": never while the line is paused, once only, not forced', async () => {
    const failed = () => job('f', { state: 'failed', byAgent: true, finishedAt: 1, reason: 'The page did not load.' });
    const paused = await make(run([failed()], { status: 'paused', problem: { code: 'NETWORK', text: 'No internet.', at: 0 } }));
    expect(await paused.b.agentRetry('f')).toBe(false);
    expect(paused.line.jobs[0]!.state).toBe('failed');

    const { b, line } = await make(run([failed()], { status: 'done' }));
    expect(await b.agentRetry('f')).toBe(true);
    expect(line.jobs[0]).toMatchObject({ state: 'queued', autoRetried: true, front: true });
    expect(line.jobs[0]!.force).toBeUndefined(); // a job applied meanwhile is not done again
    expect(line.status).toBe('running');
    line.jobs[0]!.state = 'failed';
    expect(await b.agentRetry('f')).toBe(false); // once only
  });

  it('its pause is quiet (the agent notifies) and only its own pause is lifted by it', async () => {
    const { b, line } = await make(run([job('q')]));
    expect(await b.agentPauseLine({ code: 'AGENT_FAILS', text: 'Paused by the Auto agent: 3 jobs in a row Failed.', at: 1, retryAt: 2 })).toBe(true);
    expect(line).toMatchObject({ status: 'paused', problem: { code: 'AGENT_FAILS' } });
    expect(notes).toEqual([]);
    await b.agentResumeLine('NETWORK');
    expect(line.status).toBe('paused');
    await b.agentResumeLine('AGENT_FAILS');
    expect(line).toMatchObject({ status: 'running', problem: null });

    const byYou = await make(run([job('q')], { status: 'paused', problem: null }));
    expect(await byYou.b.agentPauseLine({ code: 'AGENT_FAILS', text: 'x', at: 1 })).toBe(false);
    await byYou.b.agentResumeLine('AGENT_FAILS');
    expect(byYou.line.status).toBe('paused');
  });

  it('a resume marked "needs review" stops an agent job in Needs you (a person\'s job goes on); "Again" goes on with that resume', async () => {
    task = { id: 't1', status: 'needs_review', pdfFileId: 'pdf1', docxFileId: null, resumeVersionId: 'v1', lastError: null, applicationStatus: null, applyUrl: 'https://jobs.lever.co/x/1', jobUrl: 'https://jobright.ai/jobs/info/1' };
    const { inside, line } = await make(run([job('a', { byAgent: true, taskId: 't1' }), job('m', { taskId: 't1' })]));
    const [a, m] = line.jobs as [BidJob, BidJob];
    expect(await inside.resumeStep(a)).toBe(false);
    expect(a).toMatchObject({ state: 'needs', reviewStop: true, taskId: 't1', url: 'https://jobs.lever.co/x/1' });
    expect(a.pdfFileId).toBeUndefined();
    expect(a.reason).toMatch(/marked "needs review": the Auto agent does not apply with it/);
    expect(await inside.resumeStep(m)).toBe(true);
    expect(m.pdfFileId).toBe('pdf1');

    await inside.again(a);
    expect(a).toMatchObject({ state: 'queued', force: true, taskId: 't1' });
    expect(a.reviewStop).toBeUndefined();
    expect(await inside.resumeStep(a)).toBe(true);
    expect(a.pdfFileId).toBe('pdf1');
  });

  it('"Open tab" on a job whose tab was closed opens its last page again (only when asked to, only for a job left for you)', async () => {
    const { inside, line } = await make(
      run([job('n', { state: 'needs', lastUrl: 'https://jobs.lever.co/x/1/apply' }), job('ok', { state: 'applied' })], { status: 'done' })
    );
    await expect(inside.onPanel({ type: 'bid-focus', jobId: 'n' })).rejects.toMatchObject({ message: 'This job has no tab (yet).' });
    await expect(inside.onPanel({ type: 'bid-focus', jobId: 'ok', reopen: true })).rejects.toMatchObject({ message: 'This job has no tab (yet).' });
    expect(await inside.onPanel({ type: 'bid-focus', jobId: 'n', reopen: true })).toEqual({ reopened: true });
    expect(created).toEqual([{ windowId: 9, url: 'https://jobs.lever.co/x/1/apply', active: true }]);
    expect(line.jobs[0]).toMatchObject({ tabId: 21, lostTab: false, note: expect.stringMatching(/Tab opened again on its last page/) });
  });
});
