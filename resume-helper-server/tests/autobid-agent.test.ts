/**
 * V6-3 … V6-6: the Auto agent's server side (docs/PLAN-v6-agent.md): the site list (admin edits, everyone reads,
 * counts and suggestions), job claims (one computer per job), today's application count; V6-14 the daily limit
 * set on the server.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let bidder: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
  bidder = await makeUser(ctx, { role: 'bidder' });
});

let jobNo = 100;
async function jobWithLink(applyUrl: string) {
  const j = await makeJob(ctx, admin.token, ++jobNo);
  // each its own company (one job per company per profile is claimed: V5-177)
  const r = await ctx.call('PATCH', `/api/jobs/${j.id}`, { token: admin.token, body: { applyUrl, company: `Company ${jobNo}` } });
  expect(r.status).toBe(200);
  return j;
}

describe('V6-3 the site list: one list, the admin edits it, everyone reads it', () => {
  it('starts with the five finished platforms', async () => {
    const r = await ctx.call('GET', '/api/autobid-sites', { token: bidder.token });
    expect(r.status).toBe(200);
    expect(r.json.sites.map((s: { pattern: string }) => s.pattern).sort()).toEqual(['ashby', 'greenhouse', 'gusto', 'lever', 'workday']);
    expect(r.json.sites.every((s: { kind: string; enabled: boolean }) => s.kind === 'allow' && s.enabled)).toBe(true);
  });

  it('a bidder cannot change it', async () => {
    const r = await ctx.call('POST', '/api/autobid-sites', { token: bidder.token, body: { pattern: 'rippling' } });
    expect(r.status).toBe(403);
  });

  it('the admin adds, switches off, blocks and deletes; bad or double entries are refused', async () => {
    const add = await ctx.call('POST', '/api/autobid-sites', { token: admin.token, body: { pattern: ' https://www.Rippling.com/ ', note: 'testing' } });
    expect(add.status).toBe(201);
    expect(add.json.site).toMatchObject({ pattern: 'rippling.com', kind: 'allow', enabled: true, note: 'testing', updatedBy: admin.email });
    expect((await ctx.call('POST', '/api/autobid-sites', { token: admin.token, body: { pattern: 'rippling.com' } })).status).toBe(409);
    const wide = await ctx.call('POST', '/api/autobid-sites', { token: admin.token, body: { pattern: 'jobs' } });
    expect(wide.status).toBe(400);
    expect(JSON.stringify(wide.json)).toMatch(/almost every/);

    const id = add.json.site.id as string;
    const off = await ctx.call('PATCH', `/api/autobid-sites/${id}`, { token: admin.token, body: { enabled: false, kind: 'block' } });
    expect(off.json.site).toMatchObject({ enabled: false, kind: 'block', pattern: 'rippling.com' });
    expect((await ctx.call('PATCH', `/api/autobid-sites/${id}`, { token: admin.token, body: { pattern: 'lever' } })).status).toBe(409);
    expect((await ctx.call('DELETE', `/api/autobid-sites/${id}`, { token: admin.token })).json).toEqual({ deleted: true });
    expect((await ctx.call('DELETE', `/api/autobid-sites/${id}`, { token: admin.token })).status).toBe(404);

    const audit = await ctx.db.execute(sql`select action from audit_log where entity = 'autobid_site' order by id`);
    const actions = ((audit as unknown as { rows?: Array<{ action: string }> }).rows ?? (audit as unknown as Array<{ action: string }>)).map((r) => r.action);
    expect(actions).toEqual(['autobid_site.create', 'autobid_site.update', 'autobid_site.delete']);
  });
});

describe('V6-4 the dashboard counts: matches per entry, the busiest sites not on the list', () => {
  it('counts the last 14 days of jobs', async () => {
    await jobWithLink('https://job-boards.greenhouse.io/acme/jobs/1');
    await jobWithLink('https://www.acme.com/careers?gh_jid=77');
    await jobWithLink('https://app.rippling.com/jobs/a/1');
    await jobWithLink('https://app.rippling.com/jobs/b/2');
    await jobWithLink('https://www1.jobdiva.com/portal/?a=1');
    const r = await ctx.call('GET', '/api/autobid-sites?stats=1', { token: bidder.token });
    const gh = r.json.sites.find((s: { pattern: string }) => s.pattern === 'greenhouse');
    expect(gh.matches).toBe(2);
    expect(r.json.allowedJobs).toBe(2);
    expect(r.json.suggestions.slice(0, 2)).toEqual([
      { site: 'rippling', jobs: 2 },
      { site: 'jobdiva', jobs: 1 }
    ]);
  });
});

describe('V6-5 claims: a job goes to one computer per profile', () => {
  it('first come; the same computer again; another computer after 12 hours', async () => {
    const profile = await makeProfile(ctx, admin.token);
    const [a, b, c] = [await jobWithLink('https://jobs.lever.co/x/1'), await jobWithLink('https://jobs.lever.co/x/2'), await jobWithLink('https://jobs.lever.co/x/3')];
    const home = randomUUID();
    const laptop = randomUUID();
    const claim = async (runner: string, jobIds: string[], want: number) =>
      (await ctx.call('POST', '/api/agent/claim', { token: admin.token, headers: { 'x-runner-id': runner }, body: { profileId: profile.id, jobIds, want } })).json;

    expect(await claim(home, [a.id, b.id, c.id], 2)).toMatchObject({ granted: [a.id, b.id] });
    // the laptop asks for the same jobs: only the one nobody has
    expect(await claim(laptop, [a.id, b.id, c.id], 2)).toMatchObject({ granted: [c.id] });
    // the same computer asking again gets its own job again
    expect(await claim(home, [a.id], 1)).toMatchObject({ granted: [a.id] });
    // a job that does not exist is passed over
    expect(await claim(home, [randomUUID(), b.id], 1)).toMatchObject({ granted: [b.id] });
    // the home computer stopped 13 hours ago: its job may go to the laptop
    await ctx.db.execute(sql`update agent_claims set claimed_at = now() - interval '13 hours' where job_id = ${a.id}`);
    expect(await claim(laptop, [a.id], 1)).toMatchObject({ granted: [a.id] });
    expect(await claim(home, [a.id], 1)).toMatchObject({ granted: [] });
  });

  it('a computer with no runner id, a profile not yours: refused', async () => {
    const profile = await makeProfile(ctx, admin.token);
    const j = await jobWithLink('https://jobs.lever.co/x/9');
    const none = await ctx.call('POST', '/api/agent/claim', { token: admin.token, body: { profileId: profile.id, jobIds: [j.id], want: 1 } });
    expect(none.status).toBe(400);
    const notYours = await ctx.call('POST', '/api/agent/claim', { token: bidder.token, headers: { 'x-runner-id': randomUUID() }, body: { profileId: profile.id, jobIds: [j.id], want: 1 } });
    expect(notYours.status).toBe(403);
  });
});

describe('V6-6 today: applications of the profile since this computer\'s midnight', () => {
  it('applied ones count, saved bookmarks do not', async () => {
    const profile = await makeProfile(ctx, admin.token);
    const [x, y] = [await jobWithLink('https://jobs.ashbyhq.com/a/1'), await jobWithLink('https://jobs.ashbyhq.com/a/2')];
    expect((await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: x.id, profileId: profile.id, status: 'applied' } })).status).toBeLessThan(300);
    expect((await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: y.id, profileId: profile.id, status: 'saved' } })).status).toBeLessThan(300);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const r = await ctx.call('GET', `/api/agent/today?profileId=${profile.id}&since=${encodeURIComponent(since)}`, { token: admin.token });
    expect(r.json).toEqual({ applied: 1, limit: 100 });
    const later = new Date(Date.now() + 3600_000).toISOString();
    expect((await ctx.call('GET', `/api/agent/today?profileId=${profile.id}&since=${encodeURIComponent(later)}`, { token: admin.token })).json).toEqual({ applied: 0, limit: 100 });
  });
});

describe('V6-14 the daily limit, set on the server by the admin', () => {
  it('a default for every profile, its own limit per profile; the claim never hands out more than is left; only the admin changes it', async () => {
    const p1 = await makeProfile(ctx, admin.token);
    const p2 = await makeProfile(ctx, admin.token);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const today = async (id: string) => (await ctx.call('GET', `/api/agent/today?profileId=${id}&since=${encodeURIComponent(since)}`, { token: admin.token })).json;
    const runner = randomUUID();
    const claim = async (profileId: string, jobIds: string[], want: number) =>
      (await ctx.call('POST', '/api/agent/claim', { token: admin.token, headers: { 'x-runner-id': runner }, body: { profileId, jobIds, want, since } })).json;

    // a bidder may not change it; bad numbers are refused
    expect((await ctx.call('PUT', '/api/agent/limits', { token: bidder.token, body: { dailyLimit: 5 } })).status).toBe(403);
    expect((await ctx.call('PUT', `/api/agent/limits/${p1.id}`, { token: bidder.token, body: { dailyLimit: 5 } })).status).toBe(403);
    expect((await ctx.call('PUT', '/api/agent/limits', { token: admin.token, body: { dailyLimit: -1 } })).status).toBe(400);
    expect((await ctx.call('PUT', '/api/agent/limits', { token: admin.token, body: { dailyLimit: 1001 } })).status).toBe(400);
    expect((await ctx.call('PUT', '/api/agent/limits', { token: admin.token, body: { dailyLimit: 2.5 } })).status).toBe(400);
    expect((await ctx.call('PUT', '/api/agent/limits', { token: admin.token, body: { dailyLimit: null } })).status).toBe(400);

    // the default: 100 until set, then the admin's number
    expect(await today(p1.id)).toEqual({ applied: 0, limit: 100 });
    const d = await ctx.call('PUT', '/api/agent/limits', { token: admin.token, body: { dailyLimit: 3 } });
    expect(d.status).toBe(200);
    expect(d.json).toEqual({ defaultLimit: 3 });
    expect(await today(p1.id)).toEqual({ applied: 0, limit: 3 });

    // two applied: a claim for 5 gets 1
    const [a, b] = [await jobWithLink('https://jobs.lever.co/l/1'), await jobWithLink('https://jobs.lever.co/l/2')];
    for (const j of [a, b]) {
      expect((await ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId: j.id, profileId: p1.id, status: 'applied' } })).status).toBeLessThan(300);
    }
    const jobs = [await jobWithLink('https://jobs.lever.co/l/3'), await jobWithLink('https://jobs.lever.co/l/4'), await jobWithLink('https://jobs.lever.co/l/5')];
    expect(await claim(p1.id, jobs.map((j) => j.id), 5)).toEqual({ granted: [jobs[0]!.id], limit: 3, applied: 2, company: 0 });

    // a profile's own limit wins over the default; 0 = nothing; null = the default again
    const own = await ctx.call('PUT', `/api/agent/limits/${p2.id}`, { token: admin.token, body: { dailyLimit: 0 } });
    expect(own.json).toEqual({ profileId: p2.id, dailyLimit: 0, limit: 0 });
    expect(await claim(p2.id, jobs.map((j) => j.id), 5)).toEqual({ granted: [], limit: 0, applied: 0, company: 0 });
    await ctx.call('PUT', `/api/agent/limits/${p2.id}`, { token: admin.token, body: { dailyLimit: 10 } });
    expect(await today(p2.id)).toEqual({ applied: 0, limit: 10 });
    expect((await claim(p2.id, jobs.map((j) => j.id), 2)).granted).toHaveLength(2);
    const back = await ctx.call('PUT', `/api/agent/limits/${p2.id}`, { token: admin.token, body: { dailyLimit: null } });
    expect(back.json).toEqual({ profileId: p2.id, dailyLimit: null, limit: 3 });
    expect((await ctx.call('PUT', `/api/agent/limits/${randomUUID()}`, { token: admin.token, body: { dailyLimit: 1 } })).status).toBe(404);

    // the dashboard list
    const list = await ctx.call('GET', `/api/agent/limits?since=${encodeURIComponent(since)}`, { token: admin.token });
    expect(list.status).toBe(200);
    expect(list.json.defaultLimit).toBe(3);
    expect(list.json.profiles.find((p: { id: string }) => p.id === p1.id)).toMatchObject({ dailyLimit: null, limit: 3, appliedToday: 2 });
    expect(list.json.profiles.find((p: { id: string }) => p.id === p2.id)).toMatchObject({ dailyLimit: null, limit: 3, appliedToday: 0 });
    const theirs = await ctx.call('GET', '/api/agent/limits', { token: bidder.token });
    expect(theirs.status).toBe(200);
    expect(theirs.json.profiles.some((p: { id: string }) => p.id === p1.id)).toBe(false);

    // written to the audit log
    const rows = await ctx.db.execute(sql`select action from audit_log where action like 'agent.%'`);
    const actions = (rows as unknown as { rows: Array<{ action: string }> }).rows.map((r) => r.action);
    expect(actions).toContain('agent.default_limit');
    expect(actions).toContain('agent.profile_limit');

    await ctx.call('PUT', '/api/agent/limits', { token: admin.token, body: { dailyLimit: 100 } });
  });
});
