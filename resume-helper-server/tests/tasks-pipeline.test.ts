import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { runMaintenance } from '../src/server/services/maintenance';
import { SAMPLE_RESUME, fakePdfBase64, makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let bidder: Awaited<ReturnType<typeof makeUser>>;
let profile: { id: string; slug: string };
const runnerId = randomUUID();

const answerText = (json: unknown = SAMPLE_RESUME) => `Here is the tailored resume:\n\`\`\`json\n${JSON.stringify(json, null, 2)}\n\`\`\`\nGood luck!`;

async function newTask(n: number) {
  const job = await makeJob(ctx, bidder.token, n);
  const r = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
  expect(r.status).toBe(201);
  return { job, taskId: r.json.created[0].id as string };
}

async function claim(expectedId?: string) {
  const r = await ctx.call('POST', '/api/runner/claim', { token: bidder.token, body: { runnerId } });
  expect(r.status).toBe(200);
  if (expectedId) expect(r.json.task?.id).toBe(expectedId);
  return r.json.task;
}

async function finishPdf(taskId: string, pages = 1) {
  const r = await ctx.call('POST', `/api/runner/tasks/${taskId}/pdf`, { token: bidder.token, body: { runnerId, pdfBase64: fakePdfBase64(pages) } });
  expect(r.status).toBe(200);
  return r.json;
}

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
  bidder = await makeUser(ctx);
  profile = await makeProfile(ctx, admin.token, {
    experience: [
      { company: 'Northwind Analytics', title: 'Senior Program Analyst', period: 'Jun 2023 - Aug 2026' },
      { company: 'Contoso Research', title: 'Program Analyst', period: 'Dec 2020 - May 2023' }
    ]
  });
  await ctx.call('PUT', `/api/admin/users/${bidder.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
  const reg = await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId, name: 'Test runner' } });
  expect(reg.status).toBe(200);
});

describe('T6 job capture', () => {
  it('T6-06 two jobs of the same company share one company row', async () => {
    await makeJob(ctx, bidder.token, 101, { company: 'Acme Research, Inc.' });
    await makeJob(ctx, bidder.token, 102, { company: 'Acme Research, Inc.' });
    const rows = await ctx.db.select().from(schema.companies);
    expect(rows.filter((c) => c.name === 'Acme Research, Inc.')).toHaveLength(1);
    expect(rows.find((c) => c.name === 'Acme Research, Inc.')!.foundedYear).toBe(2016);
  });

  it('job list filters by founded year and employee range', async () => {
    await ctx.call('POST', '/api/jobs/capture', {
      token: bidder.token,
      body: { source: 'manual', title: 'Big Co Job', company: 'Big Co', description: 'x', companyInfo: { name: 'Big Co', foundedYear: 1990, employeeMin: 10001, employeeMax: null } }
    });
    const small = await ctx.call('GET', '/api/jobs?foundedMin=2015&employeesMin=1&employeesMax=500', { token: bidder.token });
    expect(small.json.jobs.every((j: any) => /^Acme Research[ ,]/.test(j.company))).toBe(true);
    expect(small.json.jobs.length).toBeGreaterThan(0);
    const all = await ctx.call('GET', '/api/jobs?q=Big', { token: bidder.token });
    expect(all.json.jobs).toHaveLength(1);
  });
});

describe('T9 queue + T10 pipeline + T11 files', () => {
  it('T9-01/02 create then claim: prompt joined, attempt 1, lease set', async () => {
    const { taskId, job } = await newTask(1);
    const t = await claim();
    expect(t.id).toBe(taskId);
    expect(t.attempt).toBe(1);
    expect(t.prompt).toContain(`TITLE: ${job.title}`);
    expect(t.prompt).toMatch(/COMPANY: Acme Research 1-\d+, Inc\./);
    const [row] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
    expect(row!.status).toBe('running');
    expect(row!.leaseUntil!.getTime()).toBeGreaterThan(Date.now());

    // happy path: answer -> pdf html -> upload pdf -> ready
    const a = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(), codeBlocks: [] } });
    expect(a.json.next).toBe('pdf');
    expect(a.json.html).toContain('Professional Experience');
    expect(a.json.html).toContain('Jane Example'); // profile name wins
    expect(a.json.html).toContain('+1 555 000 1111 | jane@example.com | Austin, TX');
    expect(a.json.html).not.toContain('<script');
    const p = await ctx.call('POST', `/api/runner/tasks/${taskId}/pdf`, { token: bidder.token, body: { runnerId, pdfBase64: fakePdfBase64(1) } });
    expect(p.json.status).toBe('ready');
    expect(p.json.pageCount).toBe(1);

    // T11-07 files on disk + DB rows
    const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.taskId, taskId));
    expect(rv!.folder).toMatch(/^resumes\/jane-example\/acme-research-1-\d+-inc\/program-analyst-1-\d{4}-\d{2}-\d{2}$/);
    expect(existsSync(path.join(ctx.storageDir, rv!.folder, 'Jane_Example_Resume.pdf'))).toBe(true);
    expect(existsSync(path.join(ctx.storageDir, rv!.folder, 'Jane_Example_Resume.docx'))).toBe(true);

    // T11-12 download with token and with a signed link; other bidder blocked
    const dl = await ctx.call('GET', `/api/files/${p.json.pdfFileId}`, { token: bidder.token });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-type')).toBe('application/pdf');
    const link = await ctx.call('GET', `/api/files/${p.json.docxFileId}/link`, { token: bidder.token });
    const signedPath = new URL(link.json.url).pathname + new URL(link.json.url).search;
    expect((await ctx.call('GET', signedPath)).status).toBe(200);
    expect((await ctx.call('GET', `/api/files/${p.json.pdfFileId}?exp=9999999999&sig=bad`)).status).toBe(401);
    const other = await makeUser(ctx);
    expect((await ctx.call('GET', `/api/files/${p.json.pdfFileId}`, { token: other.token })).status).toBe(403);
  });

  it('T9-11 a job with a ready resume is skipped (reused); "Make again" (force) makes a new version; T11-08 folder -2', async () => {
    const [first] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.status, 'ready'));
    const skip = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [first!.jobId] } });
    expect(skip.json.created).toHaveLength(0);
    expect(skip.json.skipped).toEqual([expect.objectContaining({ jobId: first!.jobId, reason: 'ready', taskId: first!.id, resumeVersionId: first!.resumeVersionId })]);
    const again = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [first!.jobId], force: true } });
    expect(again.json.created).toHaveLength(1);
    expect(again.json.duplicates).toHaveLength(0);
    // but the same job cannot be queued twice at the same moment, not even with force
    const twice = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [first!.jobId], force: true } });
    expect(twice.json.created).toHaveLength(0);
    expect(twice.json.duplicates[0].status).toBe('queued');
    const t = await claim();
    await ctx.call('POST', `/api/runner/tasks/${t.id}/answer`, { token: bidder.token, body: { runnerId, text: answerText(), codeBlocks: [] } });
    await ctx.call('POST', `/api/runner/tasks/${t.id}/pdf`, { token: bidder.token, body: { runnerId, pdfBase64: fakePdfBase64(3) } });
    const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.taskId, t.id));
    expect(rv!.folder.endsWith('-2')).toBe(true);
    expect(rv!.warnings.join(' ')).toContain('3 pages'); // T11-04
  });

  it('T10-08 broken JSON -> fix round in same chat -> success', async () => {
    const { taskId } = await newTask(2);
    await claim(taskId);
    const bad = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: 'Sorry, here it is soon.', codeBlocks: [] } });
    expect(bad.json.next).toBe('fix');
    expect(bad.json.prompt).toContain('ONLY the complete JSON');
    const good = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(), codeBlocks: [], isFix: true } });
    expect(good.json.next).toBe('pdf');
    expect((await finishPdf(taskId)).status).toBe('ready');
  });

  it('T10-07/09 schema invalid -> fix -> retry new chat -> ... -> failed after 3 attempts', async () => {
    const { taskId } = await newTask(3);
    await claim(taskId);
    const invalid = { resume: { contact: { name: 'x' }, experience: [] } };
    const seq: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const r = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(invalid), codeBlocks: [] } });
      seq.push(r.json.next);
      if (r.json.next === 'stop') break;
    }
    expect(seq).toEqual(['fix', 'retry', 'fix', 'retry', 'fix', 'stop']);
    const [row] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
    expect(row!.status).toBe('failed');
    expect(row!.lastErrorCode).toBe('SCHEMA_INVALID');
    expect(row!.attempt).toBe(3);
  });

  it('T10-11 changed employer -> retry, then needs_review with the differences', async () => {
    const { taskId } = await newTask(4);
    await claim(taskId);
    const changed = structuredClone(SAMPLE_RESUME);
    changed.resume.experience[0].company = 'Invented Corp';
    let r: any;
    for (let i = 0; i < 3; i += 1) {
      r = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(changed), codeBlocks: [] } });
      if (r.json.next !== 'retry') break;
    }
    expect(r.json.next).toBe('pdf');
    const done = await ctx.call('POST', `/api/runner/tasks/${taskId}/pdf`, { token: bidder.token, body: { runnerId, pdfBase64: fakePdfBase64() } });
    expect(done.json.status).toBe('needs_review');
    expect(done.json.warnings.join(' ')).toContain('Invented Corp');
  });

  it('T9-06 another runner cannot send results; T9-07 cancel stops the runner', async () => {
    const { taskId } = await newTask(5);
    await claim(taskId);
    const intruder = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId: intruder } });
    const r = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId: intruder, text: answerText(), codeBlocks: [] } });
    expect(r.status).toBe(409);
    await ctx.call('POST', `/api/tasks/${taskId}/cancel`, { token: bidder.token, body: {} });
    const hb = await ctx.call('POST', '/api/runner/heartbeat', { token: bidder.token, body: { runnerId, taskId, state: 'running' } });
    expect(hb.json.cancel).toBe(true);
    const after = await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(), codeBlocks: [] } });
    expect(after.json).toMatchObject({ next: 'stop', status: 'cancelled' });
  });

  it('T9-04 expired lease goes back to the queue; T9-08 retry', async () => {
    const { taskId } = await newTask(6);
    await claim(taskId);
    await ctx.db.update(schema.tasks).set({ leaseUntil: new Date(Date.now() - 1000) }).where(eq(schema.tasks.id, taskId));
    const m = await runMaintenance();
    expect(m.requeued).toBeGreaterThanOrEqual(1);
    const [row] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
    expect(row!.status).toBe('queued');
    expect(row!.lastErrorCode).toBe('LEASE_EXPIRED');
    // runner fails it with a non-retryable code
    await claim(taskId);
    const f = await ctx.call('POST', `/api/runner/tasks/${taskId}/fail`, { token: bidder.token, body: { runnerId, code: 'CONTENT_FILTERED', message: 'refused' } });
    expect(f.json.status).toBe('failed');
    const retry = await ctx.call('POST', `/api/tasks/${taskId}/retry`, { token: bidder.token, body: {} });
    expect(retry.status).toBe(200);
    const detail = await ctx.call('GET', `/api/tasks/${taskId}`, { token: bidder.token });
    expect(detail.json.task.status).toBe('queued');
    expect(detail.json.task.events.map((e: any) => e.step)).toEqual(expect.arrayContaining(['queued', 'claimed', 'requeued', 'failed']));
  });

  it('runner restart releases its running task (RUNNER_RESTARTED)', async () => {
    const t = await claim(); // the retried task from the previous test
    await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId } });
    const [row] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, t.id));
    expect(row!.status).toBe('queued');
    expect(row!.lastErrorCode).toBe('RUNNER_RESTARTED');
  });

  it('ABORTED from the runner = cancelled', async () => {
    const t = await claim();
    const f = await ctx.call('POST', `/api/runner/tasks/${t.id}/fail`, { token: bidder.token, body: { runnerId, code: 'ABORTED', message: '' } });
    expect(f.json.status).toBe('cancelled');
  });

  it('T9-10 bidder cannot queue for an unassigned profile; profile without prompt', async () => {
    const other = await makeProfile(ctx, admin.token, { name: 'Other', prompt: '' });
    const job = await makeJob(ctx, bidder.token, 7);
    const r = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: other.id, jobIds: [job.id] } });
    expect(r.status).toBe(403);
    const r2 = await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: other.id, jobIds: [job.id] } });
    expect(r2.json.error.code).toBe('PROMPT_MISSING');
  });

  it('batch: one batch id, cancel-batch stops queued tasks; 51 jobs rejected', async () => {
    const jobs = [await makeJob(ctx, bidder.token, 8), await makeJob(ctx, bidder.token, 9)];
    const r = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: jobs.map((j) => j.id) } });
    expect(r.json.batchId).toMatch(/^b_/);
    const c = await ctx.call('POST', '/api/tasks/cancel-batch', { token: bidder.token, body: { batchId: r.json.batchId } });
    expect(c.json.cancelled).toBe(2);
    const many = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: Array.from({ length: 51 }, () => randomUUID()) } });
    expect(many.status).toBe(400);
  });

  it('runners list shows online state', async () => {
    const r = await ctx.call('GET', '/api/runners', { token: bidder.token });
    expect(r.json.runners.find((x: any) => x.id === runnerId).online).toBe(true);
  });
});

describe('making a resume for a job that already has one', () => {
  it('applied -> skipped "applied" (even without a resume); failed / deleted resume -> made again', async () => {
    const applied = await newTask(71);
    await ctx.call('POST', `/api/tasks/${applied.taskId}/cancel`, { token: bidder.token, body: {} });
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: applied.job.id, profileId: profile.id, status: 'applied' } });
    const a = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [applied.job.id] } });
    expect(a.json.created).toHaveLength(0);
    expect(a.json.skipped[0]).toMatchObject({ reason: 'applied' });
    // cancelled before (no resume) and not applied: made again
    const other = await newTask(72);
    await ctx.call('POST', `/api/tasks/${other.taskId}/cancel`, { token: bidder.token, body: {} });
    const b = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [other.job.id] } });
    expect(b.json.created).toHaveLength(1);
    expect(b.json.skipped).toHaveLength(0);
    await ctx.call('POST', `/api/tasks/${b.json.created[0].id}/cancel`, { token: bidder.token, body: {} });
  });

  it("another bidder's ready resume does not block (they cannot see it): a new one is queued for them", async () => {
    const [ready] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.status, 'ready'));
    const other = await makeUser(ctx);
    await ctx.call('PUT', `/api/admin/users/${other.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
    const r = await ctx.call('POST', '/api/tasks', { token: other.token, body: { profileId: ready!.profileId, jobIds: [ready!.jobId] } });
    expect(r.json.created).toHaveLength(1);
    expect(r.json.skipped).toHaveLength(0);
    await ctx.call('POST', `/api/tasks/${r.json.created[0].id}/cancel`, { token: other.token, body: {} });
  });
});

describe('V5.2 resume files and folders (2026-11-24)', () => {
  async function readyResume(n: number) {
    const { job, taskId } = await newTask(n);
    await claim(taskId);
    await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(), codeBlocks: [] } });
    await finishPdf(taskId);
    const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.taskId, taskId));
    return { job, taskId, rv: rv! };
  }

  it('V5-60 resume files deleted by hand from disk: Todo shows "no resume" and a new one is made', async () => {
    const { job, taskId, rv } = await readyResume(81);
    rmSync(path.join(ctx.storageDir, ...rv.folder.split('/')), { recursive: true, force: true });
    const todo = await ctx.call('GET', '/api/tasks?mine=1&todo=1&limit=200', { token: bidder.token });
    const row = todo.json.tasks.find((t: any) => t.id === taskId);
    expect(row).toMatchObject({ pdfFileId: null, docxFileId: null, resumeMissing: true });
    const detail = await ctx.call('GET', `/api/tasks/${taskId}`, { token: bidder.token });
    expect(detail.json.task).toMatchObject({ pdfFileId: null, resumeMissing: true });
    const again = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    expect(again.json.skipped).toHaveLength(0);
    expect(again.json.created).toHaveLength(1);
    // the stale resume row is gone
    expect(await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.id, rv.id))).toHaveLength(0);
    await ctx.call('POST', `/api/tasks/${again.json.created[0].id}/cancel`, { token: bidder.token, body: {} });
  });

  it('V5-61 Todo delete keeps the job, marked deleted (hidden with "hide resume deleted"); several at once', async () => {
    const a = await newTask(82);
    const b = await newTask(83);
    await ctx.call('POST', `/api/tasks/${a.taskId}/cancel`, { token: bidder.token, body: {} });
    await ctx.call('POST', `/api/tasks/${b.taskId}/cancel`, { token: bidder.token, body: {} });
    const r = await ctx.call('POST', '/api/tasks/discard-bulk', { token: bidder.token, body: { ids: [a.taskId, b.taskId] } });
    expect(r.json).toMatchObject({ deleted: 2, failed: [] });
    expect((await ctx.call('GET', `/api/jobs/${a.job.id}`, { token: bidder.token })).status).toBe(200);
    const list = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&limit=500`, { token: bidder.token });
    expect(list.json.jobs.find((j: any) => j.id === a.job.id)).toMatchObject({ resumeDeleted: true });
    const hidden = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&hideResumeDeleted=1&limit=500`, { token: bidder.token });
    expect(hidden.json.jobs.some((j: any) => j.id === a.job.id || j.id === b.job.id)).toBe(false);
    const todo = await ctx.call('GET', '/api/tasks?mine=1&todo=1&limit=200', { token: bidder.token });
    expect(todo.json.tasks.some((t: any) => t.jobId === a.job.id)).toBe(false);
  });

  it('V5-62 renaming the profile renames its resume folder on disk and in the database', async () => {
    const { rv } = await readyResume(84);
    const r = await ctx.call('PATCH', `/api/profiles/${profile.id}`, { token: admin.token, body: { name: 'Janet Renamed' } });
    expect(r.status).toBe(200);
    const [moved] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.id, rv.id));
    expect(moved!.folder.startsWith('resumes/janet-renamed/')).toBe(true);
    expect(existsSync(path.join(ctx.storageDir, ...moved!.folder.split('/')))).toBe(true);
    expect(existsSync(path.join(ctx.storageDir, 'resumes', 'jane-example'))).toBe(false);
    const [pdf] = await ctx.db.select().from(schema.files).where(eq(schema.files.id, moved!.pdfFileId!));
    expect(pdf!.key.startsWith('resumes/janet-renamed/')).toBe(true);
    expect((await ctx.call('GET', `/api/files/${pdf!.id}`, { token: bidder.token })).status).toBe(200);
    // back to the old name for the other tests
    await ctx.call('PATCH', `/api/profiles/${profile.id}`, { token: admin.token, body: { name: 'Jane Example' } });
    const [back] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.id, rv.id));
    expect(back!.folder.startsWith('resumes/jane-example/')).toBe(true);
  });
});

describe('V5-65 jobs done before stay hidden after their resume / application is deleted', () => {
  it('"hide resumed" and "hide applied" keep hiding them; the list says "resumed / applied before"', async () => {
    const { job, taskId } = await newTask(91);
    await claim(taskId);
    await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: answerText(), codeBlocks: [] } });
    await finishPdf(taskId);
    const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.taskId, taskId));
    expect((await ctx.call('POST', '/api/resumes/bulk-delete', { token: admin.token, body: { ids: [rv!.id] } })).status).toBeLessThan(300);
    expect(await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.id, rv!.id))).toHaveLength(0);
    const list = async (q: string) => (await ctx.call('GET', `/api/jobs?profileId=${profile.id}&limit=500${q}`, { token: bidder.token })).json.jobs as any[];
    expect((await list('')).find((j) => j.id === job.id)).toMatchObject({ resumedBefore: true });
    expect((await list('&hideGenerated=1')).some((j) => j.id === job.id)).toBe(false);

    const job2 = await makeJob(ctx, bidder.token, 92);
    const a = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job2.id, profileId: profile.id, status: 'applied' } });
    await ctx.call('POST', '/api/applications/bulk-delete', { token: bidder.token, body: { ids: [a.json.id ?? a.json.application?.id] } });
    await ctx.call('POST', '/api/applications/empty-trash', { token: bidder.token, body: {} });
    expect(await ctx.db.select().from(schema.applications).where(eq(schema.applications.jobId, job2.id))).toHaveLength(0);
    expect((await list('')).find((j) => j.id === job2.id)).toMatchObject({ appliedBefore: true, applicationStatus: null });
    expect((await list('&hideApplied=1')).some((j) => j.id === job2.id)).toBe(false);
  });
});
