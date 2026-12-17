import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { SAMPLE_RESUME, fakePdfBase64, makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let bidder: Awaited<ReturnType<typeof makeUser>>;
let profile: { id: string };
const runnerId = randomUUID();
let n = 0;

/** Run one full task (queue -> answer -> PDF) and return the ids. */
async function makeResume() {
  n += 1;
  const job = await makeJob(ctx, bidder.token, n);
  const t = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
  const taskId = t.json.created[0].id as string;
  await ctx.call('POST', '/api/runner/claim', { token: bidder.token, body: { runnerId } });
  await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: bidder.token, body: { runnerId, text: JSON.stringify(SAMPLE_RESUME), codeBlocks: [] } });
  const pdf = await ctx.call('POST', `/api/runner/tasks/${taskId}/pdf`, { token: bidder.token, body: { runnerId, pdfBase64: fakePdfBase64() } });
  const [rv] = await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.taskId, taskId));
  return { jobId: job.id, taskId, rv: rv!, pdfFileId: pdf.json.pdfFileId as string };
}

const folderExists = (folder: string) => existsSync(path.join(ctx.storageDir, folder));

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
  bidder = await makeUser(ctx);
  profile = await makeProfile(ctx, admin.token);
  await ctx.call('PUT', `/api/admin/users/${bidder.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
  await ctx.call('POST', '/api/runner/register', { token: bidder.token, body: { runnerId } });
});

describe('delete resume', () => {
  it('an applied job keeps its resume (409) until the application is deleted; then record, PDF/DOCX files and folder go', async () => {
    const r = await makeResume();
    const app = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: r.jobId, profileId: profile.id, resumeVersionId: r.rv.id } });
    expect(folderExists(r.rv.folder)).toBe(true);

    const refused = await ctx.call('DELETE', `/api/resumes/${r.rv.id}`, { token: bidder.token });
    expect(refused.status).toBe(409);
    expect(refused.json.error.message).toMatch(/delete its application first/);
    const bulk = await ctx.call('POST', '/api/resumes/bulk-delete', { token: bidder.token, body: { ids: [r.rv.id] } });
    expect(bulk.json).toEqual({ deleted: 0, keptApplied: 1 });
    expect(folderExists(r.rv.folder)).toBe(true);

    // delete the application (to the trash): now the resume can go
    await ctx.call('POST', '/api/applications/bulk-delete', { token: bidder.token, body: { ids: [app.json.id] } });
    const del = await ctx.call('DELETE', `/api/resumes/${r.rv.id}`, { token: bidder.token });
    expect(del.json.deleted).toBe(1);
    expect(folderExists(r.rv.folder)).toBe(false);
    expect(await ctx.db.select().from(schema.resumeVersions).where(eq(schema.resumeVersions.id, r.rv.id))).toHaveLength(0);
    expect(await ctx.db.select().from(schema.files).where(eq(schema.files.id, r.pdfFileId))).toHaveLength(0);
    expect((await ctx.call('GET', `/api/files/${r.pdfFileId}`, { token: bidder.token })).status).toBe(404);

    // the finished task that made the resume is gone too (no "Resume ready" left behind)
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, r.taskId))).toHaveLength(0);
    await ctx.call('POST', '/api/applications/empty-trash', { token: bidder.token, body: {} });
  });

  it('bulk delete; another bidder cannot delete; unknown id -> 404', async () => {
    const a = await makeResume();
    const b = await makeResume();
    const other = await makeUser(ctx);
    expect((await ctx.call('DELETE', `/api/resumes/${a.rv.id}`, { token: other.token })).status).toBe(403);
    const r = await ctx.call('POST', '/api/resumes/bulk-delete', { token: bidder.token, body: { ids: [a.rv.id, b.rv.id] } });
    expect(r.json).toEqual({ deleted: 2, keptApplied: 0 });
    expect((await ctx.call('DELETE', `/api/resumes/${randomUUID()}`, { token: bidder.token })).status).toBe(404);
  });

  it('cannot delete while its task is still running', async () => {
    const r = await makeResume();
    await ctx.db.update(schema.tasks).set({ status: 'running' }).where(eq(schema.tasks.id, r.taskId));
    const del = await ctx.call('DELETE', `/api/resumes/${r.rv.id}`, { token: bidder.token });
    expect(del.status).toBe(409);
    await ctx.db.update(schema.tasks).set({ status: 'ready' }).where(eq(schema.tasks.id, r.taskId));
  });
});

describe('empty trash', () => {
  it('deletes trashed applications with their history, resume files and task; keeps active ones and jobs', async () => {
    const trashed = await makeResume();
    const kept = await makeResume();
    const a1 = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: trashed.jobId, profileId: profile.id, resumeVersionId: trashed.rv.id } });
    await ctx.call('PATCH', `/api/applications/${a1.json.id}`, { token: bidder.token, body: { status: 'screening' } });
    const a2 = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: kept.jobId, profileId: profile.id, resumeVersionId: kept.rv.id } });
    await ctx.call('POST', '/api/applications/bulk-delete', { token: bidder.token, body: { ids: [a1.json.id] } });

    const r = await ctx.call('POST', '/api/applications/empty-trash', { token: bidder.token, body: {} });
    expect(r.json).toEqual({ applications: 1, resumes: 1, tasks: 1 });

    expect(await ctx.db.select().from(schema.applications).where(eq(schema.applications.id, a1.json.id))).toHaveLength(0);
    expect(await ctx.db.select().from(schema.applicationEvents).where(eq(schema.applicationEvents.applicationId, a1.json.id))).toHaveLength(0);
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, trashed.taskId))).toHaveLength(0);
    expect(await ctx.db.select().from(schema.taskEvents).where(eq(schema.taskEvents.taskId, trashed.taskId))).toHaveLength(0);
    expect(folderExists(trashed.rv.folder)).toBe(false);
    expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.id, trashed.jobId))).toHaveLength(1);

    // the active application and its resume are untouched
    expect((await ctx.call('GET', `/api/applications/${a2.json.id}`, { token: bidder.token })).json.application.resume).not.toBeNull();
    expect(folderExists(kept.rv.folder)).toBe(true);
    const trash = await ctx.call('GET', '/api/applications?trash=1', { token: bidder.token });
    expect(trash.json.applications).toHaveLength(0);
  });

  it("a bidder's empty-trash does not touch another bidder's trash; admin empties all", async () => {
    const other = await makeUser(ctx);
    await ctx.call('PUT', `/api/admin/users/${other.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
    const job = await makeJob(ctx, other.token, 999);
    const a = await ctx.call('POST', '/api/applications', { token: other.token, body: { jobId: job.id, profileId: profile.id } });
    await ctx.call('POST', '/api/applications/bulk-delete', { token: other.token, body: { ids: [a.json.id] } });
    expect((await ctx.call('POST', '/api/applications/empty-trash', { token: bidder.token, body: {} })).json.applications).toBe(0);
    expect((await ctx.call('POST', '/api/applications/empty-trash', { token: admin.token, body: {} })).json.applications).toBe(1);
  });
});

describe('deleted resume: no "Resume ready" left behind', () => {
  it('the job shows as New again in the Jobs list and leaves the Todo list', async () => {
    const r = await makeResume();
    const before = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&limit=500`, { token: bidder.token });
    expect(before.json.jobs.find((j: any) => j.id === r.jobId).taskStatus).toBe('ready');
    expect((await ctx.call('DELETE', `/api/resumes/${r.rv.id}`, { token: bidder.token })).status).toBe(200);
    const after = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&limit=500`, { token: bidder.token });
    expect(after.json.jobs.find((j: any) => j.id === r.jobId)).toMatchObject({ taskStatus: null, taskId: null });
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, r.taskId))).toHaveLength(0);
    const todo = await ctx.call('GET', '/api/tasks?mine=1&todo=1', { token: bidder.token });
    expect(todo.json.tasks.find((t: any) => t.jobId === r.jobId)).toBeUndefined();
    // a resume was made once: "hide resumed" keeps hiding it (V5-65), the list says "resumed before"
    const hidden = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&hideGenerated=1&limit=500`, { token: bidder.token });
    expect(hidden.json.jobs.map((j: any) => j.id)).not.toContain(r.jobId);
    expect(after.json.jobs.find((j: any) => j.id === r.jobId).resumedBefore).toBe(true);
  });

  it('old data: a "ready" task whose resume is already gone is shown as New', async () => {
    const r = await makeResume();
    // simulate the old behavior: resume removed, task left "ready"
    await ctx.db.update(schema.tasks).set({ resumeVersionId: null }).where(eq(schema.tasks.id, r.taskId));
    const list = await ctx.call('GET', `/api/jobs?profileId=${profile.id}&limit=500`, { token: bidder.token });
    expect(list.json.jobs.find((j: any) => j.id === r.jobId).taskStatus).toBeNull();
  });
});

describe('applied jobs are protected everywhere', () => {
  it('job delete (even "with resumes"), Todo delete and resume delete keep an applied job + resume; after the application is deleted they go', async () => {
    const r = await makeResume();
    const app = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: r.jobId, profileId: profile.id } }); // marked applied without a resume link
    const jobs = await ctx.call('POST', '/api/jobs/bulk-delete', { token: admin.token, body: { ids: [r.jobId], withResumes: true } });
    expect(jobs.json).toMatchObject({ deleted: 0, keptWithApplication: 1 });
    expect((await ctx.call('POST', `/api/tasks/${r.taskId}/discard`, { token: bidder.token, body: {} })).status).toBe(409);
    expect((await ctx.call('DELETE', `/api/resumes/${r.rv.id}`, { token: bidder.token })).status).toBe(409);
    expect(folderExists(r.rv.folder)).toBe(true);

    await ctx.call('POST', '/api/applications/bulk-delete', { token: bidder.token, body: { ids: [app.json.id] } });
    const gone = await ctx.call('POST', '/api/jobs/bulk-delete', { token: admin.token, body: { ids: [r.jobId], withResumes: true } });
    expect(gone.json.deleted).toBe(1);
    expect(folderExists(r.rv.folder)).toBe(false);
  });
});

describe('applications show their resume files', () => {
  it('marked applied without a resume link: linked to the job + profile resume; old unlinked rows still show the files', async () => {
    const r = await makeResume();
    const app = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: r.jobId, profileId: profile.id } });
    const [row] = await ctx.db.select().from(schema.applications).where(eq(schema.applications.id, app.json.id));
    expect(row!.resumeVersionId).toBe(r.rv.id);

    // old data: saved without a link
    await ctx.db.update(schema.applications).set({ resumeVersionId: null }).where(eq(schema.applications.id, app.json.id));
    const list = await ctx.call('GET', '/api/applications', { token: bidder.token });
    const inList = list.json.applications.find((a: any) => a.id === app.json.id);
    expect(inList.pdfFileId).toBe(r.pdfFileId);
    expect(inList.docxFileId).not.toBeNull();
    const detail = await ctx.call('GET', `/api/applications/${app.json.id}`, { token: bidder.token });
    expect(detail.json.application.resume.pdfFileId).toBe(r.pdfFileId);
    expect(list.json.applications.filter((a: any) => a.id === app.json.id)).toHaveLength(1);
  });
});

describe('Jobs list: hide resumed / hide resume deleted', () => {
  it('a deleted resume marks the job "resume deleted" (hidden with hideResumeDeleted) until a new resume is queued', async () => {
    const r = await makeResume();
    const list = (extra = '') => ctx.call('GET', `/api/jobs?profileId=${profile.id}&limit=500${extra}`, { token: bidder.token });
    const ids = async (extra = '') => (await list(extra)).json.jobs.map((j: any) => j.id);
    // has a resume: hidden by "hide resumed", not by "hide resume deleted"
    expect(await ids('&hideGenerated=1')).not.toContain(r.jobId);
    expect(await ids('&hideResumeDeleted=1')).toContain(r.jobId);

    await ctx.call('DELETE', `/api/resumes/${r.rv.id}`, { token: bidder.token });
    expect((await list()).json.jobs.find((j: any) => j.id === r.jobId).resumeDeleted).toBe(true);
    expect(await ids('&hideResumeDeleted=1')).not.toContain(r.jobId);
    expect(await ids('&hideGenerated=1')).not.toContain(r.jobId); // made once: still hidden by "hide resumed"

    // a new resume clears the mark
    const t = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [r.jobId] } });
    expect(t.json.created).toHaveLength(1);
    expect((await list()).json.jobs.find((j: any) => j.id === r.jobId).resumeDeleted).toBe(false);
    expect(await ids('&hideResumeDeleted=1')).toContain(r.jobId);
    await ctx.call('POST', `/api/tasks/${t.json.created[0].id}/cancel`, { token: bidder.token, body: {} });
  });
});
