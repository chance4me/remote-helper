/**
 * V5-94 one login on two computers: a resume queued on a computer is made ONLY by that computer's runner (its own
 * DeepSeek), also when it is offline (it waits for it). Dashboard tasks (no computer): any runner of the user.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;

beforeAll(async () => {
  ctx = await setupTest();
});

describe('V5-94 two computers, one login', () => {
  it("each computer's runner makes the resumes queued there, never the other computer's", async () => {
    const user = await makeUser(ctx, { role: 'admin' });
    const profile = await makeProfile(ctx, user.token);
    const home = randomUUID();
    const laptop = randomUUID();
    for (const runnerId of [home, laptop]) await ctx.call('POST', '/api/runner/register', { token: user.token, body: { runnerId } });
    const claim = async (runnerId: string) => (await ctx.call('POST', '/api/runner/claim', { token: user.token, body: { runnerId } })).json.task;

    // the laptop queues a job: the home runner (asking first) does not take it, the laptop runner does
    const a = await makeJob(ctx, user.token, 1);
    await ctx.call('POST', '/api/tasks', { token: user.token, body: { profileId: profile.id, jobIds: [a.id] }, headers: { 'x-runner-id': laptop } });
    expect(await claim(home)).toBeNull();
    expect((await claim(laptop)).title).toBe(a.title);

    // queued from the dashboard (no computer): any runner
    const b = await makeJob(ctx, user.token, 2);
    await ctx.call('POST', '/api/tasks', { token: user.token, body: { profileId: profile.id, jobIds: [b.id] } });
    const tb = await claim(home);
    expect(tb.title).toBe(b.title);
    // (a claim means "this runner is free": its unfinished task would go back to the queue, so b is finished here)
    await ctx.call('POST', `/api/tasks/${tb.id}/cancel`, { token: user.token, body: {} });

    // the laptop goes offline: its task waits for it (never made with the home computer's DeepSeek)
    const c = await makeJob(ctx, user.token, 3);
    await ctx.call('POST', '/api/tasks', { token: user.token, body: { profileId: profile.id, jobIds: [c.id] }, headers: { 'x-runner-id': laptop } });
    await ctx.db.execute(sql`update runners set last_seen_at = now() - interval '10 minutes' where id = ${laptop}`);
    expect(await claim(home)).toBeNull();
    expect((await claim(laptop)).title).toBe(c.title);

    // a runner id of another user is not kept (the task belongs to no computer)
    const other = await makeUser(ctx, { role: 'admin' });
    const foreign = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: other.token, body: { runnerId: foreign } });
    const d = await makeJob(ctx, user.token, 4);
    await ctx.call('POST', '/api/tasks', { token: user.token, body: { profileId: profile.id, jobIds: [d.id] }, headers: { 'x-runner-id': foreign } });
    expect((await claim(home)).title).toBe(d.title);
  });
});
