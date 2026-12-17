/** V5-180 Jobs tab Delete / Show deleted / Show again (per profile). */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setupTest();
});

describe('V5-180 deleting jobs in the Jobs tab and showing them again', () => {
  it('deleted jobs leave the list for that profile only; other jobs of the company stay; Show deleted lists them; Show again brings them back', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const p = await makeProfile(ctx, admin.token);
    const other = await makeProfile(ctx, admin.token);
    const a = await makeJob(ctx, admin.token, 1, { company: 'Same Co' });
    const b = await makeJob(ctx, admin.token, 2, { company: 'Same Co' });
    const applied = await makeJob(ctx, admin.token, 3);
    await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: applied.id, profileId: p.id, status: 'applied' } });
    const ids = async (profileId: string, extra = '&hideResumeDeleted=1') =>
      ((await ctx.call('GET', `/api/jobs?profileId=${profileId}&limit=500${extra}`, { token: admin.token })).json.jobs as Array<{ id: string }>).map((j) => j.id);

    const del = await ctx.call('POST', '/api/jobs/dismiss-bulk', { token: admin.token, body: { profileId: p.id, ids: [a.id, applied.id] } });
    expect(del.json).toMatchObject({ deleted: 1, failed: [{ jobId: applied.id, message: expect.stringMatching(/marked applied/) }] });
    const list = await ids(p.id);
    expect(list).not.toContain(a.id);
    expect(list).toContain(b.id); // the same company still shows
    expect(await ids(other.id)).toContain(a.id); // another profile still has it
    expect(await ids(p.id, '&onlyDeleted=1')).toEqual([a.id]);

    expect((await ctx.call('POST', '/api/jobs/restore-bulk', { token: admin.token, body: { profileId: p.id, ids: [a.id] } })).json).toEqual({ restored: 1 });
    expect(await ids(p.id)).toContain(a.id);
    expect(await ids(p.id, '&onlyDeleted=1')).toEqual([]);
  });

  it('a profile you cannot use is refused', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const p = await makeProfile(ctx, admin.token);
    const j = await makeJob(ctx, admin.token, 9);
    const bidder = await makeUser(ctx);
    expect((await ctx.call('POST', '/api/jobs/dismiss-bulk', { token: bidder.token, body: { profileId: p.id, ids: [j.id] } })).status).toBeGreaterThanOrEqual(403);
    expect((await ctx.call('POST', '/api/jobs/restore-bulk', { token: bidder.token, body: { profileId: p.id, ids: [j.id] } })).status).toBeGreaterThanOrEqual(403);
  });
});
