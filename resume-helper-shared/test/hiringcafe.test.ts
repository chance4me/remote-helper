/**
 * V5-171 HiringCafe as a job source: its pages' data (Next.js __NEXT_DATA__: ssrHits on a search page, the job record
 * on a job page) read into our jobs, with the company's founded year and size, the listed salary, the apply link.
 * V5-172 The same job from Jobright and HiringCafe has the same apply link key (saved once).
 */
import { describe, expect, it } from 'vitest';
import {
  applyUrlKey,
  applyUrlNeedle,
  hiringCafeCard,
  hiringCafeCompanyKeys,
  hiringCafeDataUrl,
  hiringCafeDescriptionLength,
  hiringCafeFetchUrl,
  hiringCafeJobKey,
  hiringCafeJobRecord,
  hiringCafeMerge,
  hiringCafePageUrl,
  hiringCafeSalaryText,
  hiringCafeSearchPage,
  hiringCafeSearchState,
  htmlToText,
  isHiringCafeHost,
  isHiringCafeSearchUrl,
  jobFromHiringCafe,
  parsePayRange,
  type HcRecord
} from '../src';

/** The user's kind of search link (Remote, Full / Part Time / Contract, the last 2 days, founded 2000 or later). */
const SEARCH =
  'https://hiringcafe.com/classic?searchState=%7B%22workplaceTypes%22%3A%5B%22Remote%22%5D%2C%22commitmentTypes%22%3A%5B%22Full+Time%22%2C%22Part+Time%22%2C%22Contract%22%5D%2C%22dateFetchedPastNDays%22%3A2%2C%22minYearFounded%22%3A2000%7D';

const hit = (patch: HcRecord = {}): HcRecord => ({
  id: 'lever___acme___5f1c2d9a',
  requisition_id: '5f1c2d9a',
  collapse_key: 'acme-senior-data-engineer',
  apply_url: 'https://jobs.lever.co/acme/5f1c2d9a/apply?lever-source=HiringCafe',
  is_expired: false,
  source: 'lever',
  board_token: 'acme',
  job_information: { title: 'Senior Data Engineer' },
  v5_processed_job_data: {
    formatted_workplace_location: 'United States',
    workplace_type: 'Remote',
    commitment: ['Full Time'],
    seniority_level: 'Mid Level',
    estimated_publish_date: '2026-12-07T15:00:00.000Z',
    is_compensation_transparent: true,
    listed_compensation_currency: 'USD',
    listed_compensation_frequency: 'Yearly',
    yearly_min_compensation: 140000,
    yearly_max_compensation: 180000,
    requirements_summary: '5+ years of Python and SQL',
    technical_tools: ['Python', 'Airflow', 'Snowflake']
  },
  enriched_company_data: { name: 'Acme Analytics', year_founded: 2015, num_employees: 180, website: 'acme.io', industries: ['Software'], hq_country: 'US', tagline: 'Data tools for teams' },
  ...patch
});

const DESCRIPTION_HTML =
  '<p><strong>About the role</strong></p><p>Acme Analytics builds data tools for teams of every size. You will design and run our data platform.</p><ul><li>Build pipelines in Python &amp; SQL</li><li>Run Airflow and Snowflake</li></ul><p>Remote in the US.&nbsp;Benefits: health, 401k.</p>';
const full = (patch: HcRecord = {}): HcRecord => hit({ job_information: { title: 'Senior Data Engineer', description: DESCRIPTION_HTML }, ...patch });

describe('V5-171 HiringCafe links', () => {
  it('hosts, job pages and search pages', () => {
    expect(isHiringCafeHost('https://hiringcafe.com/classic')).toBe(true);
    expect(isHiringCafeHost('https://hiring.cafe/viewjob/abc')).toBe(true);
    expect(isHiringCafeHost('https://jobright.ai/jobs/info/1')).toBe(false);
    expect(hiringCafeJobKey('https://hiringcafe.com/job/5f1c2d9a')).toBe('5f1c2d9a');
    expect(hiringCafeJobKey('https://hiring.cafe/viewjob/9jcz3ypmrv5v1y2e')).toBe('9jcz3ypmrv5v1y2e');
    expect(hiringCafeJobKey(SEARCH)).toBeNull();
    expect(isHiringCafeSearchUrl(SEARCH)).toBe(true);
    expect(isHiringCafeSearchUrl('https://hiringcafe.com/job/5f1c2d9a')).toBe(false);
    expect(isHiringCafeSearchUrl('https://hiringcafe.com/')).toBe(false);
  });

  it('a fetch opens the same filters, newest first, from the first page; a sort of its own stays', () => {
    const u = hiringCafeFetchUrl(`${SEARCH}&page=3`);
    expect(hiringCafeSearchState(u)).toEqual({ workplaceTypes: ['Remote'], commitmentTypes: ['Full Time', 'Part Time', 'Contract'], dateFetchedPastNDays: 2, minYearFounded: 2000, sortBy: 'date' });
    expect(new URL(u).searchParams.has('page')).toBe(false);
    expect(new URL(u).pathname).toBe('/classic');
    const own = SEARCH.replace('%7D', '%2C%22sortBy%22%3A%22compensation%22%7D');
    expect(hiringCafeSearchState(hiringCafeFetchUrl(own))?.sortBy).toBe('compensation');
  });

  it('the next pages: the site\'s own data address, else the page with ?page=N', () => {
    const d = new URL(hiringCafeDataUrl(SEARCH, 'abc123', 2));
    expect(d.pathname).toBe('/_next/data/abc123/classic.json');
    expect(d.searchParams.get('page')).toBe('2');
    expect(JSON.parse(d.searchParams.get('searchState')!).minYearFounded).toBe(2000);
    expect(new URL(hiringCafeDataUrl('https://hiringcafe.com/?searchState=%7B%7D', 'b1', 1)).pathname).toBe('/_next/data/b1/index.json');
    expect(new URL(hiringCafePageUrl(SEARCH, 4)).searchParams.get('page')).toBe('4');
  });
});

describe('V5-171 HiringCafe page data', () => {
  it('a search page: its hits, the last page, the total; a data address JSON the same; other pages: none', () => {
    const next = { buildId: 'abc123', props: { pageProps: { ssrHits: [hit(), hit({ id: 'x2', is_expired: true })], ssrIsLastPage: false, ssrTotalCount: 312, ssrError: null } } };
    expect(hiringCafeSearchPage(next)).toMatchObject({ isLastPage: false, total: 312, error: null });
    expect(hiringCafeSearchPage(next)!.hits).toHaveLength(2);
    expect(hiringCafeSearchPage({ pageProps: { ssrHits: [], ssrIsLastPage: true } })).toMatchObject({ hits: [], isLastPage: true });
    expect(hiringCafeSearchPage({ props: { pageProps: { job: full() } } })).toBeNull();
    expect(hiringCafeSearchPage(null)).toBeNull();
  });

  it('a job page: its record; the description answer ({job: …}) too', () => {
    expect(hiringCafeJobRecord({ props: { pageProps: { job: full() } } })).toMatchObject({ id: 'lever___acme___5f1c2d9a' });
    expect(hiringCafeJobRecord({ job: { job_information: { description: '<p>x</p>' } } })).toMatchObject({ job_information: { description: '<p>x</p>' } });
    expect(hiringCafeJobRecord({ props: { pageProps: { ssrHits: [] } } })).toBeNull();
  });

  it('a hit in short: ids, its job page, the apply link, reposts, expired, whether it carries the description', () => {
    expect(hiringCafeCard(hit())).toEqual({
      id: 'lever___acme___5f1c2d9a',
      key: '5f1c2d9a',
      url: 'https://hiringcafe.com/job/5f1c2d9a',
      applyUrl: 'https://jobs.lever.co/acme/5f1c2d9a/apply?lever-source=HiringCafe',
      title: 'Senior Data Engineer',
      company: 'Acme Analytics',
      collapseKey: 'acme-senior-data-engineer',
      expired: false,
      hasDescription: false
    });
    expect(hiringCafeCard(full())!.hasDescription).toBe(true);
    expect(hiringCafeCard(hit({ is_expired: true }))!.expired).toBe(true);
    expect(hiringCafeCard(hit({ job_information: {} }))).toBeNull();
    // only an attributed company
    expect(hiringCafeCard(hit({ enriched_company_data: undefined, attributed_org: { name: 'Beta Labs', method: 'llm_pick' } }))!.company).toBe('Beta Labs');
  });
});

describe('V5-171 a HiringCafe job read like a Jobright one', () => {
  it('title, company, apply link, place, work model, type, seniority, date, salary, the company facts, the description', () => {
    const job = jobFromHiringCafe(full())!;
    expect(job).toMatchObject({
      source: 'hiringcafe',
      sourceJobId: 'lever___acme___5f1c2d9a',
      url: 'https://hiringcafe.com/job/5f1c2d9a',
      applyUrl: 'https://jobs.lever.co/acme/5f1c2d9a/apply?lever-source=HiringCafe',
      title: 'Senior Data Engineer',
      company: 'Acme Analytics',
      location: 'United States',
      workModel: 'Remote',
      employmentType: 'Full Time',
      seniority: 'Mid Level',
      salaryText: '$140K/yr - $180K/yr',
      postedAt: '2026-12-07T15:00:00.000Z',
      companyInfo: { name: 'Acme Analytics', foundedYear: 2015, employeeMin: 180, employeeMax: 180, sizeRaw: '180', industry: 'Software', hqLocation: 'US', website: 'https://acme.io', description: 'Data tools for teams' }
    });
    expect(job.description).toContain('United States\nFull Time\nRemote\nMid Level\n$140K/yr - $180K/yr');
    expect(job.description).toContain('About the role\nAcme Analytics builds data tools');
    expect(job.description).toContain('• Build pipelines in Python & SQL\n• Run Airflow and Snowflake');
    expect(job.description).toContain('Requirements summary\n5+ years of Python and SQL');
    expect(job.description).toContain('Tools\nPython, Airflow, Snowflake');
    expect(job.description).toContain('Company\nAcme Analytics\nData tools for teams\nFounded in 2015\nUS\n180 employees\nIndustry: Software');
    expect(job.description).not.toMatch(/<|&amp;|&nbsp;/);
    // the page's own address is kept when given
    expect(jobFromHiringCafe(full(), 'https://hiringcafe.com/job/senior-data-engineer-acme-5f1c2d9a?utm_source=x')!.url).toBe('https://hiringcafe.com/job/senior-data-engineer-acme-5f1c2d9a');
    expect(hiringCafeDescriptionLength(full())).toBeGreaterThan(200);
    expect(hiringCafeDescriptionLength(hit())).toBe(0);
  });

  it('the company facts where other data versions keep them; none = unknown (never made up)', () => {
    const a = jobFromHiringCafe(full({ enriched_company_data: { name: 'Acme' }, v5_processed_company_data: { year_founded: '2008', employee_count: '51-200', sector: 'Fintech' } }))!;
    expect(a.companyInfo).toMatchObject({ foundedYear: 2008, employeeMin: 51, employeeMax: 200, sizeRaw: '51-200', industry: 'Fintech' });
    const b = jobFromHiringCafe(full({ enriched_company_data: { name: 'Acme', linkedin: { employees: { min: 11, max: 50 }, founded: 2019 } } }))!;
    expect(b.companyInfo).toMatchObject({ foundedYear: 2019, employeeMin: 11, employeeMax: 50 });
    const c = jobFromHiringCafe(full({ enriched_company_data: { name: 'Acme' }, v5_processed_job_data: { company_year_founded: 2011, company_num_employees: '10,001+' } }))!;
    expect(c.companyInfo).toMatchObject({ foundedYear: 2011, employeeMin: 10001, employeeMax: null });
    const none = jobFromHiringCafe(full({ enriched_company_data: { name: 'Acme', website: 'https://www.linkedin.com/company/acme' } }))!;
    expect(none.companyInfo).toMatchObject({ name: 'Acme', foundedYear: null, employeeMin: null, employeeMax: null, website: null });
    expect(hiringCafeCompanyKeys(full())).toContain('enriched_company_data.year_founded');
    // no company at all
    expect(jobFromHiringCafe(full({ enriched_company_data: undefined }))).toMatchObject({ company: 'Unknown company', companyInfo: null });
  });

  it("HiringCafe's own company data (v5_processed_company_data, as its pages carry it): founded year, employees, HQ, industry, funding", () => {
    // the shape third-party readers of HiringCafe show (no enriched_company_data), e.g. a "Founded 2010 · 8000 employees" company
    const company = {
      name: 'ThirdEye Data',
      image_url: null,
      subsidiaries: [],
      parent_company: null,
      website: 'https://thirdeyedata.ai',
      linkedin_url: 'https://www.linkedin.com/company/thirdeye-data',
      industries: ['Information Technology', 'Artificial Intelligence'],
      activities: ['Data Engineering'],
      tagline: 'Data and AI services',
      is_non_profit: false,
      is_public_company: false,
      num_employees: 8000,
      year_founded: 2010,
      headquarters_country: 'United States',
      total_funding_amount: null,
      latest_investment_series: 'Series B',
      investors: [],
      stock_symbol: null
    };
    const rec = full({ enriched_company_data: undefined, v5_processed_company_data: company });
    const job = jobFromHiringCafe(rec)!;
    expect(job.company).toBe('ThirdEye Data');
    expect(job.companyInfo).toEqual({
      name: 'ThirdEye Data',
      foundedYear: 2010,
      employeeMin: 8000,
      employeeMax: 8000,
      sizeRaw: '8000',
      fundingStage: 'Series B',
      industry: 'Information Technology',
      hqLocation: 'United States',
      website: 'https://thirdeyedata.ai',
      description: 'Data and AI services'
    });
    expect(job.description).toContain('Founded in 2010');
    expect(job.description).toContain('8000 employees');
    // a company without its own facts never gets its parent company's
    const child = jobFromHiringCafe(
      full({ enriched_company_data: undefined, v5_processed_company_data: { ...company, num_employees: null, year_founded: null, parent_company: { name: 'Big Parent', year_founded: 1950, num_employees: 50000 } } })
    )!;
    expect(child.companyInfo).toMatchObject({ name: 'ThirdEye Data', foundedYear: null, employeeMin: null, employeeMax: null });
  });

  it('a hit and its job page together: the page wins, the hit fills the gaps', () => {
    const merged = hiringCafeMerge(hit(), { job_information: { description: DESCRIPTION_HTML }, v5_processed_job_data: { seniority_level: 'Senior Level', yearly_min_compensation: null } })!;
    const job = jobFromHiringCafe(merged)!;
    expect(job.title).toBe('Senior Data Engineer');
    expect(job.seniority).toBe('Senior Level');
    expect(job.salaryText).toBe('$140K/yr - $180K/yr');
    expect(job.description).toContain('Build pipelines in Python & SQL');
    expect(hiringCafeMerge(null, full())).toEqual(full());
    expect(hiringCafeMerge(hit(), null)).toEqual(hit());
  });
});

describe('V5-171 the listed salary, written like Jobright\'s (the salary rule reads it)', () => {
  const v5 = (patch: HcRecord): HcRecord => ({ is_compensation_transparent: true, listed_compensation_currency: 'USD', ...patch });
  it('yearly, hourly, monthly, one amount, other currencies; none when not stated', () => {
    expect(hiringCafeSalaryText(v5({ yearly_min_compensation: 102500, yearly_max_compensation: 204000 }))).toBe('$102.5K/yr - $204K/yr');
    expect(hiringCafeSalaryText(v5({ listed_compensation_frequency: 'Hourly', hourly_min_compensation: 50, hourly_max_compensation: 60, yearly_min_compensation: 104000, yearly_max_compensation: 124800 }))).toBe('$50/hr - $60/hr');
    expect(hiringCafeSalaryText(v5({ listed_compensation_frequency: 'Monthly', monthly_min_compensation: 8000, monthly_max_compensation: 10000 }))).toBe('$8,000/mo - $10,000/mo');
    expect(hiringCafeSalaryText(v5({ yearly_min_compensation: 150000, yearly_max_compensation: 150000 }))).toBe('$150K/yr');
    expect(hiringCafeSalaryText(v5({ yearly_max_compensation: 150000 }))).toBe('$150K/yr');
    expect(hiringCafeSalaryText(v5({ listed_compensation_currency: 'CAD', yearly_min_compensation: 120000, yearly_max_compensation: 150000 }))).toBe('CA$120K/yr - CA$150K/yr');
    expect(hiringCafeSalaryText(v5({ listed_compensation_frequency: 'Weekly', yearly_min_compensation: 104000, yearly_max_compensation: 130000 }))).toBe('$104K/yr - $130K/yr');
    expect(hiringCafeSalaryText(v5({ is_compensation_transparent: false, yearly_min_compensation: 1, yearly_max_compensation: 2 }))).toBeNull();
    expect(hiringCafeSalaryText(v5({}))).toBeNull();
  });
  it('the salary rule reads them', () => {
    expect(parsePayRange(hiringCafeSalaryText(v5({ yearly_min_compensation: 102500, yearly_max_compensation: 204000 })))).toMatchObject({ min: 102500, max: 204000, unit: 'year' });
    expect(parsePayRange(hiringCafeSalaryText(v5({ listed_compensation_frequency: 'Hourly', hourly_min_compensation: 50, hourly_max_compensation: 60 })))).toMatchObject({ min: 50, max: 60, unit: 'hour' });
  });
});

describe('V5-171 descriptions in HTML as text', () => {
  it('paragraphs, items, entities; plain text stays', () => {
    expect(htmlToText('<h2>Role</h2><p>One&nbsp;two &amp; three</p><ul><li>A</li><li>B</li></ul>')).toBe('Role\nOne two & three\n• A\n• B');
    expect(htmlToText('Plain text\r\n\r\n\r\nwith <5 years>')).toBe('Plain text\n\nwith <5 years>');
  });
});

describe('V5-172 the same job from two boards: one apply link key', () => {
  it('tracking parameters, board hosts and form tails do not count', () => {
    expect(applyUrlKey('https://jobs.lever.co/acme/5f1c2d9a/apply?lever-source=HiringCafe')).toBe('jobs.lever.co/acme/5f1c2d9a');
    expect(applyUrlKey('https://jobs.lever.co/acme/5f1c2d9a?utm_source=jobright')).toBe('jobs.lever.co/acme/5f1c2d9a');
    expect(applyUrlKey('https://job-boards.greenhouse.io/acme/jobs/4012345?gh_src=abc')).toBe(applyUrlKey('https://boards.greenhouse.io/acme/jobs/4012345'));
    expect(applyUrlKey('https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Data-Engineer_R123/apply/autofillWithResume')).toBe('acme.wd5.myworkdayjobs.com/en-us/careers/job/remote/data-engineer_r123');
    // the job's own parameters stay: two jobs stay two
    expect(applyUrlKey('https://boards.greenhouse.io/embed/job_app?for=acme&token=111')).not.toBe(applyUrlKey('https://boards.greenhouse.io/embed/job_app?for=acme&token=222'));
    expect(applyUrlKey('mailto:jobs@acme.io')).toBeNull();
    expect(applyUrlKey('not a link')).toBeNull();
  });
  it('the piece looked up in the database', () => {
    expect(applyUrlNeedle('https://jobs.lever.co/acme/5f1c2d9a/apply')).toBe('5f1c2d9a');
    expect(applyUrlNeedle('https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345')).toBe('4012345');
    expect(applyUrlNeedle('https://acme.io/')).toBeNull();
  });
});
