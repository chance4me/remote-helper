import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { makeJob, makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;
let bidder: Awaited<ReturnType<typeof makeUser>>;
let stranger: Awaited<ReturnType<typeof makeUser>>;
let profile: { id: string };

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
  bidder = await makeUser(ctx);
  stranger = await makeUser(ctx);
  profile = await makeProfile(ctx, admin.token);
  await ctx.call('PUT', `/api/admin/users/${bidder.id}/profiles`, { token: admin.token, body: { profileIds: [profile.id] } });
  await ctx.call('PATCH', `/api/profiles/${profile.id}`, { token: admin.token, body: { fields: { gender: 'Man', city: 'Austin', workPreference: 'Remote' } } });
});

describe('V3 apply context + chat', () => {
  it('V3-02 context returns job, company, profile fields; other bidders get 403', async () => {
    const job = await makeJob(ctx, bidder.token, 1);
    const r = await ctx.call('GET', `/api/apply/context?jobId=${job.id}&profileId=${profile.id}`, { token: bidder.token });
    expect(r.status).toBe(200);
    expect(r.json.job.title).toBe(job.title);
    expect(r.json.company.foundedYear).toBe(2016);
    expect(r.json.profile.fields).toMatchObject({ gender: 'Man', city: 'Austin', workPreference: 'Remote' });
    expect(r.json.resume).toBeNull();
    expect(r.json.session).toBeNull();
    const no = await ctx.call('GET', `/api/apply/context?jobId=${job.id}&profileId=${profile.id}`, { token: stranger.token });
    expect(no.status).toBe(403);
  });

  it('V3-21 apply chat link saved once per job + profile, updated later', async () => {
    const job = await makeJob(ctx, bidder.token, 2);
    const body = { jobId: job.id, profileId: profile.id, chatUrl: 'https://chat.deepseek.com/a/chat/s/abc' };
    expect((await ctx.call('PUT', '/api/apply/session', { token: bidder.token, body })).status).toBe(200);
    await ctx.call('PUT', '/api/apply/session', { token: bidder.token, body: { ...body, chatUrl: 'https://chat.deepseek.com/a/chat/s/def' } });
    const s = await ctx.call('GET', `/api/apply/session?jobId=${job.id}&profileId=${profile.id}`, { token: bidder.token });
    expect(s.json.session.chatUrl).toBe('https://chat.deepseek.com/a/chat/s/def');
    expect((await ctx.call('PUT', '/api/apply/session', { token: bidder.token, body: { ...body, chatUrl: 'https://evil.example/x' } })).status).toBe(400);
    expect((await ctx.call('PUT', '/api/apply/session', { token: stranger.token, body })).status).toBe(403);
  });

  it('deleting a job removes its apply chat link', async () => {
    const job = await makeJob(ctx, bidder.token, 3);
    await ctx.call('PUT', '/api/apply/session', { token: bidder.token, body: { jobId: job.id, profileId: profile.id, chatUrl: 'https://chat.deepseek.com/a/chat/s/x' } });
    const r = await ctx.call('POST', '/api/jobs/bulk-delete', { token: admin.token, body: { ids: [job.id] } });
    expect(r.json.deleted).toBe(1);
  });
});

describe('V3 answer memory', () => {
  it('saves (encrypted), skips job-specific, updates same question', async () => {
    const r = await ctx.call('POST', '/api/apply/memory', {
      token: bidder.token,
      body: {
        profileId: profile.id,
        company: 'Acme',
        answers: [
          { question: 'Are you authorized to work in the US? *', kind: 'single_choice', answer: 'Yes' },
          { question: 'Why do you want to work at Acme?', kind: 'textarea', answer: 'Because' }
        ]
      }
    });
    expect(r.json).toEqual({ saved: 1, skipped: 1 });
    await ctx.call('POST', '/api/apply/memory', {
      token: bidder.token,
      body: { profileId: profile.id, answers: [{ question: 'Are you authorized to work in the US?', kind: 'single_choice', answer: 'Yes, I am' }] }
    });
    const list = await ctx.call('GET', `/api/apply/memory?profileId=${profile.id}`, { token: bidder.token });
    expect(list.json.memory).toHaveLength(1);
    expect(list.json.memory[0]).toMatchObject({ answer: 'Yes, I am', uses: 2 });
    const raw = await ctx.db.select().from(schema.answerMemory);
    expect(raw[0]!.answerEnc).not.toContain('Yes');
    expect((await ctx.call('GET', `/api/apply/memory?profileId=${profile.id}`, { token: stranger.token })).status).toBe(403);
    const del = await ctx.call('DELETE', `/api/apply/memory/${list.json.memory[0].id}?profileId=${profile.id}`, { token: bidder.token });
    expect(del.json.deleted).toBe(1);
  });

  it('V7-H4 never keeps work history / education answers or dates (they come from the resume made for each job)', async () => {
    const r = await ctx.call('POST', '/api/apply/memory', {
      token: bidder.token,
      body: {
        profileId: profile.id,
        company: 'Dropbox',
        answers: [
          { question: 'Company name', kind: 'text', answer: 'Captivation Software, LLC' },
          { question: 'Title', kind: 'text', answer: 'Senior Engineer' },
          { question: 'Start date year', kind: 'text', answer: '2026' },
          { question: 'Start Date', kind: 'date', answer: '07/2015' },
          { question: 'Current role', kind: 'checkbox', answer: 'Checked' },
          { question: 'School', kind: 'text', answer: 'Nanjing University' },
          { question: 'Did you graduate?', kind: 'single_choice', answer: 'Yes' }
        ]
      }
    });
    expect(r.json).toEqual({ saved: 1, skipped: 6 });
    const list = await ctx.call('GET', `/api/apply/memory?profileId=${profile.id}`, { token: bidder.token });
    expect(list.json.memory.map((m: { question: string }) => m.question)).toEqual(['Did you graduate?']);
  });
});

describe('V3-63 shared recipes', () => {
  const data = { add: [{ sig: 'div#q1', label: 'Salary', kind: 'text' }], fix: [], ignore: ['input#search'], macros: [] };
  it('anyone saves; version conflict; match by keys in order; only admin deletes', async () => {
    const a = await ctx.call('PUT', '/api/recipes', { token: bidder.token, body: { key: 'platform:greenhouse', data } });
    expect(a.status).toBe(200);
    expect(a.json.recipe.version).toBe(1);
    const b = await ctx.call('PUT', '/api/recipes', { token: stranger.token, body: { key: 'platform:greenhouse', data, baseVersion: 1 } });
    expect(b.json.recipe.version).toBe(2);
    const stale = await ctx.call('PUT', '/api/recipes', { token: bidder.token, body: { key: 'platform:greenhouse', data, baseVersion: 1 } });
    expect(stale.status).toBe(409);
    await ctx.call('PUT', '/api/recipes', { token: bidder.token, body: { key: 'host:boards.greenhouse.io', data } });
    const m = await ctx.call('GET', '/api/recipes?keys=host:boards.greenhouse.io,platform:greenhouse,platform:lever', { token: stranger.token });
    expect(m.json.recipes.map((r: any) => r.key)).toEqual(['host:boards.greenhouse.io', 'platform:greenhouse']);
    expect((await ctx.call('PUT', '/api/recipes', { token: bidder.token, body: { key: 'bad key', data } })).status).toBe(400);
    expect((await ctx.call('DELETE', `/api/recipes/${a.json.recipe.id}`, { token: bidder.token })).status).toBe(403);
    expect((await ctx.call('DELETE', `/api/recipes/${a.json.recipe.id}`, { token: admin.token })).status).toBe(200);
  });
});

describe('cover letter + application status', () => {
  it('saves / loads the cover letter; application status for the Apply tab', async () => {
    const job = await makeJob(ctx, bidder.token, 40);
    const q = `jobId=${job.id}&profileId=${profile.id}`;
    expect((await ctx.call('GET', `/api/apply/cover-letter?${q}`, { token: bidder.token })).json.coverLetter).toBeNull();
    const text = 'Dear Hiring Manager,\n\nI am excited to apply for this role because it matches my experience.';
    expect((await ctx.call('PUT', '/api/apply/cover-letter', { token: bidder.token, body: { jobId: job.id, profileId: profile.id, text } })).status).toBe(200);
    expect((await ctx.call('GET', `/api/apply/cover-letter?${q}`, { token: bidder.token })).json.coverLetter.text).toBe(text);
    expect((await ctx.call('GET', `/api/apply/cover-letter?${q}`, { token: stranger.token })).status).toBe(403);
    expect((await ctx.call('GET', `/api/apply/application?${q}`, { token: bidder.token })).json.application).toBeNull();
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job.id, profileId: profile.id } });
    expect((await ctx.call('GET', `/api/apply/application?${q}`, { token: bidder.token })).json.application.status).toBe('applied');
  });
});

describe('Todo delete (discard)', () => {
  it("removes this profile's tasks + resume; the job is kept, marked deleted for the profile; refused when applied", async () => {
    const job = await makeJob(ctx, bidder.token, 50);
    const t = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job.id] } });
    const taskId = t.json.created[0].id;
    expect((await ctx.call('POST', `/api/tasks/${taskId}/discard`, { token: stranger.token })).status).toBe(403);
    const r = await ctx.call('POST', `/api/tasks/${taskId}/discard`, { token: bidder.token });
    expect(r.json).toMatchObject({ tasks: 1, jobDeleted: false, marked: true });
    // kept, so fetching it again does not bring it back as a new job
    expect((await ctx.call('GET', `/api/jobs/${job.id}`, { token: bidder.token })).status).toBe(200);

    // another profile still uses the job -> job kept
    const other = await makeProfile(ctx, admin.token, { name: 'Other for discard' });
    const job2 = await makeJob(ctx, admin.token, 51);
    const a = await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: profile.id, jobIds: [job2.id] } });
    await ctx.call('POST', '/api/tasks', { token: admin.token, body: { profileId: other.id, jobIds: [job2.id] } });
    const r2 = await ctx.call('POST', `/api/tasks/${a.json.created[0].id}/discard`, { token: admin.token });
    expect(r2.json).toMatchObject({ tasks: 1, jobDeleted: false });

    // applied -> refused
    const job3 = await makeJob(ctx, bidder.token, 52);
    const t3 = await ctx.call('POST', '/api/tasks', { token: bidder.token, body: { profileId: profile.id, jobIds: [job3.id] } });
    await ctx.call('POST', '/api/applications', { token: bidder.token, body: { jobId: job3.id, profileId: profile.id } });
    expect((await ctx.call('POST', `/api/tasks/${t3.json.created[0].id}/discard`, { token: bidder.token })).status).toBe(409);
  });
});

describe('V4 job-site password + site accounts (Auto bid)', () => {
  it('V4-31 password is stored encrypted, never listed; the assigned bidder gets it for one site; strangers get 403', async () => {
    const bad = await ctx.call('PATCH', `/api/profiles/${profile.id}`, { token: admin.token, body: { sitePassword: 'short' } });
    expect(bad.status).toBe(400);
    const r = await ctx.call('PATCH', `/api/profiles/${profile.id}`, { token: admin.token, body: { sitePassword: 'Str0ng!Pass' } });
    expect(r.status).toBe(200);
    expect(r.json.profile.hasSitePassword).toBe(true);
    expect(JSON.stringify(r.json)).not.toContain('Str0ng!Pass');
    const row = (await ctx.db.select().from(schema.profiles)).find((p) => p.id === profile.id);
    expect(row!.sitePasswordEnc.startsWith('v1:')).toBe(true);
    expect(row!.sitePasswordEnc).not.toContain('Str0ng');
    const list = await ctx.call('GET', '/api/profiles', { token: bidder.token });
    expect(JSON.stringify(list.json)).not.toContain('Str0ng!Pass');

    const host = 'acme.wd5.myworkdayjobs.com';
    const a = await ctx.call('GET', `/api/apply/account?profileId=${profile.id}&host=${host}`, { token: bidder.token });
    expect(a.json).toMatchObject({ password: 'Str0ng!Pass', account: null });
    expect((await ctx.call('GET', `/api/apply/account?profileId=${profile.id}&host=${host}`, { token: stranger.token })).status).toBe(403);
    expect((await ctx.call('GET', `/api/apply/account?profileId=${profile.id}&host=not a host`, { token: bidder.token })).status).toBe(400);
  });

  it('V4-32 account saved per site; "verified" never goes back to "created"; listed and deletable', async () => {
    const host = 'beta.wd1.myworkdayjobs.com';
    const put = (status: string) => ctx.call('PUT', '/api/apply/account', { token: bidder.token, body: { profileId: profile.id, host, status } });
    expect((await put('created')).json.account.status).toBe('created');
    expect((await put('verified')).json.account.status).toBe('verified');
    expect((await put('created')).json.account.status).toBe('verified');
    const got = await ctx.call('GET', `/api/apply/account?profileId=${profile.id}&host=${host}`, { token: bidder.token });
    expect(got.json.account.status).toBe('verified');
    const all = await ctx.call('GET', `/api/apply/accounts?profileId=${profile.id}`, { token: bidder.token });
    expect(all.json.accounts.map((x: { host: string }) => x.host)).toContain(host);
    await ctx.call('DELETE', `/api/apply/account?profileId=${profile.id}&host=${host}`, { token: bidder.token });
    expect((await ctx.call('GET', `/api/apply/account?profileId=${profile.id}&host=${host}`, { token: bidder.token })).json.account).toBeNull();
  });

  it('clearing the password', async () => {
    const r = await ctx.call('PATCH', `/api/profiles/${profile.id}`, { token: admin.token, body: { sitePassword: '' } });
    expect(r.json.profile.hasSitePassword).toBe(false);
  });
});
