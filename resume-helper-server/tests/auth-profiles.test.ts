import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { passwordKey, passwordRule } from 'resume-helper-shared/password';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { loginBody, makeProfile, makeUser, setupTest, signupBody, testPasswordKey, type TestCtx } from './helpers';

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
    const s = await ctx.call('POST', '/api/auth/signup', { body: signupBody('New.Person@Test.local', 'New', 'long-enough-pass') });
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
    const r = await ctx.call('POST', '/api/auth/signup', { body: signupBody('NEW.person@test.local', 'X', 'long-enough-pass') });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('EMAIL_TAKEN');
  });

  it('T3-11 weak password is rejected (in the browser: the server never sees the password)', async () => {
    const rule = passwordRule.safeParse('short');
    expect(rule.success).toBe(false);
    expect(rule.error!.issues[0]!.message).toContain('10 characters');
    // an old dashboard / extension that still sends the password is refused
    const r = await ctx.call('POST', '/api/auth/signup', { body: { email: 'weak@test.local', name: 'X', password: 'long-enough-pass' } });
    expect(r.status).toBe(400);
    const l = await ctx.call('POST', '/api/auth/login', { body: { email: 'weak@test.local', password: 'long-enough-pass' } });
    expect(l.status).toBe(400);
  });

  it('T5-05 pending user cannot get an extension token', async () => {
    const r = await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, 'new.person@test.local', 'long-enough-pass', { device: true }) });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('ACCOUNT_PENDING');
  });

  it('T3-04 admin approves as bidder -> access works', async () => {
    const list = await ctx.call('GET', '/api/admin/users?status=pending', { token: admin.token });
    const pending = list.json.users.find((u: any) => u.email === 'new.person@test.local');
    const ap = await ctx.call('POST', `/api/admin/users/${pending.id}/approve`, { token: admin.token, body: { role: 'bidder' } });
    expect(ap.status).toBe(200);
    const login = await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, 'new.person@test.local', 'long-enough-pass', { device: true }) });
    expect(login.status).toBe(200);
    const jobs = await ctx.call('GET', '/api/jobs', { token: login.json.token });
    expect(jobs.status).toBe(200);
  });

  it('T3-05 rejected user cannot log in', async () => {
    const u = await makeUser(ctx, { status: 'pending' });
    await ctx.call('POST', `/api/admin/users/${u.id}/reject`, { token: admin.token, body: {} });
    const r = await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, u.email, u.password) });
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
    const a = await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, admin.email, 'wrong-password!') });
    const b = await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, 'nobody@test.local', 'wrong-password!') });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json.error).toEqual(b.json.error);
  });

  it('T3-08 login is rate limited', async () => {
    let last = 0;
    const body = await loginBody(ctx, 'limit@test.local', 'wrong-password!');
    for (let i = 0; i < 10; i += 1) {
      last = (await ctx.call('POST', '/api/auth/login', { body })).status;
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

  it('the audit log is gone: no page, no table', async () => {
    expect((await ctx.call('GET', '/api/admin/audit', { token: admin.token })).status).toBe(404);
    const t = await ctx.client.query<{ n: number }>("select count(*)::int as n from information_schema.tables where table_name = 'audit_log'");
    expect(t.rows[0]!.n).toBe(0);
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

describe('passwords are hashed in the browser (Workers Free: the server does one SHA-256)', () => {
  const sha = (keyB64: string) => createHash('sha256').update(Buffer.from(keyB64, 'base64')).digest('base64');
  const storedOf = async (email: string) => (await ctx.db.select().from(schema.users).where(eq(schema.users.email, email)))[0]!.passwordHash;

  it("the browser's scrypt (@noble/hashes) gives the same key as the server's old one (Node scrypt)", async () => {
    const salt = randomBytes(16).toString('base64');
    expect(await passwordKey('correct-horse-battery', salt)).toBe(testPasswordKey('correct-horse-battery', salt));
  }, 30_000);

  it("the salt: the account's own, and for an unknown email a fake one that never changes", async () => {
    const u = await makeUser(ctx);
    const stored = await storedOf(u.email);
    const mine = await ctx.call('POST', '/api/auth/salt', { body: { email: u.email.toUpperCase() } });
    expect(mine.json.salt).toBe(stored.split('$')[1]);
    const a = await ctx.call('POST', '/api/auth/salt', { body: { email: 'ghost@test.local' } });
    const b = await ctx.call('POST', '/api/auth/salt', { body: { email: 'ghost@test.local' } });
    const c = await ctx.call('POST', '/api/auth/salt', { body: { email: 'ghost2@test.local' } });
    expect(a.json.salt).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(b.json.salt).toBe(a.json.salt);
    expect(c.json.salt).not.toBe(a.json.salt);
    expect((await ctx.call('POST', '/api/auth/salt', { body: { email: 'not-an-email' } })).status).toBe(400);
  });

  it('signup stores sha256 of the key, never the key; the key logs in, the stored value does not', async () => {
    const body = signupBody('kdf@test.local', 'Kdf', 'long-enough-pass');
    expect((await ctx.call('POST', '/api/auth/signup', { body })).status).toBe(201);
    const stored = await storedOf('kdf@test.local');
    expect(stored).toBe(`scrypt2$${body.salt}$${sha(body.key)}`);
    expect(stored).not.toContain(body.key);
    expect((await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, 'kdf@test.local', 'long-enough-pass') })).status).toBe(200);
    // a stolen database value is not a password: sending it fails (padded to the key's length)
    const fake = Buffer.concat([Buffer.from(stored.split('$')[2]!, 'base64'), Buffer.alloc(32)]).toString('base64');
    expect((await ctx.call('POST', '/api/auth/login', { body: { email: 'kdf@test.local', key: fake } })).status).toBe(401);
  });

  it('an old hash ("scrypt$salt$key") still logs in and is converted at that login', async () => {
    const salt = randomBytes(16).toString('base64');
    const key = testPasswordKey('old-password-1', salt);
    const [u] = await ctx.db.insert(schema.users).values({ email: 'legacy@test.local', name: 'Legacy', passwordHash: `scrypt$${salt}$${key}`, status: 'active' }).returning();
    expect((await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, u!.email, 'wrong-password!') })).status).toBe(401);
    expect(await storedOf(u!.email)).toBe(`scrypt$${salt}$${key}`);
    expect((await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, u!.email, 'old-password-1') })).status).toBe(200);
    expect(await storedOf(u!.email)).toBe(`scrypt2$${salt}$${sha(key)}`);
    expect((await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, u!.email, 'old-password-1') })).status).toBe(200);
  });

  it('migration 0013 converts the old hashes in the database (same result as the code)', async () => {
    const salt = randomBytes(16).toString('base64');
    const key = testPasswordKey('migrated-pass', salt);
    await ctx.db.insert(schema.users).values({ email: 'migrate@test.local', name: 'M', passwordHash: `scrypt$${salt}$${key}`, status: 'active' });
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../drizzle');
    const file = readdirSync(dir).find((f) => f.startsWith('0013_'))!;
    await ctx.client.exec(readFileSync(path.join(dir, file), 'utf8'));
    expect(await storedOf('migrate@test.local')).toBe(`scrypt2$${salt}$${sha(key)}`);
    expect((await ctx.call('POST', '/api/auth/login', { body: await loginBody(ctx, 'migrate@test.local', 'migrated-pass') })).status).toBe(200);
  });
});
