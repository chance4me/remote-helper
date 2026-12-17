import { describe, expect, it } from 'vitest';
import {
  isJobrightJobUrl,
  jobFromNextData,
  jobrightJobId,
  mapOldProfile,
  nextDataFromHtml,
  parseCompanySize,
  parseUrlList,
  pickProfileFields
} from '../src';

const nextData = {
  props: {
    pageProps: {
      dataSource: {
        jobResult: {
          jobTitle: 'React Native Developer',
          jobLocation: 'Remote, US',
          employmentType: 'Full-time',
          workModel: 'Remote',
          jobSeniority: 'Mid Level',
          salaryDesc: '$120K/yr - $150K/yr',
          jobSummary: 'Build mobile apps.',
          coreResponsibilities: ['Ship features', 'Fix bugs'],
          qualifications: { mustHave: ['3+ years React Native'], preferredHave: ['Expo'] },
          applyLink: 'https://boards.greenhouse.io/acme/jobs/123',
          publishTime: '2026-11-15T10:00:00Z'
        },
        companyResult: {
          companyName: 'Acme Mobile',
          gptShortDescription: 'Consumer apps.',
          companyFoundYear: '2017',
          companySize: '51-200',
          companyLocation: 'Austin, TX',
          fundraisingCurrentStage: 'Series A',
          companyURL: 'https://acme.example'
        }
      }
    }
  }
};

describe('Jobright helpers (T6-01, T6-04)', () => {
  it('reads job ids and urls', () => {
    expect(jobrightJobId('https://jobright.ai/jobs/info/68ab12?utm_source=x')).toBe('68ab12');
    expect(isJobrightJobUrl('https://jobright.ai/jobs/recommend')).toBe(false);
    expect(isJobrightJobUrl('https://evil.example/jobs/info/1')).toBe(false);
  });

  it('parses company sizes', () => {
    expect(parseCompanySize('51-200')).toEqual({ min: 51, max: 200 });
    expect(parseCompanySize('10,001+')).toEqual({ min: 10001, max: null });
    expect(parseCompanySize('1-10 employees')).toEqual({ min: 1, max: 10 });
    expect(parseCompanySize('')).toEqual({ min: null, max: null });
    expect(parseCompanySize('Unknown')).toEqual({ min: null, max: null });
    expect(parseCompanySize(250)).toEqual({ min: 250, max: 250 });
  });

  it('builds a job from __NEXT_DATA__ with structured company fields', () => {
    const job = jobFromNextData(nextData, 'https://jobright.ai/jobs/info/68ab12?utm_source=x#top');
    expect(job).not.toBeNull();
    expect(job!.title).toBe('React Native Developer');
    expect(job!.company).toBe('Acme Mobile');
    expect(job!.sourceJobId).toBe('68ab12');
    expect(job!.url).toBe('https://jobright.ai/jobs/info/68ab12');
    expect(job!.applyUrl).toBe('https://boards.greenhouse.io/acme/jobs/123');
    expect(job!.companyInfo).toMatchObject({ foundedYear: 2017, employeeMin: 51, employeeMax: 200, fundingStage: 'Series A' });
    expect(job!.description).toContain('Responsibilities\nShip features');
    expect(job!.description).toContain('Required\n3+ years React Native');
    expect(job!.postedAt).toBe('2026-11-15T10:00:00.000Z');
  });

  it('returns null without job data', () => {
    expect(jobFromNextData({ props: {} }, 'https://jobright.ai/jobs/info/1')).toBeNull();
  });

  it('finds __NEXT_DATA__ in HTML', () => {
    const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></html>`;
    expect(jobFromNextData(nextDataFromHtml(html), 'https://jobright.ai/jobs/info/1')?.title).toBe('React Native Developer');
    expect(nextDataFromHtml('<html></html>')).toBeNull();
  });

  it('parses pasted URL lists without duplicates (T12-06)', () => {
    const list = parseUrlList(
      'https://jobright.ai/jobs/info/a\nhttps://jobright.ai/jobs/info/a#x, https://other.com/x https://jobright.ai/jobs/info/b?utm_source=z'
    );
    expect(list).toEqual(['https://jobright.ai/jobs/info/a', 'https://jobright.ai/jobs/info/b']);
  });
});

describe('profiles (T4-04, T4-09)', () => {
  it('drops SSN / DOB and unknown keys', () => {
    expect(pickProfileFields({ phone: ' 123 ', ssn: '000-00-0000', dob: '1990-01-01', random: 'x', city: '' })).toEqual({ phone: '123' });
  });

  it('maps an old extension profile file', () => {
    const m = mapOldProfile({ name: 'Jane', email: 'j@x.com', prompt: 'P', city: 'Austin', slug: 'jane', weird: 1 });
    expect(m).toEqual({ name: 'Jane', email: 'j@x.com', prompt: 'P', fields: { city: 'Austin' }, ignoredKeys: ['weird'] });
  });
});
