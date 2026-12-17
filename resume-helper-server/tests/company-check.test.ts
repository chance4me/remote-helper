/** V5-106 Auto bid: a company this profile applied to already is not bid again. */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setupTest();
});

describe('V5-106 /applications/company-check', () => {
  it('another job of an applied company counts (same company name, any case); saved-only and trashed ones do not', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const profile = await makeProfile(ctx, admin.token);
    const acme = { company: 'Acme Research, Inc.' };
    const a = await makeJob(ctx, admin.token, 1, acme);
    const b = await makeJob(ctx, admin.token, 2, acme);
    const c = await makeJob(ctx, admin.token, 3, acme);
    await ctx.db.update(schema.jobs).set({ company: '  acme research, inc. ' }).where(eq(schema.jobs.id, b.id));
    await ctx.db.update(schema.jobs).set({ company: 'Other Co' }).where(eq(schema.jobs.id, c.id));
    const check = async (jobId: string) => (await ctx.call('GET', `/api/applications/company-check?profileId=${profile.id}&jobId=${jobId}`, { token: admin.token })).json;

    expect(await check(b.id)).toEqual({ applied: false });
    // only "saved": not an application yet
    await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: a.id, profileId: profile.id, status: 'saved' } });
    expect((await check(b.id)).applied).toBe(false);
    await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: a.id, profileId: profile.id, status: 'applied' } });
    expect(await check(b.id)).toMatchObject({ applied: true, sameJob: false, title: a.title });
    expect(await check(a.id)).toMatchObject({ applied: true, sameJob: true });
    expect(await check(c.id)).toEqual({ applied: false });
    // in the trash: does not count
    await ctx.db.update(schema.applications).set({ deletedAt: new Date() }).where(eq(schema.applications.jobId, a.id));
    expect((await check(b.id)).applied).toBe(false);
  });

  it('needs profileId and jobId; another bidder cannot ask about a profile they cannot use', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const profile = await makeProfile(ctx, admin.token);
    const job = await makeJob(ctx, admin.token, 4);
    expect((await ctx.call('GET', `/api/applications/company-check?jobId=${job.id}`, { token: admin.token })).status).toBe(400);
    const other = await makeUser(ctx);
    expect((await ctx.call('GET', `/api/applications/company-check?profileId=${profile.id}&jobId=${job.id}`, { token: other.token })).status).toBeGreaterThanOrEqual(403);
  });
});

describe('V5-170 the Todo list marks a job whose company this profile already applied to', () => {
  it('another applied job of the same company (any case / spaces) is named on the row; saved, trashed, other profiles and other companies are not', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const profile = await makeProfile(ctx, admin.token);
    const other = await makeProfile(ctx, admin.token);
    const acme = { company: 'Acme Research, Inc.' };
    const applied = await makeJob(ctx, admin.token, 11, acme);
    const todo = await makeJob(ctx, admin.token, 12, acme);
    const elsewhere = await makeJob(ctx, admin.token, 13, acme);
    await ctx.db.update(schema.jobs).set({ company: ' ACME research, inc.' }).where(eq(schema.jobs.id, todo.id));
    await ctx.db.update(schema.jobs).set({ company: 'Other Co' }).where(eq(schema.jobs.id, elsewhere.id));
    await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: profile.id, jobIds: [todo.id, elsewhere.id] } });
    await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: other.id, jobIds: [todo.id] } });
    const rows = async () => (await ctx.call('GET', '/api/tasks?mine=1&todo=1&limit=200', { token: admin.token })).json.tasks as any[];
    const row = (list: any[], jobId: string, profileId: string) => list.find((t) => t.jobId === jobId && t.profileId === profileId);

    expect(row(await rows(), todo.id, profile.id).companyApplied).toBeNull();
    // only saved: no mark
    await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: applied.id, profileId: profile.id, status: 'saved' } });
    expect(row(await rows(), todo.id, profile.id).companyApplied).toBeNull();
    await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: applied.id, profileId: profile.id, status: 'applied' } });
    const list = await rows();
    expect(row(list, todo.id, profile.id).companyApplied).toMatchObject({ jobId: applied.id, title: applied.title, status: 'applied', count: 1 });
    expect(row(list, elsewhere.id, profile.id).companyApplied).toBeNull();
    // another profile has not applied there
    expect(row(list, todo.id, other.id).companyApplied).toBeNull();
    // in the trash: no mark
    await ctx.db.update(schema.applications).set({ deletedAt: new Date() }).where(eq(schema.applications.jobId, applied.id));
    expect(row(await rows(), todo.id, profile.id).companyApplied).toBeNull();
  });
});
