import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let bidder: Awaited<ReturnType<typeof makeUser>>;
let profile: { id: string };

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
  bidder = await makeUser(ctx);
  profile = await makeProfile(ctx, admin.token);
  await ctx.call('PUT', `/api/admin/users/${bidder.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
});

describe('V2 job pool', () => {
  it('V2-01 /jobs/known returns only saved Jobright URLs', async () => {
    await ctx.call('POST', '/api/jobs/capture', {
      token: bidder.token,
      body: { source: 'jobright', url: 'https://jobright.ai/jobs/info/known1', title: 'T', company: 'C', description: 'D' }
    });
    const r = await ctx.call('POST', '/api/jobs/known', {
      token: bidder.token,
      body: { urls: ['https://jobright.ai/jobs/info/known1?utm_source=x', 'https://jobright.ai/jobs/info/unknown2', 'https://other.example/x'] }
    });
    expect(r.json.known).toEqual(['https://jobright.ai/jobs/info/known1?utm_source=x']);
  });

  it('V2-02 per-profile status and hide filters', async () => {
    const applied = await makeJob(ctx, bidder.token, 201);
    const generated = await makeJob(ctx, bidder.token, 202);
    const fresh = await makeJob(ctx, bidder.token, 203);
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: applied.id, profileId: profile.id } });
    await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [generated.id] } });

    const all = await ctx.call('GET', `/api/jobs?profileId=${profile.id}`, { token: bidder.token });
    const byId = new Map(all.json.jobs.map((j: any) => [j.id, j]));
    expect((byId.get(applied.id) as any).applicationStatus).toBe('applied');
    expect((byId.get(generated.id) as any).taskStatus).toBe('queued');
    expect((byId.get(fresh.id) as any).taskStatus).toBeNull();

    const open = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&hideApplied=1&hideGenerated=1`, { token: bidder.token });
    const ids = open.json.jobs.map((j: any) => j.id);
    expect(ids).toContain(fresh.id);
    expect(ids).not.toContain(applied.id);
    expect(ids).not.toContain(generated.id);

    // another profile sees all three as new
    const other = await makeProfile(ctx, admin.token, { name: 'Other P' });
    const o = await ctx.call('GET', `/api/jobs?profileId=${other.id}&hideApplied=1&hideGenerated=1`, { token: admin.token });
    expect(o.json.jobs.map((j: any) => j.id)).toEqual(expect.arrayContaining([applied.id, generated.id, fresh.id]));
  });

  it('postedWithinDays uses the posted date (or captured date)', async () => {
    const old = await makeJob(ctx, bidder.token, 301);
    await ctx.db.update(schema.jobs).set({ postedAt: new Date(Date.now() - 10 * 86_400_000) }).where(eq(schema.jobs.id, old.id));
    const recent = await ctx.call('GET', '/api/jobs?postedWithinDays=3', { token: bidder.token });
    expect(recent.json.jobs.map((j: any) => j.id)).not.toContain(old.id);
    const month = await ctx.call('GET', '/api/jobs?postedWithinDays=30', { token: bidder.token });
    expect(month.json.jobs.map((j: any) => j.id)).toContain(old.id);
  });

  it('a job already made can be generated again; not twice at the same time', async () => {
    const job = await makeJob(ctx, bidder.token, 401);
    const first = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    await ctx.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, first.json.created[0].id));
    const again = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    expect(again.json.created).toHaveLength(1);
    const twice = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    expect(twice.json.created).toHaveLength(0);
    void randomUUID;
  });
});

describe('V2 delete jobs, old-job cleanup, shared queue', () => {
  it('admin deletes jobs; a job with an active application is kept; bidders cannot delete', async () => {
    const plain = await makeJob(ctx, bidder.token, 501);
    const withTask = await makeJob(ctx, bidder.token, 502);
    const withApp = await makeJob(ctx, bidder.token, 503);
    await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [withTask.id] } });
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: withApp.id, profileId: profile.id } });
    expect((await ctx.call('POST', '/api/jobs/bulk-delete', { token: bidder.token, body: { ids: [plain.id] } })).status).toBe(403);
    // safe default: the job with a (queued) resume is kept
    const safe = await ctx.call('POST', '/api/jobs/bulk-delete', { token: admin.token, body: { ids: [plain.id, withTask.id, withApp.id] } });
    expect(safe.json).toMatchObject({ deleted: 1, keptWithResume: 1, keptWithApplication: 1 });
    expect((await ctx.db.select().from(schema.jobs)).map((j) => j.id)).toContain(withTask.id);
    // ticked "also delete their resumes"
    const r = await ctx.call('POST', '/api/jobs/bulk-delete', { token: admin.token, body: { ids: [withTask.id, withApp.id], withResumes: true } });
    expect(r.json).toMatchObject({ deleted: 1, keptWithResume: 0, keptWithApplication: 1 });
    const left = await ctx.db.select().from(schema.jobs);
    expect(left.map((j) => j.id)).toContain(withApp.id);
    expect(left.map((j) => j.id)).not.toContain(withTask.id);
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.jobId, withTask.id))).toHaveLength(0);
  });

  it('old untouched jobs are removed by the worker; jobs with a task or application stay', async () => {
    const { cleanupOldJobs } = await import('../src/server/services/resumes');
    const old = await makeJob(ctx, bidder.token, 601);
    const oldWithTask = await makeJob(ctx, bidder.token, 602);
    const fresh = await makeJob(ctx, bidder.token, 603);
    await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [oldWithTask.id] } });
    const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000);
    for (const id of [old.id, oldWithTask.id]) await ctx.db.update(schema.jobs).set({ postedAt: twoDaysAgo }).where(eq(schema.jobs.id, id));
    expect(await cleanupOldJobs(24)).toBeGreaterThanOrEqual(1);
    const ids = (await ctx.db.select().from(schema.jobs)).map((j) => j.id);
    expect(ids).not.toContain(old.id);
    expect(ids).toContain(oldWithTask.id);
    expect(ids).toContain(fresh.id);
    expect(await cleanupOldJobs(0)).toBe(0); // 0 = off
  });

  it('an old job whose resume outlived its task is kept (the delete would break on its foreign key)', async () => {
    const { cleanupOldJobs } = await import('../src/server/services/resumes');
    const old = await makeJob(ctx, bidder.token, 611);
    const withResume = await makeJob(ctx, bidder.token, 612);
    // a resume row with no task left (cleanupFinishedData sets task_id to null and removes the task)
    await ctx.db.insert(schema.resumeVersions).values({ jobId: withResume.id, profileId: profile.id, json: {} });
    const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000);
    for (const id of [old.id, withResume.id]) await ctx.db.update(schema.jobs).set({ postedAt: twoDaysAgo }).where(eq(schema.jobs.id, id));
    expect(await cleanupOldJobs(24)).toBeGreaterThanOrEqual(1);
    const ids = (await ctx.db.select().from(schema.jobs)).map((j) => j.id);
    expect(ids).not.toContain(old.id);
    expect(ids).toContain(withResume.id);
  });

  it('a runner takes dashboard tasks of a user who has no runner online; its queue lists them', async () => {
    // admin queues a task from the dashboard (admin has no runner)
    const job = await makeJob(ctx, admin.token, 701);
    await ctx.db.update(schema.tasks).set({ status: 'cancelled' }).where(eq(schema.tasks.status, 'queued'));
    const t = await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: profile.id, jobIds: [job.id] } });
    const runnerId = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId } });
    const q = await ctx.call('GET', `/api/runner/queue?runnerId=${runnerId}`, { token: bidder.token });
    expect(q.json.waiting).toBe(1);
    expect(q.json.tasks[0].mine).toBe(false);
    const claimed = await ctx.call('POST', '/api/runner/claim', { token: bidder.token, body: { runnerId } });
    expect(claimed.json.task.id).toBe(t.json.created[0].id);
    // the bidder can cancel it from the extension
    expect((await ctx.call('POST', `/api/tasks/${claimed.json.task.id}/cancel`, { token: bidder.token, body: {} })).status).toBe(200);
  });

  it('when the creator HAS a runner online, other runners leave the task alone', async () => {
    const adminRunner = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: admin.token, body: { runnerId: adminRunner } });
    const job = await makeJob(ctx, admin.token, 702);
    await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: profile.id, jobIds: [job.id] } });
    const bidderRunner = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId: bidderRunner } });
    const claimed = await ctx.call('POST', '/api/runner/claim', { token: bidder.token, body: { runnerId: bidderRunner } });
    expect(claimed.json.task).toBeNull();
  });
});

describe('Todo list', () => {
  it('shows resumes not applied yet; an applied job leaves the list', async () => {
    const job = await makeJob(ctx, bidder.token, 801);
    await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    const before = await ctx.call('GET', '/api/tasks?mine=1&todo=1', { token: bidder.token });
    const row = before.json.tasks.find((t: any) => t.jobId === job.id);
    expect(row).toBeTruthy();
    expect(row.applicationStatus).toBeNull();
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    // applied today: still listed, shown as applied (so it can be undone)
    const after = await ctx.call('GET', '/api/tasks?mine=1&todo=1', { token: bidder.token });
    expect(after.json.tasks.find((t: any) => t.jobId === job.id)?.applicationStatus).toBe('applied');
    // applied more than 24 h ago: gone
    await ctx.db.update(schema.applications).set({ appliedAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(schema.applications.jobId, job.id));
    const later = await ctx.call('GET', '/api/tasks?mine=1&todo=1', { token: bidder.token });
    expect(later.json.tasks.find((t: any) => t.jobId === job.id)).toBeUndefined();
  });

  it('Cancel applied removes the application but keeps the resume task', async () => {
    const job = await makeJob(ctx, bidder.token, 802);
    await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    const r = await ctx.call('POST', '/api/applications/unapply', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    expect(r.json.removed).toBe(true);
    const apps = await ctx.db.select().from(schema.applications).where(eq(schema.applications.jobId, job.id));
    expect(apps).toHaveLength(0); // not in the trash either
    const todo = await ctx.call('GET', '/api/tasks?mine=1&todo=1', { token: bidder.token });
    expect(todo.json.tasks.find((t: any) => t.jobId === job.id)?.applicationStatus).toBeNull();
    // mark applied again works
    expect((await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } })).status).toBe(201);
  });

  it('Cancel applied is refused after the application moved on (e.g. screening)', async () => {
    const job = await makeJob(ctx, bidder.token, 803);
    const a = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    await ctx.call('PATCH', `/api/applications/${a.json.id}`, { token: bidder.token, body: { status: 'screening' } });
    const r = await ctx.call('POST', '/api/applications/unapply', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    expect(r.status).toBe(409);
  });
});

describe('Hide applied company', () => {
  it('hides every job of a company this profile applied to (any letter case)', async () => {
    const p = await makeProfile(ctx, admin.token, { name: 'Company P' });
    const mk = async (n: number, company: string) =>
      (
        await ctx.call('POST', '/api/jobs/capture', {
          token: admin.token,
          body: { source: 'jobright', url: `https://jobright.ai/jobs/info/co${n}x${Date.now()}`, title: `T${n}`, company, description: 'D' }
        })
      ).json.job;
    const a1 = await mk(901, 'Zeta Corp');
    const a2 = await mk(902, 'zeta corp ');
    const b1 = await mk(903, 'Other Co');
    await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: a1.id, profileId: p.id } });
    const r = await ctx.call('GET', `/api/jobs?profileId=${p.id}&hideAppliedCompany=1&limit=500`, { token: admin.token });
    const ids = r.json.jobs.map((j: any) => j.id);
    expect(ids).not.toContain(a1.id);
    expect(ids).not.toContain(a2.id);
    expect(ids).toContain(b1.id);
  });
});
