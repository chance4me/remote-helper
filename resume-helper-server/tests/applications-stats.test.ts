import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { purgeTrash } from '../src/server/services/applications';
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

async function apply(n: number) {
  const job = await makeJob(ctx, bidder.token, n);
  const r = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id, status: 'applied' } });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe('T13 applications', () => {
  it('T13-02/03 mark applied, then status changes create events in order', async () => {
    const id = await apply(1);
    await ctx.call('PATCH', `/api/applications/${id}`, { token: bidder.token, body: { status: 'screening', statusNote: 'Recruiter call' } });
    await ctx.call('PATCH', `/api/applications/${id}`, { token: bidder.token, body: { status: 'technical', contactEmail: 'rec@acme.example' } });
    const d = await ctx.call('GET', `/api/applications/${id}`, { token: bidder.token });
    expect(d.json.application.status).toBe('technical');
    expect(d.json.application.contactEmail).toBe('rec@acme.example');
    expect(d.json.application.appliedAt).not.toBeNull();
    expect(d.json.application.events.map((e: any) => e.toStatus)).toEqual(['applied', 'screening', 'technical']);
    expect(d.json.application.company.foundedYear).toBe(2016);
  });

  it('marking the same job+profile again does not duplicate', async () => {
    const job = await makeJob(ctx, bidder.token, 2);
    const a = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    const b = await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    expect(b.json.id).toBe(a.json.id);
    expect(b.json.created).toBe(false);
  });

  it('T13-04/05 search and filters', async () => {
    const r = await ctx.call('GET', '/api/applications?q=number%201.', { token: bidder.token });
    expect(r.json.applications).toHaveLength(1);
    const s = await ctx.call('GET', '/api/applications?status=technical', { token: bidder.token });
    expect(s.json.applications).toHaveLength(1);
    const today = new Date().toISOString().slice(0, 10);
    const d = await ctx.call('GET', `/api/applications?from=${today}&to=${today}&tz=UTC`, { token: bidder.token });
    expect(d.json.applications.length).toBeGreaterThanOrEqual(2);
    const none = await ctx.call('GET', '/api/applications?from=2000-01-01&to=2000-01-02', { token: bidder.token });
    expect(none.json.applications).toHaveLength(0);
  });

  it('T13-06/07/08 bulk delete -> trash -> restore -> purge', async () => {
    const ids = [await apply(3), await apply(4)];
    const del = await ctx.call('POST', '/api/applications/bulk-delete', { token: bidder.token, body: { ids } });
    expect(del.json.deleted).toBe(2);
    const trash = await ctx.call('GET', '/api/applications?trash=1', { token: bidder.token });
    expect(trash.json.applications.map((a: any) => a.id).sort()).toEqual([...ids].sort());
    await ctx.call('POST', `/api/applications/${ids[0]}/restore`, { token: bidder.token, body: {} });
    const list = await ctx.call('GET', '/api/applications', { token: bidder.token });
    expect(list.json.applications.map((a: any) => a.id)).toContain(ids[0]);
    await ctx.db.update(schema.applications).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(schema.applications.id, ids[1]!));
    expect(await purgeTrash()).toBe(1);
  });

  it('a bidder cannot see another bidder applications', async () => {
    const other = await makeUser(ctx);
    const r = await ctx.call('GET', '/api/applications', { token: other.token });
    expect(r.json.applications).toHaveLength(0);
  });
});

describe('T14 stats', () => {
  it('T14-01/02 day buckets use the local time zone', async () => {
    const id = await apply(10);
    // 2026-03-10 23:30 in New York = 2026-03-11 03:30 UTC
    await ctx.db.update(schema.applications).set({ appliedAt: new Date('2026-03-11T03:30:00Z') }).where(eq(schema.applications.id, id));
    const ny = await ctx.call('GET', '/api/stats?from=2026-03-01&to=2026-03-31&tz=America/New_York', { token: admin.token });
    expect(ny.json.buckets).toEqual([{ bucket: '2026-03-10', total: 1, byStatus: { applied: 1 } }]);
    const utc = await ctx.call('GET', '/api/stats?from=2026-03-01&to=2026-03-31&tz=UTC', { token: admin.token });
    expect(utc.json.buckets[0].bucket).toBe('2026-03-11');
  });

  it('T14-03/04 week/month buckets and status filter; activity view', async () => {
    const m = await ctx.call('GET', '/api/stats?groupBy=month&tz=UTC', { token: admin.token });
    expect(m.json.groupBy).toBe('month');
    expect(m.json.total).toBeGreaterThan(0);
    const tech = await ctx.call('GET', '/api/stats?status=technical&tz=UTC', { token: admin.token });
    expect(tech.json.totals).toEqual({ technical: 1 });
    const act = await ctx.call('GET', '/api/stats?view=activity&status=screening&tz=UTC', { token: admin.token });
    expect(act.json.view).toBe('activity');
    expect(act.json.totals.screening).toBe(1);
  });
});
