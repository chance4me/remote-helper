import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { makeProfile, makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
let admin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  ctx = await setupTest();
  admin = await makeUser(ctx, { role: 'admin' });
});

describe('T2 database', () => {
  it('T2-04 same job source id twice is one row', async () => {
    const body = { source: 'jobright', url: 'https://jobright.ai/jobs/info/dup1', title: 'A', company: 'B', description: 'C' };
    const a = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body });
    const b = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: { ...body, title: 'A2' } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.json.job.id).toBe(a.json.job.id);
    expect(b.json.job.title).toBe('A2');
  });
});

describe('T3 auth and approval', () => {
  it('T3-01/02 signup is pending and blocked from data', async () => {
    const s = await ctx.call('POST', '/api/auth/signup', { body: { email: 'New.Person@Test.local', name: 'New', password: 'long-enough-pass' } });
    expect(s.status).toBe(201);
    expect(s.json.user.status).toBe('pending');
    expect(s.json.user.email).toBe('new.person@test.local');
    const cookie = s.headers.get('set-cookie')!;
    expect(cookie).toContain('rh_session=');
    const token = cookie.split(';')[0]!.split('=')[1]!;
    const me = await ctx.call('GET', '/api/me', { token });
    expect(me.json.user.status).toBe('pending');
    const jobs = await ctx.call('GET', '/api/jobs', { token });
    expect(jobs.status).toBe(403);
    expect(jobs.json.error.code).toBe('ACCOUNT_PENDING');
  });

  it('T3-03 duplicate email (any case) is rejected', async () => {
    const r = await ctx.call('POST', '/api/auth/signup', { body: { email: 'NEW.person@test.local', name: 'X', password: 'long-enough-pass' } });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('EMAIL_TAKEN');
  });

  it('T3-11 weak password is rejected', async () => {
    const r = await ctx.call('POST', '/api/auth/signup', { body: { email: 'weak@test.local', name: 'X', password: 'short' } });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toContain('10 characters');
  });

  it('T5-05 pending user cannot get an extension token', async () => {
    const r = await ctx.call('POST', '/api/auth/login', { body: { email: 'new.person@test.local', password: 'long-enough-pass', device: true } });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('ACCOUNT_PENDING');
  });

  it('T3-04 admin approves as bidder -> access works', async () => {
    const list = await ctx.call('GET', '/api/admin/users?status=pending', { token: admin.token });
    const pending = list.json.users.find((u: any) => u.email === 'new.person@test.local');
    const ap = await ctx.call('POST', `/api/admin/users/${pending.id}/approve`, { token: admin.token, body: { role: 'bidder' } });
    expect(ap.status).toBe(200);
    const login = await ctx.call('POST', '/api/auth/login', { body: { email: 'new.person@test.local', password: 'long-enough-pass', device: true } });
    expect(login.status).toBe(200);
    const jobs = await ctx.call('GET', '/api/jobs', { token: login.json.token });
    expect(jobs.status).toBe(200);
  });

  it('T3-05 rejected user cannot log in', async () => {
    const u = await makeUser(ctx, { status: 'pending' });
    await ctx.call('POST', `/api/admin/users/${u.id}/reject`, { token: admin.token, body: {} });
    const r = await ctx.call('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
    expect(r.json.error.code).toBe('ACCOUNT_REJECTED');
  });

  it('T3-06 suspend kills existing tokens at once', async () => {
    const u = await makeUser(ctx);
    expect((await ctx.call('GET', '/api/jobs', { token: u.token })).status).toBe(200);
    await ctx.call('POST', `/api/admin/users/${u.id}/suspend`, { token: admin.token, body: {} });
    const r = await ctx.call('GET', '/api/jobs', { token: u.token });
    expect(r.status).toBe(401);
  });

  it('T3-07 same error for wrong password and unknown email', async () => {
    const a = await ctx.call('POST', '/api/auth/login', { body: { email: admin.email, password: 'wrong-password!' } });
    const b = await ctx.call('POST', '/api/auth/login', { body: { email: 'nobody@test.local', password: 'wrong-password!' } });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json.error).toEqual(b.json.error);
  });

  it('T3-08 login is rate limited', async () => {
    let last = 0;
    for (let i = 0; i < 10; i += 1) {
      last = (await ctx.call('POST', '/api/auth/login', { body: { email: 'limit@test.local', password: 'wrong-password!' } })).status;
    }
    expect(last).toBe(429);
  });

  it('T3-09 bidder cannot use admin routes', async () => {
    const u = await makeUser(ctx);
    const r = await ctx.call('GET', '/api/admin/users', { token: u.token });
    expect(r.status).toBe(403);
  });

  it('T3-10 deleted device token stops working', async () => {
    const u = await makeUser(ctx);
    const list = await ctx.call('GET', '/api/devices', { token: u.token });
    const del = await ctx.call('DELETE', `/api/devices/${list.json.devices[0].id}`, { token: u.token });
    expect(del.status).toBe(200);
    expect((await ctx.call('GET', '/api/jobs', { token: u.token })).status).toBe(401);
  });

  it('T3-14 approvals are in the audit log', async () => {
    const r = await ctx.call('GET', '/api/admin/audit', { token: admin.token });
    const actions = r.json.entries.map((e: any) => e.action);
    expect(actions).toContain('user.active');
    expect(actions).toContain('user.rejected');
    expect(actions).toContain('user.suspended');
  });

  it('no token -> 401', async () => {
    expect((await ctx.call('GET', '/api/jobs')).status).toBe(401);
  });
});

describe('T4 profiles and prompts', () => {
  it('T4-01/02 slug from name, duplicate name gets -2', async () => {
    const a = await makeProfile(ctx, admin.token, { name: 'Sam Lee' });
    const b = await makeProfile(ctx, admin.token, { name: 'Sam Lee' });
    expect(a.slug).toBe('sam-lee');
    expect(b.slug).toBe('sam-lee-2');
  });

  it('T4-03 invalid email rejected', async () => {
    const r = await ctx.call('POST', '/api/profiles', { token: admin.token, body: { name: 'X', email: 'not-an-email' } });
    expect(r.status).toBe(400);
  });

  it('T4-04 + T2-06 SSN/DOB ignored, fields encrypted in DB', async () => {
    const p = await makeProfile(ctx, admin.token, { name: 'Secret Person', fields: { phone: '+1 222', ssn: '000-11-2222', dob: '1990-01-01' } });
    const full = await ctx.call('GET', `/api/profiles/${p.id}`, { token: admin.token });
    expect(full.json.profile.fields).toEqual({ phone: '+1 222' });
    const [raw] = await ctx.db.select().from(schema.profiles).where(eq(schema.profiles.id, p.id));
    expect(raw!.fieldsEnc.startsWith('v1:')).toBe(true);
    expect(raw!.fieldsEnc).not.toContain('222');
  });

  it('T4-05 prompt versions kept and restorable', async () => {
    const p = await makeProfile(ctx, admin.token, { name: 'Versioned', prompt: 'v1' });
    await ctx.call('PATCH', `/api/profiles/${p.id}`, { token: admin.token, body: { prompt: 'v2' } });
    await ctx.call('PATCH', `/api/profiles/${p.id}`, { token: admin.token, body: { prompt: 'v3' } });
    const v = await ctx.call('GET', `/api/profiles/${p.id}/prompt-versions`, { token: admin.token });
    expect(v.json.versions.map((x: any) => x.body)).toEqual(['v1', 'v2', 'v3']);
    const r = await ctx.call('POST', `/api/profiles/${p.id}/prompt-versions/1/restore`, { token: admin.token, body: {} });
    expect(r.json.profile.prompt).toBe('v1');
    expect(r.json.profile.promptVersion).toBe(4);
  });

  it('T4-06 prompt preview = joinPrompt', async () => {
    const p = await makeProfile(ctx, admin.token, { name: 'Preview', prompt: 'P {{JOB_TITLE}} @ {{COMPANY}}' });
    const r = await ctx.call('POST', `/api/profiles/${p.id}/prompt-preview`, { token: admin.token, body: { title: 'Dev', company: 'Co', description: 'D' } });
    expect(r.json.text).toBe('P Dev @ Co');
    const unsaved = await ctx.call('POST', `/api/profiles/${p.id}/prompt-preview`, { token: admin.token, body: { prompt: 'New prompt', title: 'Dev', description: 'D' } });
    expect(unsaved.json.text).toContain('New prompt\n\n---\nJOB TITLE: Dev');
  });

  it('T4-07/08 bidder sees only assigned profiles', async () => {
    const p1 = await makeProfile(ctx, admin.token, { name: 'Assigned One' });
    const p2 = await makeProfile(ctx, admin.token, { name: 'Not Assigned' });
    const u = await makeUser(ctx);
    await ctx.call('PUT', `/api/admin/users/${u.id}/profiles`, { token: admin.token, body: { profileIds: [p1.id] } });
    const list = await ctx.call('GET', '/api/profiles', { token: u.token });
    expect(list.json.profiles.map((p: any) => p.id)).toEqual([p1.id]);
    expect((await ctx.call('GET', `/api/profiles/${p2.id}`, { token: u.token })).status).toBe(403);
    expect((await ctx.call('POST', '/api/profiles', { token: u.token, body: { name: 'nope' } })).status).toBe(403);
  });

  it('T4-09/10 profile JSON export -> import (create and update by name), with saved answers', async () => {
    const p = await makeProfile(ctx, admin.token, { name: 'Export Me' });
    await ctx.call('PATCH', `/api/profiles/${p.id}`, { token: admin.token, body: { email: 'e@x.com', fields: { city: 'Austin', gender: 'Man' }, prompt: 'P1' } });
    await ctx.call('POST', '/api/apply/memory', { token: admin.token, body: { profileId: p.id, answers: [{ question: 'Need sponsorship?', kind: 'single_choice', answer: 'No' }] } });
    const ex = await ctx.call('GET', `/api/profiles/export?ids=${p.id}`, { token: admin.token });
    expect(ex.status).toBe(200);
    expect(ex.json).toMatchObject({ format: 'resume-helper-profile', version: 1 });
    expect(ex.json.profiles[0]).toMatchObject({ name: 'Export Me', email: 'e@x.com', prompt: 'P1', fields: { city: 'Austin', gender: 'Man' } });
    expect(ex.json.profiles[0].answers).toEqual([{ question: 'Need sponsorship?', kind: 'single_choice', answer: 'No' }]);

    const created = await ctx.call('POST', '/api/profiles/import', { token: admin.token, body: { file: ex.json } });
    expect(created.json.results[0]).toMatchObject({ ok: true, action: 'created', answers: 1 });
    expect(created.json.results[0].id).not.toBe(p.id);

    const changed = { ...ex.json, profiles: [{ ...ex.json.profiles[0], prompt: 'P2' }] };
    const updated = await ctx.call('POST', '/api/profiles/import', { token: admin.token, body: { file: changed, mode: 'update' } });
    expect(updated.json.results[0].action).toBe('updated');

    expect((await ctx.call('POST', '/api/profiles/import', { token: admin.token, body: { file: { items: [] } } })).status).toBe(400);
    const u = await makeUser(ctx);
    expect((await ctx.call('GET', '/api/profiles/export', { token: u.token })).status).toBe(403);
  });

  it('T2-05 deleted profile is hidden but kept', async () => {
    const p = await makeProfile(ctx, admin.token, { name: 'To Delete' });
    await ctx.call('DELETE', `/api/profiles/${p.id}`, { token: admin.token });
    const list = await ctx.call('GET', '/api/profiles', { token: admin.token });
    expect(list.json.profiles.find((x: any) => x.id === p.id)).toBeUndefined();
    const [raw] = await ctx.db.select().from(schema.profiles).where(eq(schema.profiles.id, p.id));
    expect(raw!.deletedAt).not.toBeNull();
  });
});
