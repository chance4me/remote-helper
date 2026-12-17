/** V5-99 Jobs tab "Site" search: only the jobs applied on that site (by their apply link). */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeJob, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setupTest();
});

describe('V5-99 job list by application site', () => {
  it('?site=greenhouse shows only Greenhouse jobs; the main search also finds the apply link', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const gh = await makeJob(ctx, admin.token, 1);
    const ash = await makeJob(ctx, admin.token, 2);
    await ctx.call('PATCH', `/api/jobs/${gh.id}`, { token: admin.token, body: { applyUrl: 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1' } });
    await ctx.call('PATCH', `/api/jobs/${ash.id}`, { token: admin.token, body: { applyUrl: 'https://jobs.ashbyhq.com/acme/2/application' } });
    const ids = async (qs: string) => (await ctx.call('GET', `/api/jobs?${qs}`, { token: admin.token })).json.jobs.map((j: { id: string }) => j.id);
    expect(await ids('site=greenhouse')).toEqual([gh.id]);
    expect(await ids('site=ashby')).toEqual([ash.id]);
    expect(await ids('q=ashbyhq')).toEqual([ash.id]);
  });
});
