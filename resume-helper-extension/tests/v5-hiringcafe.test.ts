// @vitest-environment happy-dom
/**
 * V5-173 Reading HiringCafe inside its own tab: the page's own data (__NEXT_DATA__), Cloudflare's "are you human"
 * page and answers recognized (never clicked), the next search pages through the site's data address (else the
 * page itself), one job's record (its page, else the description answer, else the JobPosting block).
 * V5-174 The HiringCafe fetch: the list page after page (new jobs only), each job page at a person's pace, saved;
 * Cloudflare's box: said in the fetch's line after 8 s (no notification, the window is left where it is) and 1 min
 * is given for the click; both boards
 * ("Fetch now", the timer, the Auto agent) one after the other, a problem only when every board had it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { CapturedJob, HcRecord } from 'resume-helper-shared';
import { BatchImporter, combineFetches, type FetchResult } from '../src/capture/batch';
import { HC, fetchHiringCafe, type HcIo } from '../src/capture/hiringcafe-fetch';
import {
  hcJobRecord,
  hcPageInfo,
  hcSearchPageAt,
  isChallengeAnswer,
  isChallengePage,
  jobLinks,
  readNextData,
  type FetchLike,
  type HcJobAnswer,
  type HcPageInfo,
  type HcSearchAnswer
} from '../src/capture/hiringcafe-page';
import type { BatchProgress } from '../src/common/messages';
import { fetchSources, type Settings } from '../src/common/settings';

const SEARCH = `https://hiringcafe.com/classic?searchState=${encodeURIComponent(JSON.stringify({ workplaceTypes: ['Remote'], dateFetchedPastNDays: 2, minYearFounded: 2000 }))}`;
const DESC =
  '<p>Acme Analytics builds data tools for teams of every size. You will design and run our data platform, its pipelines and its warehouse.</p><ul><li>Build pipelines in Python &amp; SQL</li><li>Run Airflow and Snowflake</li></ul>';
const COMPANY = { name: 'Acme Analytics', year_founded: 2015, num_employees: 180 };

/** A search hit (no description: its job page is read). */
const hit = (n: string, patch: HcRecord = {}): HcRecord => ({
  id: `lever___acme___${n}`,
  requisition_id: n,
  collapse_key: `acme-${n}`,
  apply_url: `https://jobs.lever.co/acme/${n}/apply`,
  is_expired: false,
  job_information: { title: `Data Engineer ${n}` },
  v5_processed_job_data: { workplace_type: 'Remote', formatted_workplace_location: 'United States' },
  enriched_company_data: COMPANY,
  ...patch
});
/** The job page's record (with its description). */
const full = (n: string, patch: HcRecord = {}): HcRecord => hit(n, { job_information: { title: `Data Engineer ${n}`, description: DESC }, ...patch });

const res = (body: string, status = 200, headers: Record<string, string> = {}, url = '') => {
  const r = new Response(body, { status, headers });
  if (url) Object.defineProperty(r, 'url', { value: url });
  return r;
};
const nextScript = (data: unknown) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;

describe('V5-173 reading HiringCafe in its tab', () => {
  it('the page\'s own data, its job links; Cloudflare\'s check page; broken data', () => {
    document.title = 'HiringCafe';
    document.body.innerHTML =
      '<a href="https://hiringcafe.com/job/abc123">A</a><a href="https://hiringcafe.com/job/abc123?ref=list">A again</a><a href="https://hiring.cafe/viewjob/def456">D</a><a href="https://hiringcafe.com/about">no</a>' +
      nextScript({ buildId: 'b9', props: { pageProps: { ssrHits: [hit('a1'), 'junk'], ssrIsLastPage: false, ssrTotalCount: 120 } } });
    const p = hcPageInfo(document);
    expect(p).toMatchObject({ ok: true, challenge: false, buildId: 'b9', search: { isLastPage: false, total: 120, error: null }, job: null });
    expect(p.search!.hits.map((h) => h.id)).toEqual(['lever___acme___a1']);
    expect(jobLinks(document).sort()).toEqual(['abc123', 'def456']);
    // a job page
    document.body.innerHTML = nextScript({ buildId: 'b9', props: { pageProps: { job: full('j1') } } });
    expect(hcPageInfo(document)).toMatchObject({ search: null, job: { id: 'lever___acme___j1' } });
    // Cloudflare's page instead of HiringCafe's
    document.title = 'Just a moment...';
    document.body.innerHTML = '<div id="challenge-stage"></div>';
    expect(isChallengePage(document)).toBe(true);
    expect(hcPageInfo(document)).toMatchObject({ challenge: true, buildId: null, search: null, job: null });
    document.title = 'hiringcafe.com';
    document.body.innerHTML = '<p>Verify you are human by completing the action below.</p>';
    expect(isChallengePage(document)).toBe(true);
    document.body.innerHTML = '<p>Nothing here</p>';
    expect(isChallengePage(document)).toBe(false);
    // HiringCafe's own page (its data) is never taken for the check, whatever its text
    document.body.innerHTML = `<p>Verify you are human</p>${nextScript({ props: { pageProps: { ssrHits: [] } } })}`;
    expect(isChallengePage(document)).toBe(false);
    document.body.innerHTML = '<script id="__NEXT_DATA__" type="application/json">{oops</script>';
    expect(readNextData(document)).toBeNull();
  });

  it('Cloudflare\'s answers: its header, or 403 / 429 / 503 with its page', () => {
    expect(isChallengeAnswer(200, '{}', new Headers({ 'cf-mitigated': 'challenge' }))).toBe(true);
    expect(isChallengeAnswer(403, '<html><head><title>Just a moment...</title>')).toBe(true);
    expect(isChallengeAnswer(503, '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>')).toBe(true);
    expect(isChallengeAnswer(403, 'Forbidden')).toBe(false);
    expect(isChallengeAnswer(404, '<title>Just a moment...</title>')).toBe(false);
  });

  it('the next search pages: the site\'s data address first, the page itself when it is refused; Cloudflare\'s answer', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let f: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return res(JSON.stringify({ pageProps: { ssrHits: [hit('p1')], ssrIsLastPage: true } }));
    };
    expect(await hcSearchPageAt(SEARCH, 'b9', 2, f)).toMatchObject({ ok: true, search: { isLastPage: true, hits: [{ id: 'lever___acme___p1' }] } });
    expect(calls[0]!.url).toMatch(/^https:\/\/hiringcafe\.com\/_next\/data\/b9\/classic\.json\?searchState=.*&page=2$/);
    expect(calls[0]!.init).toMatchObject({ credentials: 'include', headers: { 'x-nextjs-data': '1' } });

    calls.length = 0;
    f = async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/_next/data/')) return res('not found', 404);
      return res(`<html>${nextScript({ props: { pageProps: { ssrHits: [hit('p2')], ssrIsLastPage: false } } })}</html>`);
    };
    const second = await hcSearchPageAt(SEARCH, 'b9', 1, f);
    expect(second).toMatchObject({ ok: true, search: { isLastPage: false, hits: [{ id: 'lever___acme___p2' }] } });
    expect(calls.map((c) => c.url.includes('/_next/data/'))).toEqual([true, false]);
    expect(new URL(calls[1]!.url).searchParams.get('page')).toBe('1');
    expect(new URL(calls[1]!.url).searchParams.get('searchState')).toBe(new URL(SEARCH).searchParams.get('searchState'));

    f = async () => res('<html><head><title>Just a moment...</title></head></html>', 403, { 'cf-mitigated': 'challenge' });
    expect(await hcSearchPageAt(SEARCH, 'b9', 1, f)).toEqual({ ok: false, challenge: true });
    f = async () => res('<html>no data</html>');
    expect(await hcSearchPageAt(SEARCH, null, 1, f)).toEqual({ ok: false, message: "HiringCafe's page 2 of your search has no job list (HTTP 200)." });
    f = async () => {
      throw new Error('ERR_TUNNEL_CONNECTION_FAILED');
    };
    expect(await hcSearchPageAt(SEARCH, 'b9', 1, f)).toEqual({ ok: false, message: "HiringCafe's page 2 of your search did not load (ERR_TUNNEL_CONNECTION_FAILED)." });
  });

  it('one job: its page, else the site\'s description answer, else the page\'s JobPosting block; Cloudflare; nothing', async () => {
    const page = (job: HcRecord) => `<html>${nextScript({ props: { pageProps: { job } } })}</html>`;
    let f: FetchLike = async () => res(page(full('j1')), 200, {}, 'https://hiringcafe.com/job/data-engineer-acme-j1');
    expect(await hcJobRecord('https://hiringcafe.com', 'j1', 'lever___acme___j1', f)).toMatchObject({
      ok: true,
      url: 'https://hiringcafe.com/job/data-engineer-acme-j1',
      job: { id: 'lever___acme___j1', job_information: { description: DESC } }
    });

    const urls: string[] = [];
    f = async (url) => {
      urls.push(url);
      return url.includes('/api/job-description') ? res(JSON.stringify({ job: full('j2') })) : res('<html>drawn later</html>');
    };
    expect(await hcJobRecord('https://hiringcafe.com', 'j2', 'lever___acme___j2', f)).toMatchObject({ ok: true, job: { id: 'lever___acme___j2' } });
    expect(urls).toEqual(['https://hiringcafe.com/job/j2', 'https://hiringcafe.com/api/job-description?id=lever___acme___j2']);

    const ld = `<html><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Analyst', description: '<p>We need an analyst.</p>' })}</script></html>`;
    f = async (url) => (url.includes('/api/') ? res('{}', 500) : res(ld));
    expect(await hcJobRecord('https://hiringcafe.com', 'j3', 'x', f)).toMatchObject({ ok: true, job: { job_information: { title: 'Analyst', description: '<p>We need an analyst.</p>' } } });

    f = async () => res('<title>Just a moment...</title>', 403);
    expect(await hcJobRecord('https://hiringcafe.com', 'j4', 'x', f)).toEqual({ ok: false, challenge: true });
    f = async () => res('gone', 404);
    expect(await hcJobRecord('https://hiringcafe.com', 'j5', 'x', f)).toEqual({ ok: false, message: 'HiringCafe did not give job j5: its page answered HTTP 404.' });
  });
});

// ---------------------------------------------------------------- the fetch, with a pretend Chrome and server

interface Script {
  /** The 'hc-page' answer at time t (ms since the start), on the address the window was sent to (null = the search). */
  page: (t: number, nav: string | null, navAt: number) => HcPageInfo | null;
  searchPage?: (n: number) => HcSearchAnswer;
  job?: (key: string) => HcJobAnswer;
  knownIds?: string[];
  knownApply?: string[];
  /** sourceJobIds the server answers "the same job is saved already (from Jobright)". */
  merged?: string[];
  stopAfterSaves?: number;
  stopAt?: number;
}

function fakeIo(sc: Script) {
  const log = {
    opened: [] as string[],
    closed: [] as number[],
    sent: [] as Array<{ type: string; key?: string; id?: string; page?: number }>,
    navigated: [] as string[],
    said: [] as Array<{ message: string; at: number }>,
    known: [] as Array<[string[], string[]]>,
    saved: [] as CapturedJob[],
    progress: [] as BatchProgress[]
  };
  let t = 0;
  let nav: string | null = null;
  let navAt = 0;
  const answer = (m: { type: string; key?: string; page?: number }): unknown => {
    if (m.type === 'hc-page') return sc.page(t, nav, navAt);
    if (m.type === 'hc-search-page') return sc.searchPage?.(m.page!) ?? { ok: false, message: 'no such page' };
    if (m.type === 'hc-job') return sc.job?.(m.key!) ?? { ok: false, message: 'no such job' };
    throw new Error(`unexpected message ${m.type}`);
  };
  const io: HcIo = {
    openWindow: async (url) => {
      log.opened.push(url);
      return { windowId: 7, tabId: 70 };
    },
    closeWindow: async (id) => {
      log.closed.push(id);
    },
    loaded: async () => undefined,
    navigate: async (_tab, url) => {
      log.navigated.push(url);
      nav = url;
      navAt = t;
    },
    send: async <T>(_tab: number, msg: unknown): Promise<T> => {
      const m = msg as { type: string; key?: string; id?: string; page?: number };
      log.sent.push(m);
      return answer(m) as T;
    },
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    known: async (ids, applies) => {
      log.known.push([ids, applies]);
      return { knownIds: ids.filter((i) => sc.knownIds?.includes(i)), knownApply: applies.filter((a) => sc.knownApply?.includes(a)) };
    },
    save: async (job) => {
      log.saved.push(job);
      return { id: `job-${log.saved.length}`, title: job.title, company: job.company, merged: !!sc.merged?.includes(job.sourceJobId ?? '') };
    },
    progress: async (p) => {
      log.progress.push(structuredClone(p));
      log.said.push({ message: p.message, at: t });
    },
    stopped: () => (sc.stopAfterSaves !== undefined && log.saved.length >= sc.stopAfterSaves) || (sc.stopAt !== undefined && t >= sc.stopAt)
  };
  return { io, log, last: () => log.progress[log.progress.length - 1]! };
}

const info = (patch: Partial<HcPageInfo> = {}): HcPageInfo => ({ ok: true, url: SEARCH, challenge: false, buildId: 'b1', search: null, job: null, links: [], ...patch });
const CF = info({ challenge: true, buildId: null });
const list = (hits: HcRecord[], isLastPage = false) => ({ hits, isLastPage, total: null, error: null });
const jobAnswer = (key: string): HcJobAnswer => ({ ok: true, job: full(key), url: `https://hiringcafe.com/job/data-engineer-${key}` });
const OPTS = { skipUnknownCompany: true };
/** The fetch's line when Cloudflare's box is still there after its few seconds (no notification is sent). */
const CF_SAID = /Cloudflare's box is still there after 8 s/;
/** The fetch's line, without the repeats of the same message (every progress call carries the line as it is). */
const cfSaid = (log: { said: Array<{ message: string; at: number }> }) =>
  log.said.filter((s, i) => CF_SAID.test(s.message) && s.message !== log.said[i - 1]?.message);

describe('V5-174 the HiringCafe fetch', () => {
  it('page after page, new jobs only (expired, reposts, saved ones skipped), each job page read, saved; newest first; the window closes', async () => {
    const page0 = [hit('a1'), hit('b2', { is_expired: true }), hit('c3', { collapse_key: 'acme-a1' }), hit('d4')];
    const page1 = [hit('e5'), hit('f6', { job_information: { title: 'Data Engineer f6', description: DESC + DESC } })];
    const { io, log, last } = fakeIo({
      page: () => info({ search: list(page0) }),
      searchPage: (n) => ({ ok: true, search: n === 1 ? list(page1, true) : list([], true) }),
      job: jobAnswer,
      knownIds: ['lever___acme___d4'],
      knownApply: ['https://jobs.lever.co/acme/e5/apply']
    });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r).toEqual({ message: 'HiringCafe: 2 new job(s) saved, 2 already saved, 1 expired.', saved: 2 });
    expect(JSON.parse(new URL(log.opened[0]!).searchParams.get('searchState')!)).toMatchObject({ workplaceTypes: ['Remote'], sortBy: 'date' });
    expect(log.known).toEqual([
      [['lever___acme___a1', 'lever___acme___d4'], ['https://jobs.lever.co/acme/a1/apply', 'https://jobs.lever.co/acme/d4/apply']],
      [['lever___acme___e5', 'lever___acme___f6'], ['https://jobs.lever.co/acme/e5/apply', 'https://jobs.lever.co/acme/f6/apply']]
    ]);
    // the hit with its whole description needs no job page
    expect(log.sent.filter((m) => m.type === 'hc-job')).toEqual([{ type: 'hc-job', key: 'a1', id: 'lever___acme___a1' }]);
    expect(log.sent.filter((m) => m.type === 'hc-search-page')).toEqual([{ type: 'hc-search-page', searchUrl: log.opened[0], page: 1 }]);
    expect(log.saved.map((j) => [j.source, j.sourceJobId, j.url])).toEqual([
      ['hiringcafe', 'lever___acme___a1', 'https://hiringcafe.com/job/data-engineer-a1'],
      ['hiringcafe', 'lever___acme___f6', 'https://hiringcafe.com/job/f6']
    ]);
    expect(log.saved[0]).toMatchObject({ title: 'Data Engineer a1', company: 'Acme Analytics', applyUrl: expect.stringContaining('jobs.lever.co/acme/a1'), companyInfo: { foundedYear: 2015, employeeMin: 180 } });
    expect(log.saved[0]!.description).toContain('Build pipelines in Python & SQL');
    expect(last()).toMatchObject({ running: false, skippedKnown: 2, items: [{ status: 'captured', jobId: 'job-1' }, { status: 'captured', jobId: 'job-2' }] });
    expect(log.closed).toEqual([7]);
    expect(cfSaid(log)).toEqual([]);
  });

  it('stops at the number asked for (the next page is not read)', async () => {
    const { io, log } = fakeIo({ page: () => info({ search: list([hit('a1'), hit('b2')]) }), searchPage: () => ({ ok: true, search: list([hit('z9')], true) }), job: jobAnswer });
    expect(await fetchHiringCafe(io, SEARCH, 1, OPTS)).toEqual({ message: 'HiringCafe: 1 new job(s) saved.', saved: 1 });
    expect(log.sent.some((m) => m.type === 'hc-search-page')).toBe(false);
  });

  it('Cloudflare\'s box still there after 8 s: the fetch says so once (no notification); your click lets the fetch go on', async () => {
    const passedAt = HC.firstLookMs + 20_000;
    const { io, log } = fakeIo({ page: (t) => (t < passedAt ? CF : info({ search: list([hit('a1')], true) })), job: jobAnswer });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r).toEqual({ message: 'HiringCafe: 1 new job(s) saved.', saved: 1 });
    expect(cfSaid(log)).toHaveLength(1);
    expect(cfSaid(log)[0]!.at - HC.firstLookMs).toBeGreaterThanOrEqual(HC.cfGraceMs);
    expect(cfSaid(log)[0]!.at - HC.firstLookMs).toBeLessThan(HC.cfGraceMs + HC.lookEveryMs);
  });

  it('Cloudflare\'s box passes by itself within 8 s: the fetch says nothing about it', async () => {
    const { io, log } = fakeIo({ page: (t) => (t < HC.firstLookMs + 4000 ? CF : info({ search: list([hit('a1')], true) })), job: jobAnswer });
    expect((await fetchHiringCafe(io, SEARCH, 50, OPTS)).saved).toBe(1);
    expect(cfSaid(log)).toEqual([]);
  });

  it('Cloudflare\'s box not clicked in the minute: the fetch stops ("login": a person is needed), nothing saved, the window closes', async () => {
    const { io, log, last } = fakeIo({ page: () => CF });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r).toEqual({ message: expect.stringMatching(/^HiringCafe: Cloudflare's "are you human" box was not clicked/), saved: 0, problem: 'login' });
    expect(cfSaid(log)).toHaveLength(1);
    expect(log.saved).toEqual([]);
    expect(log.closed).toEqual([7]);
    expect(last()).toMatchObject({ running: false, message: r.message });
  });

  it('Stop while it waits for the click: it ends at once, without "a person is needed"', async () => {
    const { io } = fakeIo({ page: () => CF, stopAt: HC.firstLookMs + 15_000 });
    expect(await fetchHiringCafe(io, SEARCH, 50, OPTS)).toEqual({ message: 'HiringCafe: stopped, 0 new job(s) saved.', saved: 0 });
  });

  it('Cloudflare on a job\'s read: the job page is opened in the window, the fetch says so, the job is read from it', async () => {
    const jobUrl = 'https://hiringcafe.com/job/a1';
    const { io, log } = fakeIo({
      page: (t, nav, navAt) => (nav === jobUrl ? (t < navAt + 15_000 ? CF : info({ url: `${jobUrl}-data-engineer`, job: full('a1') })) : info({ search: list([hit('a1')], true) })),
      job: () => ({ ok: false, challenge: true })
    });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r).toEqual({ message: 'HiringCafe: 1 new job(s) saved.', saved: 1 });
    expect(log.navigated).toEqual([jobUrl]);
    expect(cfSaid(log)).toHaveLength(1);
    expect(log.saved[0]).toMatchObject({ url: `${jobUrl}-data-engineer`, description: expect.stringContaining('Run Airflow and Snowflake') });
  });

  it('Cloudflare on the next search page, not clicked: the jobs of the pages read are still saved, the rest of the list is said', async () => {
    const { io, log } = fakeIo({
      page: (_t, nav) => (nav ? CF : info({ search: list([hit('a1')]) })),
      searchPage: () => ({ ok: false, challenge: true }),
      job: jobAnswer
    });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r.saved).toBe(1);
    expect(r.problem).toBeUndefined();
    expect(r.message).toMatch(/^HiringCafe: 1 new job\(s\) saved\. The rest of the list was not read: HiringCafe: Cloudflare's/);
    expect(new URL(log.navigated[0]!).searchParams.get('page')).toBe('1');
  });

  it('the same job saved from Jobright already: kept once (what it lacked added), not counted as new', async () => {
    const { io, last } = fakeIo({ page: () => info({ search: list([hit('a1')], true) }), job: jobAnswer, merged: ['lever___acme___a1'] });
    expect(await fetchHiringCafe(io, SEARCH, 50, OPTS)).toEqual({ message: 'HiringCafe: 0 new job(s) saved, 1 already saved from Jobright (completed).', saved: 0 });
    expect(last().items[0]).toMatchObject({ status: 'skipped', jobId: 'job-1', note: expect.stringMatching(/saved already \(from Jobright\)/) });
  });

  it('"skip jobs with unknown company data": skipped with HiringCafe\'s company fields named once; every job skipped = advice', async () => {
    const bare = { enriched_company_data: { name: 'Acme Analytics', website: 'acme.io' } };
    const { io, log, last } = fakeIo({ page: () => info({ search: list([hit('a1', bare), hit('b2', bare)], true) }), job: (k) => ({ ok: true, job: full(k, bare) }) });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r.saved).toBe(0);
    expect(r.message).toMatch(/^HiringCafe: 0 new job\(s\) saved, 2 skipped \(unknown company data\)\. Every job lacked the company's founded year or size/);
    expect(log.saved).toEqual([]);
    const [a, b] = last().items;
    expect(a!.note).toBe("unknown company data (founded year or size); HiringCafe's company fields here: enriched_company_data.name, enriched_company_data.website");
    expect(b!.note).toBe('unknown company data (founded year or size)');
    // unticked: saved
    const second = fakeIo({ page: () => info({ search: list([hit('a1', bare)], true) }), job: (k) => ({ ok: true, job: full(k, bare) }) });
    expect((await fetchHiringCafe(second.io, SEARCH, 50, { skipUnknownCompany: false })).saved).toBe(1);
  });

  it('3 jobs in a row not readable: it stops ("error" when nothing was saved)', async () => {
    const { io, log } = fakeIo({ page: () => info({ search: list([hit('a1'), hit('b2'), hit('c3'), hit('d4')], true) }), job: () => ({ ok: false, message: 'HTTP 500' }) });
    const r = await fetchHiringCafe(io, SEARCH, 50, OPTS);
    expect(r).toEqual({ message: expect.stringMatching(/^HiringCafe: stopped after 3 jobs in a row could not be read \(HiringCafe gave no description/), saved: 0, problem: 'error' });
    expect(log.sent.filter((m) => m.type === 'hc-job')).toHaveLength(3);
  });

  it('Stop during the jobs: the jobs saved are said, the rest skipped', async () => {
    const { io, last } = fakeIo({ page: () => info({ search: list([hit('a1'), hit('b2'), hit('c3')], true) }), job: jobAnswer, stopAfterSaves: 1 });
    expect(await fetchHiringCafe(io, SEARCH, 50, OPTS)).toEqual({ message: 'HiringCafe: stopped, 1 new job(s) saved.', saved: 1 });
    expect(last().items.map((i) => i.status)).toEqual(['captured', 'skipped', 'skipped']);
  });

  it('no list on the page: loaded once more, then a clear message', async () => {
    const { io, log } = fakeIo({ page: () => info() });
    expect(await fetchHiringCafe(io, SEARCH, 50, OPTS)).toEqual({ message: expect.stringMatching(/^HiringCafe showed no job list for your search link/), saved: 0, problem: 'error' });
    expect(log.navigated).toEqual([log.opened[0]]);
  });

  it('a list drawn without its data: the job links of the page; a job saved already is found by its id once read', async () => {
    const { io, log } = fakeIo({ page: () => info({ search: list([]), links: ['k1', 'k2'] }), job: jobAnswer, knownIds: ['lever___acme___k2'] });
    expect(await fetchHiringCafe(io, SEARCH, 50, OPTS)).toEqual({ message: 'HiringCafe: 1 new job(s) saved, 1 already saved.', saved: 1 });
    expect(log.saved.map((j) => j.sourceJobId)).toEqual(['lever___acme___k1']);
    expect(log.known[0]).toEqual([['k1', 'k2'], []]);
  });

  it('nothing new: said so', async () => {
    const { io } = fakeIo({ page: () => info({ search: list([hit('a1'), hit('b2', { is_expired: true })], true) }), knownIds: ['lever___acme___a1'] });
    expect(await fetchHiringCafe(io, SEARCH, 50, OPTS)).toEqual({ message: 'HiringCafe: 2 job(s) looked at, no new one (1 already saved), 1 expired.', saved: 0 });
  });
});

describe('V5-174 both boards', () => {
  const AF: Settings['autoFetch'] = { enabled: false, url: 'https://jobright.ai/jobs/recommend', everyMin: 30, max: 100, lastRunAt: null, lastResult: '', jobright: true, hcUrl: '', hcOn: false };

  it('the boards switched on: Jobright (unless unticked), HiringCafe with its link', () => {
    expect(fetchSources({ autoFetch: AF })).toEqual([{ name: 'Jobright', url: AF.url }]);
    expect(fetchSources({ autoFetch: { ...AF, hcOn: true } })).toEqual([{ name: 'Jobright', url: AF.url }]);
    expect(fetchSources({ autoFetch: { ...AF, hcUrl: SEARCH, hcOn: true } })).toEqual([
      { name: 'Jobright', url: AF.url },
      { name: 'HiringCafe', url: SEARCH }
    ]);
    expect(fetchSources({ autoFetch: { ...AF, jobright: false, hcUrl: SEARCH, hcOn: true } })).toEqual([{ name: 'HiringCafe', url: SEARCH }]);
    // settings saved before HiringCafe existed
    const old = { ...AF } as Partial<Settings['autoFetch']>;
    delete old.jobright;
    expect(fetchSources({ autoFetch: old as Settings['autoFetch'] })).toHaveLength(1);
  });

  it('the results as one: jobs added up, each board named, a problem only when every board had it', () => {
    const ok: FetchResult = { message: 'Done: 3 new job(s) saved.', saved: 3 };
    const cf: FetchResult = { message: "HiringCafe: Cloudflare's box was not clicked.", saved: 0, problem: 'login' };
    expect(combineFetches([{ name: 'Jobright', r: ok }])).toBe(ok);
    expect(combineFetches([{ name: 'Jobright', r: ok }, { name: 'HiringCafe', r: { message: 'HiringCafe: 2 new job(s) saved.', saved: 2 } }])).toEqual({
      message: 'Jobright: Done: 3 new job(s) saved. HiringCafe: 2 new job(s) saved.',
      saved: 5
    });
    expect(combineFetches([{ name: 'Jobright', r: ok }, { name: 'HiringCafe', r: cf }])).toEqual({ message: `Jobright: Done: 3 new job(s) saved. ${cf.message}`, saved: 3 });
    expect(combineFetches([{ name: 'Jobright', r: { message: 'Jobright showed no jobs.', saved: 0, problem: 'login' } }, { name: 'HiringCafe', r: cf }])).toEqual({
      message: `Jobright showed no jobs. ${cf.message}`,
      saved: 0,
      problem: 'login'
    });
    expect(combineFetches([{ name: 'Jobright', r: { message: 'x', saved: 0, problem: 'error' } }, { name: 'HiringCafe', r: cf }])).toMatchObject({ saved: 0, problem: 'error' });
    expect(combineFetches([])).toMatchObject({ saved: 0, problem: 'error' });
  });

  const g = globalThis as unknown as { chrome?: unknown };
  const before = g.chrome;
  afterAll(() => {
    g.chrome = before;
  });

  it('"Fetch now" and the timer: every board switched on, one after the other; Stop during the first skips the next', async () => {
    const store: Record<string, unknown> = {};
    g.chrome = {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: store[k] }),
          set: async (o: Record<string, unknown>) => void Object.assign(store, o)
        }
      }
    };
    const b = new BatchImporter(() => undefined);
    const calls: string[] = [];
    let stopInFirst = false;
    Object.assign(b, {
      fetchJobs: async (url: string): Promise<FetchResult> => {
        calls.push(url);
        store.batchProgress = { mode: 'import', running: false, message: 'one board', items: [] };
        if (stopInFirst) Object.assign(b, { stopRequested: true });
        return url.includes('jobright') ? { message: 'Done: 3 new job(s) saved.', saved: 3 } : { message: 'HiringCafe: 2 new job(s) saved.', saved: 2 };
      }
    });
    const s = { autoFetch: { ...AF, hcUrl: SEARCH, hcOn: true } };
    const r = await b.fetchAll(s, 50, { skipUnknownCompany: true, auto: true });
    expect(calls).toEqual([AF.url, SEARCH]);
    expect(r).toEqual({ message: 'Jobright: Done: 3 new job(s) saved. HiringCafe: 2 new job(s) saved.', saved: 5 });
    expect(store.batchProgress).toMatchObject({ running: false, message: r.message }); // the panel shows both
    calls.length = 0;
    stopInFirst = true;
    expect((await b.fetchAll(s, 50, { skipUnknownCompany: true })).saved).toBe(3);
    expect(calls).toEqual([AF.url]);
    expect(await b.fetchAll({ autoFetch: { ...AF, jobright: false } }, 50, { skipUnknownCompany: true })).toMatchObject({ saved: 0, problem: 'error' });
  });
});
