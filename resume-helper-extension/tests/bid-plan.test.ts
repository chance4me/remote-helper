import { describe, expect, it } from 'vitest';
import {
  appendJobs,
  upgradeSavedJob,
  closeStages,
  enterStage,
  expiredWaits,
  groupFor,
  isAppliedStatus,
  isFinished,
  jobLogText,
  pickNext,
  preflightWarnings,
  resumeNext,
  runProblem,
  runnerProblem,
  stalled,
  statusLine,
  unsupported,
  type BidJob,
  type BidRun,
  type TaskInfo
} from '../src/bid/plan';

const job = (id: string, patch: Partial<BidJob> = {}): BidJob => ({ jobId: id, title: `T-${id}`, company: 'Acme', url: 'https://acme.wd5.myworkdayjobs.com/job', state: 'queued', note: '', updatedAt: 0, log: [], ...patch });
const run = (jobs: BidJob[], patch: Partial<BidRun> = {}): BidRun => ({ id: 'r', profileId: 'p', profileName: 'P', email: 'p@outlook.com', createdAt: 0, status: 'running', message: '', groups: {}, jobs, ...patch });
const wait = (since: number, found?: { link?: string; code?: string }) => ({ kind: 'link' as const, since, deadline: since + 5 * 60_000, resendAt: 0, resent: true, found });

describe('V5-01 one job at a time, start to finish', () => {
  it('nothing starts while a job has its turn (resume or site)', () => {
    expect(pickNext(run([job('a', { state: 'resume' }), job('b')]), 25)).toBeNull();
    expect(pickNext(run([job('a', { state: 'working' }), job('b')]), 25)).toBeNull();
    expect(pickNext(run([job('a')], { status: 'paused' }), 25)).toBeNull();
  });

  it('order: a job whose email arrived, then a job put first (Again / paused), then the line', () => {
    const r = run([job('a'), job('b', { front: true }), job('c', { state: 'waiting', tabId: 3, wait: wait(0, { link: 'x' }) })]);
    expect(pickNext(r, 25)!.jobId).toBe('c');
    r.jobs[2]!.state = 'ready';
    expect(pickNext(r, 25)!.jobId).toBe('b');
    r.jobs[1]!.state = 'needs';
    expect(pickNext(r, 25)!.jobId).toBe('a');
  });

  it('a job set aside without its email does not block the line; the tab limit only stops NEW tabs', () => {
    const r = run([job('a', { state: 'waiting', tabId: 1, wait: wait(0) }), job('b')]);
    expect(pickNext(r, 25)!.jobId).toBe('b');
    const full = run([job('a', { state: 'ready', tabId: 1 }), job('b', { state: 'needs', tabId: 2 }), job('c'), job('d', { front: true, tabId: 4 })]);
    expect(pickNext(full, 2)!.jobId).toBe('d'); // it has its tab already
    full.jobs[3]!.state = 'ready';
    expect(pickNext(full, 3)).toBeNull();
    expect(pickNext(full, 4)!.jobId).toBe('c');
  });

  it('Auto bid during a run adds only new jobs to the end of the line', () => {
    const r = run([job('a')]);
    expect(appendJobs(r, [{ jobId: 'a', title: 'A', company: 'X', url: 'u' }, { jobId: 'b', title: 'B', company: 'X', url: 'u' }], 5)).toBe(1);
    expect(r.jobs.map((j) => j.jobId)).toEqual(['a', 'b']);
    expect(r.jobs[1]).toMatchObject({ state: 'queued', note: 'In line.' });
  });

  it('finished when nothing can move by itself; emails time out', () => {
    const r = run([job('a', { state: 'waiting', wait: wait(0) }), job('b', { state: 'waiting', wait: wait(-10 * 60_000) })]);
    expect(expiredWaits(r, 60_000).map((j) => j.jobId)).toEqual(['b']);
    expect(isFinished(r)).toBe(false);
    expect(isFinished(run([job('a', { state: 'ready' }), job('b', { state: 'skipped' }), job('c', { state: 'failed' })]))).toBe(true);
  });
});

describe('V5-02 steps of a job', () => {
  it('each new step closes the one before; a ready job shows unneeded steps as skipped', () => {
    const j = job('a');
    enterStage(j, 'resume');
    enterStage(j, 'apply');
    enterStage(j, 'fill');
    enterStage(j, 'check');
    expect(j.stages).toEqual({ resume: 'done', apply: 'done', fill: 'done', check: 'now' });
    closeStages(j, 'ready');
    expect(j.stages).toEqual({ resume: 'done', apply: 'done', account: 'skipped', email: 'skipped', fill: 'done', check: 'done' });
  });

  it('a stop marks the running step failed; setting aside marks the email step waiting', () => {
    const j = job('a');
    enterStage(j, 'apply');
    enterStage(j, 'account');
    enterStage(j, 'email');
    closeStages(j, 'waiting');
    expect(j.stages!.email).toBe('waiting');
    const expired = structuredClone(j);
    closeStages(expired, 'stopped'); // the email never came
    expect(expired.stages!.email).toBe('failed');
    enterStage(j, 'email');
    enterStage(j, 'fill');
    closeStages(j, 'stopped');
    expect(j.stages).toMatchObject({ apply: 'done', account: 'done', email: 'done', fill: 'failed' });
    expect(j.stages!.check).toBeUndefined();
  });
});

describe('V5-03 no-progress timer', () => {
  const limit = 60_000;
  it('stops after 60 s without progress', () => {
    expect(stalled(job('a', { lastProgressAt: 0 }), 61_000, limit)).toBe(false); // never started
    expect(stalled(job('a', { lastProgressAt: 1000 }), 50_000, limit)).toBe(false);
    expect(stalled(job('a', { lastProgressAt: 1000 }), 62_000, limit)).toBe(true);
  });
  it('the fill engine logging, its long steps (within their own limit), the email wait and a set-aside job count as progress', () => {
    const j = job('a', { lastProgressAt: 1000 });
    expect(stalled(j, 100_000, limit, { at: 90_000 })).toBe(false);
    expect(stalled(j, 100_000, limit, { at: 1000, busyUntil: 200_000 })).toBe(false);
    expect(stalled(j, 300_000, limit, { at: 1000, busyUntil: 200_000 })).toBe(true); // the long step went over its own limit
    expect(stalled(j, 100_000, limit, null, true)).toBe(false);
    expect(stalled({ ...j, state: 'waiting' }, 100_000, limit)).toBe(false);
  });
});

describe('V5-04 problems that stop every job pause the run', () => {
  it('DeepSeek / Outlook / server login problems wait for you; network problems retry by themselves', () => {
    expect(runProblem('LOGGED_OUT', 'x', 0)).toMatchObject({ code: 'LOGGED_OUT', text: expect.stringMatching(/DeepSeek is logged out/) });
    expect(runProblem('LOGGED_OUT', 'x', 0)!.retryAt).toBeUndefined();
    expect(runProblem('MAIL_LOGIN', 'Outlook is not logged in: log into p@outlook.com in the pinned Outlook tab.', 0)!.text).toBe(
      'Outlook is not logged in: log into p@outlook.com in the pinned Outlook tab, then press Resume.'
    );
    expect(runProblem('NETWORK', 'DeepSeek reported a network error.', 0)).toMatchObject({ retryAt: 120_000 });
    expect(runProblem('SERVER_OFFLINE', "Can't reach the server.", 0)!.retryAt).toBe(60_000);
  });
  it('job problems do not pause the run', () => {
    for (const code of ['EMPTY_ANSWER', 'TAB_CLOSED', 'VALIDATION', 'UNKNOWN', 'NOT_FOUND', null]) expect(runProblem(code, 'x')).toBeNull();
  });
  it('the resume runner switched off / logged out / human check', () => {
    const rs = { enabled: true, phase: 'idle', deepseek: 'ok' };
    expect(runnerProblem(rs)).toBeNull();
    expect(runnerProblem({ ...rs, phase: 'logged_out' })!.code).toBe('LOGGED_OUT');
    expect(runnerProblem({ ...rs, phase: 'waiting_human', deepseek: 'captcha' })!.code).toBe('CAPTCHA');
    expect(runnerProblem(null)).toBeNull();
  });
});

describe('V5-05 the resume step (same queue as hybrid)', () => {
  const t: TaskInfo = { id: 't', status: 'running', readyResumeId: null, lastError: null, applicationStatus: null, applyUrl: null, jobUrl: 'https://jobright.ai/jobs/info/1' };
  it('task -> next', () => {
    expect(resumeNext(t)).toEqual({ kind: 'wait' });
    expect(resumeNext({ ...t, status: 'queued' })).toEqual({ kind: 'wait' });
    expect(resumeNext({ ...t, status: 'ready', readyResumeId: 'f', applyUrl: 'https://boards.greenhouse.io/x/jobs/1' })).toEqual({ kind: 'ready', url: 'https://boards.greenhouse.io/x/jobs/1', review: false });
    expect(resumeNext({ ...t, status: 'needs_review', readyResumeId: 'f' })).toEqual({ kind: 'ready', url: 'https://jobright.ai/jobs/info/1', review: true });
    expect(resumeNext({ ...t, status: 'failed', lastError: 'DeepSeek timeout', lastErrorCode: 'TIMEOUT' })).toEqual({ kind: 'failed', text: 'failed: DeepSeek timeout', code: 'TIMEOUT' });
    expect(resumeNext({ ...t, status: 'ready', readyResumeId: 'f', applicationStatus: 'applied' })).toEqual({ kind: 'applied' });
    expect(resumeNext({ ...t, status: 'ready', readyResumeId: 'f', applicationStatus: 'saved' }).kind).toBe('ready');
  });
});

describe('V5-06 status line at the top of the side panel', () => {
  it('shows the job whose turn it is, its step and time', () => {
    const r = run([job('a', { state: 'ready' }), job('b', { state: 'working', stage: 'fill', startedAt: 1000, title: 'Senior Engineer' }), job('c')], { current: 'b' });
    expect(statusLine(r, 42_000)).toEqual({ tone: 'run', jobId: 'b', text: 'Auto bid 2/3 · Senior Engineer at Acme · Auto fill · 0:41' });
  });
  it('a paused run with a problem shows the problem; a finished run its result', () => {
    const p = run([job('a')], { status: 'paused', problem: { code: 'LOGGED_OUT', text: 'DeepSeek is logged out.', at: 0 } });
    expect(statusLine(p, 0)).toMatchObject({ tone: 'problem', text: 'Auto bid paused: DeepSeek is logged out.' });
    const d = run([job('a', { state: 'ready' }), job('b', { state: 'needs' }), job('c', { state: 'skipped' })], { status: 'done' });
    expect(statusLine(d, 0)!.text).toBe('Auto bid done: 1 ready to submit, 1 need you, 1 skipped.');
    expect(statusLine(null, 0)).toBeNull();
  });
});

describe('V5-07 job details: log file and checks before start', () => {
  it('the log has the result, steps, fields and timeline', () => {
    const j = job('a', {
      state: 'needs',
      reason: 'CAPTCHA',
      stages: { resume: 'done', apply: 'failed' },
      fields: [{ label: 'LinkedIn', value: '', source: '', status: 'skipped', required: false, note: 'Optional link' }],
      log: [{ at: 0, text: 'Clicked "Apply".', stage: 'apply' }]
    });
    const text = jobLogText(j, { profileName: 'P', email: 'p@outlook.com' });
    expect(text).toContain('Result: Needs you — CAPTCHA');
    expect(text).toContain('Apply form: failed');
    expect(text).not.toContain('Saved on the server');
    expect(text).toContain('[skipped] LinkedIn = (empty) — Optional link');
    expect(text).toMatch(/\[Apply form\] Clicked "Apply"\./);
  });
  it('warns about a missing job-site password and missing contact data', () => {
    expect(preflightWarnings({ hasSitePassword: true, fields: { phone: '1', city: 'x', state: 'FL' } })).toEqual([]);
    const w = preflightWarnings({ hasSitePassword: false, fields: { phone: '', city: 'x' } });
    expect(w[0]).toMatch(/job-site password/);
    expect(w[1]).toBe('The profile has no phone, state: forms will ask you for it.');
  });
});

describe('V5-08 tab groups, unsupported sites, applied', () => {
  it('maps states to groups; LinkedIn is skipped; "saved" is not applied', () => {
    expect(groupFor('ready')).toBe('ready');
    expect(groupFor('failed')).toBe('needs');
    expect(groupFor('resume')).toBe('working');
    expect(groupFor('skipped')).toBeNull();
    expect(unsupported('https://www.linkedin.com/jobs/view/1')).toMatch(/LinkedIn/);
    expect(unsupported('https://acme.wd5.myworkdayjobs.com/x')).toBeNull();
    expect(isAppliedStatus('saved')).toBe(false);
    expect(isAppliedStatus('screening')).toBe(true);
  });
});

describe('V5-09 Auto bid from the Todo tab reuses the resume', () => {
  it('a job with its resume skips "Making resume"', () => {
    const r = run([]);
    appendJobs(r, [{ jobId: 'a', title: 'A', company: 'X', url: 'u', taskId: 't1', readyResumeId: 'f1', resumeVersionId: 'v1' }], 0);
    expect(r.jobs[0]).toMatchObject({ taskId: 't1', readyResumeId: 'f1', stages: { resume: 'done' }, state: 'queued' });
  });

  it('a line saved by the old version (server PDF file ids) points at the finished resume', () => {
    const old = (extra: Record<string, unknown>) => ({ jobId: 'a', title: 'A', company: 'X', url: 'u', state: 'queued', note: '', updatedAt: 0, log: [], ...extra }) as never;
    const withPdf = upgradeSavedJob(old({ pdfFileId: 'file1', docxFileId: 'file2', resumeVersionId: 'v1' }));
    expect(withPdf.readyResumeId).toBe('v1');
    expect(withPdf).not.toHaveProperty('pdfFileId');
    expect(withPdf).not.toHaveProperty('docxFileId');
    expect(upgradeSavedJob(old({ pdfFileId: 'file1' })).readyResumeId).toBeNull(); // no version id: made again
    expect(upgradeSavedJob(old({ pdfFileId: null })).readyResumeId).toBeNull();
    expect(upgradeSavedJob(old({ readyResumeId: 'v2' })).readyResumeId).toBe('v2'); // already new
  });
});
