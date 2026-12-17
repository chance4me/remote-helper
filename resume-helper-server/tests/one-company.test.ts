/** V5-177 One application per company per profile: the same company however it is written; queue, Jobs list, claim. */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { SAMPLE_RESUME, fakePdfBase64, makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let n = 500;
beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
});

/** A job of this company (saved as a board would save it: the company row follows the name). */
async function jobAt(company: string, applyUrl?: string) {
  const j = await makeJob(ctx, admin.token, ++n);
  const r = await ctx.call('PATCH', `/api/jobs/${j.id}`, { token: admin.token, body: { company, ...(applyUrl ? { applyUrl } : {}) } });
  expect(r.status).toBe(200);
  return j;
}
const apply = (jobId: string, profileId: string, status = 'applied') => ctx.call('POST', '/api/applications', { token: admin.token, body: { jobId, profileId, status } });
const check = async (profileId: string, jobId: string) =>
  (await ctx.call('GET', `/api/applications/company-check?profileId=${profileId}&jobId=${jobId}`, { token: admin.token })).json;

describe('V5-177 the same company, however the boards write it', () => {
  it('case, punctuation, "&" / "and" and endings like Inc / LLC do not count; another company does', async () => {
    const p = await makeProfile(ctx, admin.token);
    const done = await jobAt('Globex Holdings, Inc.');
    await apply(done.id, p.id);
    for (const name of ['GLOBEX HOLDINGS', 'Globex Holdings LLC', ' globex   holdings ']) {
      const j = await jobAt(name);
      expect(await check(p.id, j.id)).toMatchObject({ applied: true, sameJob: false, title: done.title, company: 'Globex Holdings, Inc.' });
    }
    expect((await check(p.id, (await jobAt('Globex Media')).id)).applied).toBe(false);
    const amp = await jobAt('Smith & Wesson Brands');
    await apply(amp.id, p.id);
    expect((await check(p.id, (await jobAt('Smith and Wesson Brands, Inc.')).id)).applied).toBe(true);
  });

  it('"Unknown company" and "Confidential" jobs are never the same company as each other', async () => {
    const p = await makeProfile(ctx, admin.token);
    const u1 = await jobAt('');
    const c1 = await jobAt('Confidential');
    await apply(u1.id, p.id);
    await apply(c1.id, p.id);
    expect((await check(p.id, (await jobAt('Unknown company')).id)).applied).toBe(false);
    expect((await check(p.id, (await jobAt('Confidential Company')).id)).applied).toBe(false);
    // the job itself applied: still known
    expect(await check(p.id, u1.id)).toMatchObject({ applied: true, sameJob: true });
  });

  it('the Todo mark uses the same rule (and never marks "Unknown company" jobs)', async () => {
    const p = await makeProfile(ctx, admin.token);
    const done = await jobAt('Initech Corp.');
    const todo = await jobAt('INITECH');
    const u1 = await jobAt('');
    const u2 = await jobAt('');
    expect((await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: p.id, jobIds: [todo.id, u2.id] } })).status).toBeLessThan(300);
    await apply(done.id, p.id);
    await apply(u1.id, p.id);
    const rows = (await ctx.call('GET', '/api/tasks?mine=1&todo=1&limit=200', { token: admin.token })).json.tasks as any[];
    const row = (jobId: string) => rows.find((t) => t.jobId === jobId && t.profileId === p.id);
    expect(row(todo.id).companyApplied).toMatchObject({ jobId: done.id, title: done.title, status: 'applied', count: 1 });
    expect(row(u2.id).companyApplied).toBeNull();
  });
});

describe('V5-177 the resume queue makes no resume for a company already applied to', () => {
  it('skipped as company_applied (with the job applied to there); "Make again" (force) makes it; the job itself applied stays "applied"', async () => {
    const p = await makeProfile(ctx, admin.token);
    const done = await jobAt('Hooli');
    const next = await jobAt('Hooli, Inc.');
    const other = await jobAt('Pied Piper');
    await apply(done.id, p.id);
    const r = (await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: p.id, jobIds: [next.id, other.id, done.id] } })).json;
    expect(r.created.map((t: { jobId: string }) => t.jobId)).toEqual([other.id]);
    expect(r.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ jobId: next.id, reason: 'company_applied', company: 'Hooli, Inc.', appliedTitle: done.title, taskId: null }),
        expect.objectContaining({ jobId: done.id, reason: 'applied' })
      ])
    );
    const forced = (await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: p.id, jobIds: [next.id], force: true } })).json;
    expect(forced.created.map((t: { jobId: string }) => t.jobId)).toEqual([next.id]);
    // another profile has not applied there: queued
    const p2 = await makeProfile(ctx, admin.token);
    expect((await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: p2.id, jobIds: [next.id] } })).json.created).toHaveLength(1);
  });

  it(`a resume already made for it is named, so Auto bid's "Again" bids with it`, async () => {
    const runnerId = randomUUID();
    expect((await ctx.call('POST', '/api/runner/register', { token: admin.token, body: { runnerId, name: 'Test runner' } })).status).toBe(200);
    const p = await makeProfile(ctx, admin.token, {
      experience: [
        { company: 'Northwind Analytics', title: 'Senior Program Analyst', period: 'Jun 2023 - Aug 2026' },
        { company: 'Contoso Research', title: 'Program Analyst', period: 'Dec 2020 - May 2023' }
      ]
    });
    const done = await jobAt('Umbrella Labs');
    const next = await jobAt('Umbrella Labs');
    // only this resume waits (the runner takes the oldest one)
    await ctx.db.update(schema.tasks).set({ status: 'cancelled' }).where(eq(schema.tasks.status, 'queued'));
    const taskId = (await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: p.id, jobIds: [next.id] } })).json.created[0].id as string;
    expect((await ctx.call('POST', '/api/runner/claim', { token: admin.token, body: { runnerId } })).json.task?.id).toBe(taskId);
    const fence = '```';
    const text = `Here is the tailored resume:\n${fence}json\n${JSON.stringify(SAMPLE_RESUME, null, 2)}\n${fence}\n`;
    expect((await ctx.call('POST', `/api/runner/tasks/${taskId}/answer`, { token: admin.token, body: { runnerId, text, codeBlocks: [] } })).status).toBe(200);
    expect((await ctx.call('POST', `/api/runner/tasks/${taskId}/pdf`, { token: admin.token, body: { runnerId, pdfBase64: fakePdfBase64(1) } })).status).toBe(200);
    await apply(done.id, p.id);
    const r = (await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: p.id, jobIds: [next.id] } })).json;
    expect(r.created).toHaveLength(0);
    expect(r.skipped[0]).toMatchObject({ jobId: next.id, reason: 'company_applied', taskId, appliedTitle: done.title });
  });
});

describe('V5-177 the Jobs list and the Auto agent claim', () => {
  it('the Jobs list names the job applied to at the same company (for the chosen profile only)', async () => {
    const p = await makeProfile(ctx, admin.token);
    const done = await jobAt('Vandelay Industries');
    const next = await jobAt('VANDELAY INDUSTRIES LLC');
    await apply(done.id, p.id);
    const list = (await ctx.call('GET', `/api/jobs?profileId=${p.id}&limit=500`, { token: admin.token })).json.jobs as any[];
    expect(list.find((j) => j.id === next.id).companyApplied).toMatchObject({ jobId: done.id, title: done.title, count: 1 });
    expect(list.find((j) => j.id === done.id).companyApplied).toBeNull();
    const plain = (await ctx.call('GET', '/api/jobs?limit=500', { token: admin.token })).json.jobs as any[];
    expect(plain.find((j) => j.id === next.id).companyApplied).toBeNull();
  });

  it('the claim gives one job per company: never a company applied to, never a second job of a company claimed in the last 12 hours', async () => {
    const p = await makeProfile(ctx, admin.token);
    const home = randomUUID();
    const laptop = randomUUID();
    const claim = async (runner: string, jobIds: string[], want: number) =>
      (await ctx.call('POST', '/api/agent/claim', { token: admin.token, headers: { 'x-runner-id': runner }, body: { profileId: p.id, jobIds, want } })).json;
    const done = await jobAt('Stark Industries', 'https://jobs.lever.co/stark/1');
    const stark = await jobAt('Stark Industries Inc', 'https://jobs.lever.co/stark/2');
    const [w1, w2] = [await jobAt('Wayne Enterprises', 'https://jobs.lever.co/wayne/1'), await jobAt('Wayne Enterprises, LLC', 'https://jobs.lever.co/wayne/2')];
    const oscorp = await jobAt('Oscorp', 'https://jobs.lever.co/oscorp/1');
    await apply(done.id, p.id);

    expect(await claim(home, [stark.id, w1.id, w2.id, oscorp.id], 5)).toMatchObject({ granted: [w1.id, oscorp.id], company: 2 });
    // the same computer again: its own job again, still not the second Wayne job
    expect(await claim(home, [w1.id, w2.id], 2)).toMatchObject({ granted: [w1.id], company: 1 });
    // another computer: not the second Wayne job either
    expect(await claim(laptop, [w2.id], 1)).toMatchObject({ granted: [], company: 1 });
    // the Wayne claim is 13 hours old (that computer stopped): the second Wayne job may go now
    await ctx.db.execute(sql`update agent_claims set claimed_at = now() - interval '13 hours' where job_id = ${w1.id}`);
    expect(await claim(laptop, [w2.id], 1)).toMatchObject({ granted: [w2.id], company: 0 });
  });
});
