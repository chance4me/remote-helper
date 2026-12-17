/**
 * V6-7 … V6-11: the Auto agent's decisions (src/bid/agent-plan.ts, docs/PLAN-v6-agent.md), pure: the rhythm and
 * the working hours, the room in the line and when it waits, which jobs it takes, the housekeeping (tabs, retries,
 * the failure streak, the list kept short), and its copy of the Jobs tab filters.
 */
import { describe, expect, it } from 'vitest';
import type { AutobidSite } from 'resume-helper-shared';
import {
  AGENT,
  chooseJobs,
  clockText,
  failedInARow,
  inWorkHours,
  lineBlock,
  lineLoad,
  localDay,
  localMidnight,
  nextEvery,
  nextWorkStart,
  rememberAdded,
  retriesDue,
  roomFor,
  sentence,
  tabsToClose,
  untilText,
  type AgentCandidate
} from '../src/bid/agent-plan';
import { DEFAULT_FILTERS, filtersText, jobListParams } from '../src/common/job-filters';
import { pruneFinished, resumeNext, type BidJob, type BidRun, type TaskInfo } from '../src/bid/plan';

const MIN = 60_000;
const HOUR = 60 * MIN;
const job = (id: string, patch: Partial<BidJob> = {}): BidJob => ({ jobId: id, title: `T-${id}`, company: 'Acme', url: 'https://x.com/j', state: 'queued', note: '', updatedAt: 0, log: [], ...patch });
const run = (jobs: BidJob[], patch: Partial<BidRun> = {}): BidRun => ({ id: 'r', profileId: 'p', profileName: 'Pat', email: 'p@outlook.com', createdAt: 0, status: 'running', message: '', groups: {}, jobs, ...patch });
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

describe('V6-7 rhythm, working hours, the day', () => {
  it('every 5 min while new jobs come; 10, 15, 30 when a round finds nothing new; back to 5 at once', () => {
    expect(nextEvery(5, true)).toBe(5);
    expect(nextEvery(5, false)).toBe(10);
    expect(nextEvery(10, false)).toBe(15);
    expect(nextEvery(15, false)).toBe(30);
    expect(nextEvery(30, false)).toBe(30);
    expect(nextEvery(30, true)).toBe(5);
  });

  it('works from 07:00 to 23:00 on this computer; the next start is today or tomorrow 07:00', () => {
    expect(inWorkHours(at(7, 6, 59))).toBe(false);
    expect(inWorkHours(at(7, 7, 0))).toBe(true);
    expect(inWorkHours(at(7, 22, 59))).toBe(true);
    expect(inWorkHours(at(7, 23, 0))).toBe(false);
    expect(nextWorkStart(at(7, 5, 0))).toEqual(at(7, 7, 0));
    expect(nextWorkStart(at(7, 10, 0))).toEqual(at(8, 7, 0));
    expect(nextWorkStart(at(7, 23, 30))).toEqual(at(8, 7, 0));
    expect(nextWorkStart(at(31, 23, 30))).toEqual(new Date(2027, 0, 1, 7, 0));
  });

  it('the day and its midnight (the daily limit counts from it); times as the card shows them', () => {
    expect(localDay(at(7, 0, 5))).toBe('2026-12-07');
    expect(localMidnight(at(7, 15, 30))).toEqual(at(7, 0, 0));
    expect(clockText(at(7, 7, 5))).toBe('07:05');
    const now = at(7, 10).getTime();
    expect(untilText(now + 4.2 * MIN, now)).toBe('in 5 min');
    expect(untilText(now + MIN, now)).toBe('in 1 min');
    expect(untilText(now - 1, now)).toBe('now');
    expect(sentence('The line is paused (Bid tab: Resume)')).toBe('The line is paused (Bid tab: Resume).');
    expect(sentence('Outlook is not logged in.')).toBe('Outlook is not logged in.');
  });
});

describe('V6-8 room in the line, and when the agent waits', () => {
  it('room = 10 minus the jobs waiting or worked on, never past what is left of today\'s 100', () => {
    expect(lineLoad(null)).toEqual({ waiting: 0, aside: 0 });
    const r = run([
      job('q1'),
      job('q2'),
      job('q3'),
      job('r1', { state: 'resume' }),
      job('w1', { state: 'working' }),
      job('a1', { state: 'waiting' }),
      job('a2', { state: 'waiting' }),
      ...['n1', 'n2', 'n3', 'n4'].map((id) => job(id, { state: 'needs' })),
      job('ok', { state: 'applied' })
    ]);
    expect(lineLoad(r)).toEqual({ waiting: 5, aside: 2 });
    expect(roomFor({ waiting: 5, aside: 2 }, 0)).toBe(5);
    expect(roomFor({ waiting: 10, aside: 0 }, 0)).toBe(0);
    expect(roomFor({ waiting: 2, aside: 1 }, 95)).toBe(2);
    expect(roomFor({ waiting: 0, aside: 0 }, AGENT.dailyCap)).toBe(0);
    expect(roomFor({ waiting: 0, aside: 0 }, 130)).toBe(0);
  });

  it('it never starts a paused or stopped line, and waits while another profile\'s line is going', () => {
    expect(lineBlock(null, 'p')).toBeNull();
    expect(lineBlock(run([job('a')]), 'p')).toBeNull();
    expect(lineBlock(run([job('a', { state: 'applied' })], { status: 'done' }), 'p')).toBeNull();
    expect(lineBlock(run([job('a')], { status: 'paused', problem: { code: 'MAIL_LOGIN', text: 'Outlook is not logged in.', at: 0 } }), 'p')).toBe(
      'The Auto bid line is paused: Outlook is not logged in.'
    );
    expect(lineBlock(run([job('a')], { status: 'paused' }), 'p')).toMatch(/paused \(Bid tab: Resume\)/);
    expect(lineBlock(run([job('a')], { status: 'stopped' }), 'p')).toMatch(/stopped: press Resume in the Bid tab/);
    const other = { profileId: 'q', profileName: 'Quinn' };
    expect(lineBlock(run([job('a')], other), 'p')).toMatch(/busy with Quinn's jobs/);
    expect(lineBlock(run([job('a')], { ...other, status: 'paused' }), 'p')).toMatch(/busy with Quinn's jobs/);
    // finished or stopped: replaced, as when a person starts Auto bid for another profile
    expect(lineBlock(run([job('a', { state: 'needs' })], { ...other, status: 'running' }), 'p')).toBeNull();
    expect(lineBlock(run([job('a')], { ...other, status: 'stopped' }), 'p')).toBeNull();
  });
});

describe('V6-9 which jobs: allowed sites, 3 days, never twice, newest first', () => {
  const now = at(7, 12).getTime();
  const SITES: AutobidSite[] = [
    ...['greenhouse', 'ashby', 'lever', 'workday', 'gusto'].map((p, i) => ({ id: `s${i}`, pattern: p, kind: 'allow' as const, enabled: true, note: '' })),
    { id: 'b', pattern: 'badco', kind: 'block', enabled: true, note: '' },
    { id: 'off', pattern: 'rippling', kind: 'allow', enabled: false, note: '' }
  ];
  const cand = (id: string, applyUrl: string | null, ageH: number, patch: Partial<AgentCandidate> = {}): AgentCandidate => ({
    id,
    url: `https://jobright.ai/jobs/info/${id}`,
    title: `T${id}`,
    company: `C${id}`,
    applyUrl,
    postedAt: new Date(now - ageH * HOUR).toISOString(),
    createdAt: new Date(now - ageH * HOUR).toISOString(),
    taskStatus: null,
    applicationStatus: null,
    ...patch
  });

  it('keeps allowed links (also Greenhouse hidden on a company site), Block wins, no link = no; newest posted first', () => {
    const list = [
      cand('a', 'https://job-boards.greenhouse.io/acme/jobs/1', 5),
      cand('b', 'https://www.acme.com/careers?gh_jid=123', 1),
      cand('c', 'https://jobs.ashbyhq.com/acme/1', 2),
      cand('d', 'https://app.rippling.com/acme/1', 1),
      cand('e', 'https://jobs.lever.co/badco/1', 1),
      cand('f', 'https://acme.wd5.myworkdayjobs.com/x/job/1', 80),
      cand('g', null, 1),
      cand('h', 'https://job-boards.greenhouse.io/acme/jobs/8', 3),
      cand('i', 'https://job-boards.greenhouse.io/acme/jobs/9', 4),
      cand('j', 'https://job-boards.greenhouse.io/acme/jobs/10', 2, { taskStatus: 'queued' }),
      cand('k', 'https://jobs.gusto.com/x/1', 10, { postedAt: null })
    ];
    const c = chooseJobs(list, { sites: SITES, inLine: new Set(['h']), added: new Set(['i']), now });
    expect(c.picked.map((j) => j.id)).toEqual(['b', 'c', 'a', 'k']);
    expect({ notSite: c.notSite, tooOld: c.tooOld, known: c.known }).toEqual({ notSite: 3, tooOld: 1, known: 3 });
  });

  it('remembers what it added (never twice), newest last, at most the limit', () => {
    expect(rememberAdded(['x', 'y'], ['y', 'z'])).toEqual(['x', 'y', 'z']);
    expect(rememberAdded(['x', 'y'], ['y', 'z'], 2)).toEqual(['y', 'z']);
  });
});

describe('V6-10 housekeeping: tabs, the automatic Again, 3 Failed in a row, the list kept short', () => {
  const now = at(7, 12).getTime();

  it('Needs-you / Failed tabs close after 30 min, never one in use, never a Ready one', () => {
    const r = run([
      job('n1', { state: 'needs', tabId: 1, finishedAt: now - 40 * MIN }),
      job('n2', { state: 'needs', tabId: 2, finishedAt: now - 20 * MIN }),
      job('f1', { state: 'failed', tabId: 3, finishedAt: now - 35 * MIN }),
      job('r1', { state: 'ready', tabId: 4, finishedAt: now - 60 * MIN }),
      job('n3', { state: 'needs', finishedAt: now - 60 * MIN })
    ]);
    expect(tabsToClose(r, now, new Set([3])).map((j) => j.jobId)).toEqual(['n1']);
    expect(tabsToClose(r, now).map((j) => j.jobId)).toEqual(['n1', 'f1']);
  });

  it('more than 10 such tabs: the oldest close too (not the one in use)', () => {
    const r = run(Array.from({ length: 12 }, (_, i) => job(`n${i + 1}`, { state: 'needs', tabId: 100 + i, finishedAt: now - (i + 1) * MIN })));
    expect(tabsToClose(r, now).map((j) => j.jobId)).toEqual(['n12', 'n11']);
    expect(tabsToClose(r, now, new Set([111])).map((j) => j.jobId)).toEqual(['n11', 'n10']);
  });

  it('one automatic Again for a Failed agent job, 30 min after it failed', () => {
    const r = run([
      job('f1', { state: 'failed', byAgent: true, finishedAt: now - 31 * MIN }),
      job('f2', { state: 'failed', byAgent: true, finishedAt: now - 10 * MIN }),
      job('f3', { state: 'failed', byAgent: true, autoRetried: true, finishedAt: now - 60 * MIN }),
      job('f4', { state: 'failed', finishedAt: now - 60 * MIN }),
      job('f5', { state: 'failed', byAgent: true, applied: true, finishedAt: now - 60 * MIN }),
      job('n1', { state: 'needs', byAgent: true, finishedAt: now - 60 * MIN })
    ]);
    expect(retriesDue(r, now).map((j) => j.jobId)).toEqual(['f1']);
  });

  it('the last 3 agent jobs Failed (since it started / went on): their reasons; anything else in between: no', () => {
    const since = now - HOUR;
    const f = (id: string, ago: number, patch: Partial<BidJob> = {}) => job(id, { state: 'failed', byAgent: true, finishedAt: now - ago * MIN, reason: `R-${id}`, ...patch });
    expect(failedInARow(run([f('a', 30), f('b', 20), f('c', 10)]), since)).toEqual(['R-c', 'R-b', 'R-a']);
    expect(failedInARow(run([f('a', 30), f('b', 20), f('c', 10, { state: 'applied' })]), since)).toBeNull();
    expect(failedInARow(run([f('a', 90), f('b', 20), f('c', 10)]), since)).toBeNull();
    expect(failedInARow(run([f('a', 30), f('b', 20, { byAgent: false }), f('c', 10)]), since)).toBeNull();
    expect(failedInARow(run([f('a', 30), f('b', 20), f('c', 10), job('q')]), since)).toEqual(['R-c', 'R-b', 'R-a']);
  });

  it('the newest 150 finished jobs stay; older ones leave, never one with an open or lost tab, never one in line', () => {
    const old = Array.from({ length: 200 }, (_, i) => job(`d${i}`, { state: 'applied', finishedAt: i }));
    const r = run([...old, job('tab', { state: 'needs', tabId: 9, finishedAt: -5 }), job('lost', { state: 'needs', lostTab: true, finishedAt: -5 }), job('q')]);
    expect(pruneFinished(r, AGENT.keepFinished)).toBe(50);
    expect(r.jobs).toHaveLength(153);
    expect(r.jobs.some((j) => j.jobId === 'd0' || j.jobId === 'd49')).toBe(false);
    expect(r.jobs.some((j) => j.jobId === 'd50')).toBe(true);
    expect(r.jobs.map((j) => j.jobId).slice(-3)).toEqual(['tab', 'lost', 'q']);
  });
});

describe('V6-11 the agent\'s copy of the Jobs tab filters; the "needs review" mark', () => {
  it('asks the server exactly what pressing "Filter" asks (with the fixed rules)', () => {
    const f = { q: ' engineer ', site: 'greenhouse', postedWithinDays: '3', foundedMin: '2015', size: '1-500' };
    expect(Object.fromEntries(jobListParams(f, 'prof-1'))).toEqual({
      limit: '300',
      profileId: 'prof-1',
      q: 'engineer',
      site: 'greenhouse',
      postedWithinDays: '3',
      foundedMin: '2015',
      employeesMin: '1',
      employeesMax: '500',
      workModel: 'remote',
      includeUnknown: '1',
      hideApplied: '1',
      hideAppliedCompany: '1',
      hideGenerated: '1',
      hideResumeDeleted: '1'
    });
    expect(Object.fromEntries(jobListParams(DEFAULT_FILTERS, null))).toEqual({ limit: '300', workModel: 'remote', includeUnknown: '1' });
    expect(filtersText(DEFAULT_FILTERS)).toBe('no filters');
    expect(filtersText(f)).toBe('"engineer" · site greenhouse · posted within 3 day(s) · founded ≥ 2015 · 1-500 employees');
  });

  it('a resume marked "needs review" is told apart (the agent does not apply with it)', () => {
    const t: TaskInfo = { id: 't', status: 'needs_review', pdfFileId: 'f', lastError: null, applicationStatus: null, applyUrl: 'https://jobs.lever.co/x/1', jobUrl: 'https://jobright.ai/jobs/info/1' };
    expect(resumeNext(t)).toEqual({ kind: 'ready', url: 'https://jobs.lever.co/x/1', review: true });
    expect(resumeNext({ ...t, status: 'ready' })).toEqual({ kind: 'ready', url: 'https://jobs.lever.co/x/1', review: false });
  });
});
