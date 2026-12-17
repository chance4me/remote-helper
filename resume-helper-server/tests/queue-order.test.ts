import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;

beforeAll(async () => {
  ctx = await setupTest();
});

describe('a failed task does not block the queue', () => {
  it('a task that failed and went back to the queue waits behind tasks never tried; after its last attempt it is Failed', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const profile = await makeProfile(ctx, admin.token);
    const runnerId = randomUUID();
    await ctx.call('POST', '/api/runner/register', { token: admin.token, body: { runnerId } });
    const a = await makeJob(ctx, admin.token, 1);
    const b = await makeJob(ctx, admin.token, 2);
    const c = await makeJob(ctx, admin.token, 3);
    await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: profile.id, jobIds: [a.id, b.id, c.id] } });

    const claim = async () => (await ctx.call('POST', '/api/runner/claim', { token: admin.token, body: { runnerId } })).json.task;
    const fail = (id: string) => ctx.call('POST', `/api/runner/tasks/${id}/fail`, { token: admin.token, body: { runnerId, code: 'EMPTY_ANSWER', message: 'empty' } });

    const first = await claim();
    expect(first.title).toBe(a.title);
    await fail(first.id); // retryable -> back to the queue, attempt 1
    const second = await claim();
    expect(second.title).toBe(b.title); // NOT the failed one again
    await ctx.call('POST', `/api/tasks/${second.id}/cancel`, { token: admin.token, body: {} });
    const third = await claim();
    expect(third.title).toBe(c.title);
    await ctx.call('POST', `/api/tasks/${third.id}/cancel`, { token: admin.token, body: {} });

    // only the failed one is left: it gets its retries, then ends as Failed (queue empty)
    for (let i = 0; i < 5; i++) {
      const t = await claim();
      if (!t) break;
      expect(t.title).toBe(a.title);
      await fail(t.id);
    }
    expect(await claim()).toBeNull();
    const list = await ctx.call('GET', '/api/tasks?mine=1', { token: admin.token });
    expect(list.json.tasks.find((t: any) => t.jobId === a.id).status).toBe('failed');
  });
});
