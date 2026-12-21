/**
 * "DeepSeek is broken" dashboard alert: the extension reports its DeepSeek health (POST /runner/deepseek), the
 * dashboard polls GET /runner/alerts. Admin sees every computer, a bidder only theirs. Offline alone is no alert.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;

beforeAll(async () => {
  ctx = await setupTest();
});

describe('DeepSeek alerts', () => {
  it('a broken DeepSeek is an alert until it works again; admin sees all computers, a bidder only theirs', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const bidder = await makeUser(ctx, { role: 'bidder' });
    const pc1 = randomUUID();
    const pc2 = randomUUID();
    const report = (token: string, runnerId: string, deepseek: string) => ctx.call('POST', '/api/runner/deepseek', { token, body: { runnerId, deepseek } });
    const alerts = async (token: string) => (await ctx.call('GET', '/api/runner/alerts', { token })).json.alerts as Array<{ id: string; problem: string; message: string }>;

    // a computer that never took a resume task (autofill / Auto bid only) is registered by its report
    expect((await report(admin.token, pc1, 'need_login')).status).toBe(200);
    expect((await report(bidder.token, pc2, 'broken:AGENT_NOT_RESPONDING')).status).toBe(200);

    const all = await alerts(admin.token);
    expect(all.map((a) => a.problem).sort()).toEqual(['broken:AGENT_NOT_RESPONDING', 'need_login']);
    expect(all.find((a) => a.problem === 'need_login')!.message).toMatch(/logged out/);
    expect(all.find((a) => a.problem !== 'need_login')!.message).toMatch(/stopped responding/);
    expect((await alerts(bidder.token)).map((a) => a.problem)).toEqual(['broken:AGENT_NOT_RESPONDING']);

    // working again: the alert ends
    await report(admin.token, pc1, 'ok');
    expect((await alerts(admin.token)).map((a) => a.problem)).toEqual(['broken:AGENT_NOT_RESPONDING']);

    // only offline (no report for a while) is no alert; a broken one not seen for over a day is dropped
    await report(admin.token, pc1, 'ok');
    await ctx.db.execute(sql`update runners set last_seen_at = now() - interval '2 hours' where id = ${pc1}`);
    await ctx.db.execute(sql`update runners set last_seen_at = now() - interval '25 hours' where id = ${pc2}`);
    expect(await alerts(admin.token)).toEqual([]);
  });

  it('the resume runner heartbeat keeps the reported problem (it sends the same health value)', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const pc = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: admin.token, body: { runnerId: pc } });
    await ctx.call('POST', '/api/runner/heartbeat', { token: admin.token, body: { runnerId: pc, state: 'idle', deepseek: 'limit' } });
    const mine = (await ctx.call('GET', '/api/runner/alerts', { token: admin.token })).json.alerts.filter((a: { id: string }) => a.id.startsWith(pc));
    expect(mine.map((a: { problem: string }) => a.problem)).toEqual(['limit']);
    // a heartbeat without a value (health not known yet) changes nothing
    await ctx.call('POST', '/api/runner/heartbeat', { token: admin.token, body: { runnerId: pc, state: 'idle' } });
    expect((await ctx.call('GET', '/api/runner/alerts', { token: admin.token })).json.alerts.some((a: { id: string }) => a.id.startsWith(pc))).toBe(true);
  });

  it('needs a login and a valid computer id', async () => {
    expect((await ctx.call('GET', '/api/runner/alerts')).status).toBe(401);
    const admin = await makeUser(ctx, { role: 'admin' });
    expect((await ctx.call('POST', '/api/runner/deepseek', { token: admin.token, body: { runnerId: 'x', deepseek: 'ok' } })).status).toBe(400);
  });
});
