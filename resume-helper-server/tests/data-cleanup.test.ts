/** Only the data of jobs that can still be bid on is kept: tasks, task logs and apply chats of applied jobs go. */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { cleanupFinishedData } from '../src/server/services/cleanup';
import { runMaintenance } from '../src/server/services/maintenance';
import { SAMPLE_RESUME, fakePdfBase64, makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let bidder: Awaited<ReturnType<typeof makeUser>>;
let profile: { id: string };
const runnerId = randomUUID();
let n = 0;

/** A job with a finished resume (queue -> answer -> PDF). */
async function makeResume() {
  n += 1;
  const job = await makeJob(ctx, bidder.token, n);
  const t = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
  const taskId = t.json.created[0].id as string;
  await ctx.call('POST', '/api/runner/claim', { token: bidder.token, body: { runnerId } });
  await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: JSON.stringify(SAMPLE_RESUME), codeBlocks: [] } });
  await ctx.call('POST', `/api/runner/tasks/${taskId}/pdf`, { token: bidder.token, body: { runnerId, pdfBase64: fakePdfBase64() } });
  const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.taskId, taskId));
  return { jobId: job.id, taskId, rvId: rv!.id };
}

/** Applied (or another status) `hoursAgo` hours ago, with an apply chat like Autofill makes. */
async function apply(r: { jobId: string; rvId: string | null }, hoursAgo: number, status = 'applied') {
  const a = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: r.jobId, profileId: profile.id, resumeVersionId: r.rvId, status } });
  await ctx.call('PUT', '/api/apply/session', { token: bidder.token, body: { jobId: r.jobId, profileId: profile.id, chatUrl: `https://chat.deepseek.com/a/chat/s/${randomUUID()}` } });
  await ctx.client.query(`update applications set applied_at = now() - interval '${hoursAgo} hours', created_at = now() - interval '${hoursAgo} hours' where id = $1`, [a.json.id]);
  return a.json.id as string;
}

const taskExists = async (id: string) => (await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, id))).length === 1;
const eventCount = async (id: string) => (await ctx.db.select().from(schema.taskEvents).where(eq(schema.taskEvents.taskId, id))).length;
const chatCount = async (jobId: string) => (await ctx.db.select().from(schema.applySessions).where(eq(schema.applySessions.jobId, jobId))).length;

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
  bidder = await makeUser(ctx);
  profile = await makeProfile(ctx, admin.token);
  await ctx.call('PUT', `/api/admin/users/${bidder.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
  await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId } });
});

describe('cleanup of finished data', () => {
  it('a job applied more than 24 h ago: its tasks, task logs and apply chat go; the resume JSON, files and application stay', async () => {
    const r = await makeResume();
    const appId = await apply(r, 25);
    expect(await eventCount(r.taskId)).toBeGreaterThan(0);
    expect(await chatCount(r.jobId)).toBe(1);

    const out = await cleanupFinishedData();
    expect(out.tasksRemoved).toBeGreaterThanOrEqual(1);
    expect(out.applyChatsRemoved).toBeGreaterThanOrEqual(1);

    expect(await taskExists(r.taskId)).toBe(false);
    expect(await eventCount(r.taskId)).toBe(0);
    expect(await chatCount(r.jobId)).toBe(0);
    const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.id, r.rvId));
    expect(rv).toBeTruthy();
    expect(rv!.taskId).toBeNull();
    expect((rv!.json as { resume: unknown }).resume).toBeTruthy();
    expect(rv!.pdfFileId && rv!.docxFileId).toBeTruthy();
    const [app] = await ctx.db.select().from(schema.applications).where(eq(schema.applications.id, appId));
    expect(app!.resumeVersionId).toBe(r.rvId);

    // still never applied twice: queuing the job again says "applied"
    const again = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [r.jobId] } });
    expect(again.json.created).toHaveLength(0);
    expect(again.json.skipped[0]).toMatchObject({ jobId: r.jobId, reason: 'applied' });
  });

  it('applied in the last 24 h (undo still possible), only "saved", or in the trash: everything stays', async () => {
    const recent = await makeResume();
    await apply(recent, 2);
    const saved = await makeResume();
    await apply(saved, 48, 'saved');
    const trashed = await makeResume();
    const trashedApp = await apply(trashed, 48);
    await ctx.client.query(`update applications set deleted_at = now() where id = $1`, [trashedApp]);

    await cleanupFinishedData();
    for (const r of [recent, saved, trashed]) {
      expect(await taskExists(r.taskId)).toBe(true);
      expect(await eventCount(r.taskId)).toBeGreaterThan(0);
      expect(await chatCount(r.jobId)).toBe(1);
    }
  });

  it('Todo, failed, cancelled, queued and running tasks stay, even when their job was applied', async () => {
    const todo = await makeResume(); // ready, not applied: the Todo tab
    const failed = await makeResume();
    await ctx.client.query(`update tasks set status = 'failed', resume_version_id = null where id = $1`, [failed.taskId]);
    await ctx.client.query(`update resume_versions set task_id = null where id = $1`, [failed.rvId]);

    // two open tasks: the first is claimed (running), the second waits (queued); both jobs applied long ago
    const jobA = await makeJob(ctx, bidder.token, 900);
    const jobB = await makeJob(ctx, bidder.token, 901);
    const jobC = await makeJob(ctx, bidder.token, 902);
    const q = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [jobA.id, jobB.id, jobC.id] } });
    const [running, queued, cancelled] = q.json.created.map((t: { id: string }) => t.id) as string[];
    expect((await ctx.call('POST', '/api/runner/claim', { token: bidder.token, body: { runnerId } })).json.task.id).toBe(running);
    await ctx.call('POST', `/api/tasks/${cancelled}/cancel`, { token: bidder.token, body: {} });
    for (const jobId of [jobA.id, jobB.id]) await apply({ jobId, rvId: null }, 48);

    await cleanupFinishedData();
    for (const id of [todo.taskId, failed.taskId, running!, queued!, cancelled!]) expect(await taskExists(id)).toBe(true);
    const [c] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, cancelled!));
    expect(c!.status).toBe('cancelled');

    // a later cancelled task of an applied job goes with the applied rule
    await apply({ jobId: jobC.id, rvId: null }, 48);
    await cleanupFinishedData();
    expect(await taskExists(cancelled!)).toBe(false);
    expect(await taskExists(running!)).toBe(true);
    expect(await taskExists(queued!)).toBe(true);

    // empty the queue for the next tests (their resumes are claimed by the same runner)
    for (const id of [running!, queued!]) await ctx.call('POST', `/api/tasks/${id}/cancel`, { token: bidder.token, body: {} });
  });

  it('a finished task whose resume is gone, and a failed task replaced by a newer resume, go', async () => {
    const lost = await makeResume();
    await ctx.client.query(`update tasks set resume_version_id = null, finished_at = now() - interval '2 hours' where id = $1`, [lost.taskId]);
    const justNow = await makeResume();
    await ctx.client.query(`update tasks set resume_version_id = null, finished_at = now() where id = $1`, [justNow.taskId]);

    // the same job: an old failed task, then a newer finished resume
    const replaced = await makeResume();
    const oldFailed = randomUUID();
    const [base] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, replaced.taskId));
    await ctx.db.insert(schema.tasks).values({ ...base!, id: oldFailed, status: 'failed', resumeVersionId: null, createdAt: new Date(Date.now() - 3600_000) });

    await cleanupFinishedData();
    expect(await taskExists(lost.taskId)).toBe(false);
    expect(await taskExists(justNow.taskId)).toBe(true); // a resume being deleted right now is left alone for an hour
    expect(await taskExists(oldFailed)).toBe(false);
    expect(await taskExists(replaced.taskId)).toBe(true);
  });

  it('works in batches', async () => {
    await cleanupFinishedData(); // whatever the tests before left to remove
    const a = await makeResume();
    const b = await makeResume();
    await apply(a, 30);
    await apply(b, 30);
    expect((await cleanupFinishedData(new Date(), 1)).tasksRemoved).toBe(1);
    expect((await cleanupFinishedData(new Date(), 1)).tasksRemoved).toBe(1);
    expect(await taskExists(a.taskId)).toBe(false);
    expect(await taskExists(b.taskId)).toBe(false);
  });

  it('runs from the maintenance job, at most once an hour', async () => {
    const r = await makeResume();
    await apply(r, 30);
    const first = await runMaintenance(new Date(Date.now() + 10 * 3600_000));
    expect(first.tasksRemoved).toBeGreaterThanOrEqual(1);
    expect(await taskExists(r.taskId)).toBe(false);

    const s = await makeResume();
    await apply(s, 30);
    const soon = await runMaintenance(new Date(Date.now() + 10 * 3600_000 + 60_000));
    expect(soon.tasksRemoved).toBe(0);
    expect(await taskExists(s.taskId)).toBe(true);
    const later = await runMaintenance(new Date(Date.now() + 12 * 3600_000));
    expect(later.tasksRemoved).toBe(1);
  });
});

describe('what is no longer stored', () => {
  it('the resume HTML is not a column any more (it is made from the JSON for printing)', async () => {
    const cols = await ctx.client.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'resume_versions'`);
    const names = cols.rows.map((c) => c.column_name);
    expect(names).toContain('json');
    expect(names).not.toContain('html');
  });
});
