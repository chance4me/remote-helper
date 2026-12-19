/**
 * V7 the Auto bid tab is a queue: jobs sent to a computer's Auto bid line (by its agent or by a person) are claimed
 * on the server and leave the Jobs list (`hideQueued`); the claim stays fresh while the job is in the line; removed
 * by a person it comes back; given up on by the agent it comes back marked (`autoBidFailed`) and no agent claims it
 * again, until a person sends it again.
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

let jobNo = 700;
async function job() {
  const j = await makeJob(ctx, admin.token, ++jobNo);
  const r = await ctx.call('PATCH', `/api/jobs/${j.id}`, { token: admin.token, body: { applyUrl: `https://jobs.lever.co/x/${jobNo}`, company: `Queue Co ${jobNo}` } });
  expect(r.status).toBe(200);
  return j as { id: string };
}

const home = randomUUID();
const laptop = randomUUID();
const post = (path: string, runner: string | null, body: unknown, token = admin.token) =>
  ctx.call('POST', `/api/agent/${path}`, { token, headers: runner ? { 'x-runner-id': runner } : {}, body });

async function listed(profileId: string, hideQueued = true) {
  const r = await ctx.call('GET', `/api/jobs?profileId=${profileId}&limit=500${hideQueued ? '&hideQueued=1' : ''}`, { token: admin.token });
  expect(r.status).toBe(200);
  return new Map<string, { autoBidFailed: string | null }>(r.json.jobs.map((j: { id: string; autoBidFailed: string | null }) => [j.id, j]));
}

describe('V7 hold: jobs sent to the Auto bid tab leave the Jobs list', () => {
  it('held by this computer: hidden (only with hideQueued, only for this profile); another computer gets them as taken', async () => {
    const p = await makeProfile(ctx, admin.token);
    const other = await makeProfile(ctx, admin.token);
    const [a, b] = [await job(), await job()];
    const r = await post('hold', home, { profileId: p.id, jobIds: [a.id] });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ held: [a.id], taken: [] });

    const list = await listed(p.id);
    expect(list.has(a.id)).toBe(false);
    expect(list.has(b.id)).toBe(true);
    expect((await listed(p.id, false)).has(a.id)).toBe(true);
    expect((await listed(other.id)).has(a.id)).toBe(true);

    // the same computer again: still its own; the laptop: taken
    expect((await post('hold', home, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ held: [a.id], taken: [] });
    expect((await post('hold', laptop, { profileId: p.id, jobIds: [a.id, b.id] })).json).toEqual({ held: [b.id], taken: [a.id] });
    // a job the agent claimed is held too (the agent's claim and a person's hold are one claim)
    const c = await job();
    expect((await post('claim', laptop, { profileId: p.id, jobIds: [c.id], want: 1 })).json.granted).toEqual([c.id]);
    expect((await post('hold', home, { profileId: p.id, jobIds: [c.id] })).json.taken).toEqual([c.id]);
  });

  it('refresh keeps the claim; a claim not refreshed for 12 hours shows the job again and another computer may take it', async () => {
    const p = await makeProfile(ctx, admin.token);
    const a = await job();
    await post('hold', home, { profileId: p.id, jobIds: [a.id] });
    await ctx.db.execute(sql`update agent_claims set claimed_at = now() - interval '11 hours' where job_id = ${a.id}`);
    expect((await post('refresh', home, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ refreshed: 1 });
    expect((await post('refresh', laptop, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ refreshed: 0 }); // not its claim
    await ctx.db.execute(sql`update agent_claims set claimed_at = now() - interval '11 hours' where job_id = ${a.id}`);
    expect((await listed(p.id)).has(a.id)).toBe(false);

    await ctx.db.execute(sql`update agent_claims set claimed_at = now() - interval '13 hours' where job_id = ${a.id}`);
    expect((await listed(p.id)).has(a.id)).toBe(true);
    expect((await post('hold', laptop, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ held: [a.id], taken: [] });
  });
});

describe('V7 release: removed by a person, or given up on by the agent', () => {
  it('removed (×): the claim goes, the job is back in the Jobs list; another computer cannot release it', async () => {
    const p = await makeProfile(ctx, admin.token);
    const a = await job();
    await post('hold', home, { profileId: p.id, jobIds: [a.id] });
    expect((await post('release', laptop, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ released: 0 });
    expect((await listed(p.id)).has(a.id)).toBe(false);
    expect((await post('release', home, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ released: 1 });
    expect((await listed(p.id)).get(a.id)).toMatchObject({ autoBidFailed: null });
  });

  it('given up: back in the Jobs list with the reason; no agent claims it again (any computer); a person sends it again: the mark goes', async () => {
    const p = await makeProfile(ctx, admin.token);
    const a = await job();
    expect((await post('claim', home, { profileId: p.id, jobIds: [a.id], want: 1 })).json.granted).toEqual([a.id]);
    const r = await post('release', home, { profileId: p.id, jobIds: [a.id], gaveUp: { reason: 'Auto bid failed twice: no Submit button.' } });
    expect(r.json).toEqual({ released: 1 });
    expect((await listed(p.id)).get(a.id)).toMatchObject({ autoBidFailed: 'Auto bid failed twice: no Submit button.' });

    // no agent picks it again, not even after 12 hours, not the laptop either
    await ctx.db.execute(sql`update agent_claims set claimed_at = now() - interval '13 hours' where job_id = ${a.id}`);
    for (const runner of [home, laptop]) {
      expect((await post('claim', runner, { profileId: p.id, jobIds: [a.id], want: 1 })).json).toMatchObject({ granted: [], gaveUp: 1 });
    }
    // refresh and a plain release leave the mark alone
    expect((await post('refresh', home, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ refreshed: 0 });
    expect((await post('release', home, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ released: 0 });
    expect((await listed(p.id)).get(a.id)?.autoBidFailed).toMatch(/failed twice/);

    // a person sends it again (Auto bid button), from any computer: held, the mark is gone, hidden again
    expect((await post('hold', laptop, { profileId: p.id, jobIds: [a.id] })).json).toEqual({ held: [a.id], taken: [] });
    expect((await listed(p.id)).has(a.id)).toBe(false);
    expect((await listed(p.id, false)).get(a.id)).toMatchObject({ autoBidFailed: null });
  });

  it('a given-up job does not hold its company for other jobs of that company', async () => {
    const p = await makeProfile(ctx, admin.token);
    const a = await job();
    const b = await job();
    // same company for both
    await ctx.call('PATCH', `/api/jobs/${b.id}`, { token: admin.token, body: { company: `Queue Co ${jobNo - 1}` } });
    await post('claim', home, { profileId: p.id, jobIds: [a.id], want: 1 });
    expect((await post('claim', home, { profileId: p.id, jobIds: [b.id], want: 1 })).json.granted).toEqual([]); // company in a line
    await post('release', home, { profileId: p.id, jobIds: [a.id], gaveUp: { reason: 'x' } });
    expect((await post('claim', home, { profileId: p.id, jobIds: [b.id], want: 1 })).json.granted).toEqual([b.id]);
  });
});

describe('V7 refused', () => {
  it('no runner id, a profile not yours, bad input', async () => {
    const p = await makeProfile(ctx, admin.token);
    const a = await job();
    for (const path of ['hold', 'refresh', 'release']) {
      expect((await post(path, null, { profileId: p.id, jobIds: [a.id] })).status).toBe(400);
      expect((await post(path, home, { profileId: p.id, jobIds: [a.id] }, bidder.token)).status).toBe(403);
      expect((await post(path, home, { profileId: p.id, jobIds: [] })).status).toBe(400);
    }
    expect((await post('release', home, { profileId: p.id, jobIds: [a.id], gaveUp: { reason: 'x'.repeat(501) } })).status).toBe(400);
  });
});
