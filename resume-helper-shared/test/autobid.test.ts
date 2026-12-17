/** V6-1, V6-2: the Auto bid site list (docs/PLAN-v6-agent.md). */
import { describe, expect, it } from 'vitest';
import { autobidSiteInput, linkMatches, normPattern, onSite, patternProblem, siteVerdict, uncoveredSites } from '../src';

const site = (pattern: string, kind: 'allow' | 'block' = 'allow', enabled = true) => ({ pattern, kind, enabled });
const LIST = ['greenhouse', 'ashby', 'lever', 'workday', 'gusto'].map((p) => site(p));

describe('V6-1 an apply link is allowed when it CONTAINS an Allow entry, and no Block entry', () => {
  it('the five finished platforms', () => {
    expect(siteVerdict('https://job-boards.greenhouse.io/acme/jobs/123', LIST)).toEqual({ allowed: true, allow: 'greenhouse' });
    expect(siteVerdict('https://jobs.ashbyhq.com/virta/abc', LIST).allowed).toBe(true);
    expect(siteVerdict('https://jobs.lever.co/acme/1', LIST).allowed).toBe(true);
    expect(siteVerdict('https://thomsonreuters.wd5.myworkdayjobs.com/en-US/x/job/1', LIST).allowed).toBe(true);
    expect(siteVerdict('https://jobs.gusto.com/postings/acme-1', LIST).allowed).toBe(true);
  });

  it('a Greenhouse form on the company\'s own page (gh_jid=) counts as greenhouse', () => {
    expect(siteVerdict('https://www.acme.com/careers/open-roles?gh_jid=4567', LIST)).toMatchObject({ allowed: true, allow: 'greenhouse' });
    // the Jobs tab's Site box finds it too
    expect(onSite('https://www.acme.com/careers?gh_jid=4567', 'greenhouse')).toBe(true);
  });

  it('not on the list, no link, switched off', () => {
    expect(siteVerdict('https://app.rippling.com/jobs/acme/1', LIST).allowed).toBe(false);
    expect(siteVerdict(null, LIST).allowed).toBe(false);
    expect(siteVerdict('', LIST).allowed).toBe(false);
    expect(siteVerdict('https://jobs.lever.co/acme/1', [site('lever', 'allow', false)]).allowed).toBe(false);
  });

  it('Block wins over Allow (a company that always fails)', () => {
    const v = siteVerdict('https://acme.wd5.myworkdayjobs.com/x', [...LIST, site('acme.wd5')].map((s) => (s.pattern === 'acme.wd5' ? { ...s, kind: 'block' as const } : s)));
    expect(v).toEqual({ allowed: false, allow: 'workday', block: 'acme.wd5' });
  });

  it('aliases: jazzhr also matches applytojob.com', () => {
    expect(linkMatches('https://opti9technologies.applytojob.com/apply/pdDOF9yKYu/Network-Engineer-III', 'jazzhr')).toBe(true);
    expect(linkMatches('https://jobs.lever.co/x', 'LEVER.CO')).toBe(true);
  });
});

describe('V6-2 what can be put on the list', () => {
  it('too short, too wide, odd characters', () => {
    expect(patternProblem('gh')).toMatch(/at least 3/);
    expect(patternProblem('jobs')).toMatch(/almost every/);
    expect(patternProblem('https://www.careers/')).toMatch(/almost every/);
    expect(patternProblem('lever co')).toMatch(/only letters/i);
    expect(patternProblem('myworkdayjobs.com')).toBeNull();
    expect(patternProblem('gh_jid=')).toBeNull();
  });

  it('normalized: lowercase, no scheme / www / trailing slash', () => {
    expect(normPattern(' https://www.Lever.co/ ')).toBe('lever.co');
    expect(autobidSiteInput.parse({ pattern: 'Ashby' })).toEqual({ pattern: 'ashby', kind: 'allow', enabled: true, note: '' });
    expect(() => autobidSiteInput.parse({ pattern: 'apply' })).toThrow(/almost every/);
  });

  it('the busiest sites no entry covers yet (what to build next)', () => {
    const urls = [
      'https://app.rippling.com/jobs/a/1',
      'https://app.rippling.com/jobs/b/2',
      'https://www1.jobdiva.com/portal/?a=1',
      'https://jobs.lever.co/x/1',
      'https://jobright.ai/jobs/info/1',
      null
    ];
    expect(uncoveredSites(urls, LIST)).toEqual([
      { site: 'rippling', jobs: 2 },
      { site: 'jobdiva', jobs: 1 }
    ]);
  });
});
