/**
 * V5-172 HiringCafe jobs on the server: saved by HiringCafe's own id; the same job already saved from Jobright (the
 * same apply link, give or take tracking parameters) is kept once, the HiringCafe copy only fills what it lacks;
 * /jobs/known tells which HiringCafe jobs are saved (by id or by apply link) before their pages are read; a board's
 * copy kept as another board's job is remembered (job_aliases), so that board's next fetch does not read it again.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema';
import { makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setupTest();
});

const description = 'We build data tools. '.repeat(30);
const hc = (n: number, patch: Record<string, unknown> = {}) => ({
  source: 'hiringcafe',
  sourceJobId: `lever___acme___hc${n}`,
  url: `https://hiringcafe.com/job/hc${n}`,
  applyUrl: `https://jobs.lever.co/acme/hc-${n}-5f1c2d9a/apply?lever-source=HiringCafe`,
  title: `Data Engineer ${n}`,
  company: 'Acme Analytics',
  description,
  location: 'United States',
  workModel: 'Remote',
  salaryText: '$140K/yr - $180K/yr',
  companyInfo: { name: 'Acme Analytics', foundedYear: 2015, employeeMin: 180, employeeMax: 180, sizeRaw: '180' },
  ...patch
});

describe('V5-172 HiringCafe jobs', () => {
  it('saved by HiringCafe\'s id: the same id again updates the same job; the company facts are kept', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const a = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: hc(1) });
    expect(a.status).toBe(201);
    expect(a.json).toMatchObject({ created: true, merged: false, job: { source: 'hiringcafe', sourceJobId: 'lever___acme___hc1', applyUrl: expect.stringContaining('jobs.lever.co') } });
    const again = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: hc(1, { url: 'https://hiringcafe.com/job/data-engineer-acme-hc1', title: 'Data Engineer 1 (Remote)' }) });
    expect(again.status).toBe(200);
    expect(again.json.job.id).toBe(a.json.job.id);
    expect(again.json.job.title).toBe('Data Engineer 1 (Remote)');
    const [company] = await ctx.db.select().from(schema.companies).where(eq(schema.companies.id, a.json.job.companyId));
    expect(company).toMatchObject({ foundedYear: 2015, employeeMin: 180 });
  });

  it('the same job saved from Jobright first: kept once, HiringCafe only fills what it lacks', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const jr = await ctx.call('POST', '/api/jobs/capture', {
      token: admin.token,
      body: {
        source: 'jobright',
        url: `https://jobright.ai/jobs/info/jr2x${Date.now()}`,
        applyUrl: 'https://jobs.lever.co/acme/hc-2-5f1c2d9a?utm_source=jobright',
        title: 'Data Engineer 2',
        company: 'Acme Analytics',
        description
      }
    });
    expect(jr.json.created).toBe(true);
    const twin = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: hc(2) });
    expect(twin.status).toBe(200);
    expect(twin.json).toMatchObject({ created: false, merged: true, job: { id: jr.json.job.id, source: 'jobright', salaryText: '$140K/yr - $180K/yr', workModel: 'Remote' } });
    const rows = await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.title, 'Data Engineer 2'));
    expect(rows).toHaveLength(1);
    // and the other way round: Jobright after HiringCafe
    const first = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: hc(3) });
    const later = await ctx.call('POST', '/api/jobs/capture', {
      token: admin.token,
      body: { source: 'jobright', url: `https://jobright.ai/jobs/info/jr3x${Date.now()}`, applyUrl: 'https://jobs.lever.co/acme/hc-3-5f1c2d9a', title: 'Data Engineer 3', company: 'Acme Analytics', description }
    });
    expect(later.json).toMatchObject({ merged: true, job: { id: first.json.job.id } });
    // a job pasted by hand is its own
    const manual = await ctx.call('POST', '/api/jobs/capture', {
      token: admin.token,
      body: { source: 'manual', url: '', applyUrl: 'https://jobs.lever.co/acme/hc-3-5f1c2d9a', title: 'Data Engineer 3', company: 'Acme Analytics', description }
    });
    expect(manual.json.created).toBe(true);
  });

  it('/jobs/known: HiringCafe ids saved, and apply links saved from any board', async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: hc(4) });
    await ctx.call('POST', '/api/jobs/capture', {
      token: admin.token,
      body: { source: 'jobright', url: `https://jobright.ai/jobs/info/jr5x${Date.now()}`, applyUrl: 'https://boards.greenhouse.io/acme/jobs/4015555?gh_src=jr', title: 'Analyst 5', company: 'Acme Analytics', description }
    });
    const r = await ctx.call('POST', '/api/jobs/known', {
      token: admin.token,
      body: {
        hiringCafeIds: ['lever___acme___hc4', 'lever___acme___new'],
        applyUrls: ['https://job-boards.greenhouse.io/acme/jobs/4015555', 'https://boards.greenhouse.io/acme/jobs/4019999']
      }
    });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ known: [], knownIds: ['lever___acme___hc4'], knownApply: ['https://job-boards.greenhouse.io/acme/jobs/4015555'] });
    // the Jobright form of the call still works
    expect((await ctx.call('POST', '/api/jobs/known', { token: admin.token, body: { urls: ['https://jobright.ai/jobs/info/nothing'] } })).json).toMatchObject({ known: [] });
  });

  it("a Jobright copy kept as the HiringCafe job is remembered: Jobright's next fetch knows it unread; forgotten with the job", async () => {
    const admin = await makeUser(ctx, { role: 'admin' });
    const first = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: hc(6) });
    const jrUrl = `https://jobright.ai/jobs/info/jr6x${Date.now()}`;
    const jr = { source: 'jobright', url: jrUrl, applyUrl: 'https://jobs.lever.co/acme/hc-6-5f1c2d9a', title: 'Data Engineer 6', company: 'Acme Analytics', description };
    expect((await ctx.call('POST', '/api/jobs/known', { token: admin.token, body: { urls: [jrUrl] } })).json.known).toEqual([]);
    expect((await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: jr })).json).toMatchObject({ merged: true, job: { id: first.json.job.id } });
    expect((await ctx.call('POST', '/api/jobs/known', { token: admin.token, body: { urls: [jrUrl] } })).json.known).toEqual([jrUrl]);
    // read again with another apply link: still that job (by the remembered id), no second row
    const again = await ctx.call('POST', '/api/jobs/capture', { token: admin.token, body: { ...jr, applyUrl: 'https://acme.example/careers/6' } });
    expect(again.json).toMatchObject({ merged: true, job: { id: first.json.job.id } });
    expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.title, 'Data Engineer 6'))).toHaveLength(1);
    expect(await ctx.db.select().from(schema.jobAliases).where(eq(schema.jobAliases.jobId, first.json.job.id))).toHaveLength(1);
    // the job deleted: its Jobright id is forgotten too
    expect((await ctx.call('POST', '/api/jobs/bulk-delete', { token: admin.token, body: { ids: [first.json.job.id] } })).json).toMatchObject({ deleted: 1 });
    expect((await ctx.call('POST', '/api/jobs/known', { token: admin.token, body: { urls: [jrUrl] } })).json.known).toEqual([]);
  });
});
