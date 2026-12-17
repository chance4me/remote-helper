import { describe, expect, it } from 'vitest';
import { companyAppliedText, latestPerJob, todoOrder } from '../src/panel/TodoTab';

describe('Todo tab: one row per job + profile', () => {
  it('keeps the newest task (first in the list) for each job and profile', () => {
    const rows = [
      { id: 't3', jobId: 'j1', profileId: 'p1' },
      { id: 't2', jobId: 'j1', profileId: 'p1' },
      { id: 't1', jobId: 'j1', profileId: 'p2' },
      { id: 't0', jobId: 'j2', profileId: 'p1' },
    ];
    expect(latestPerJob(rows).map((r) => r.id)).toEqual(['t3', 't1', 't0']);
  });
});

describe('Todo tab order', () => {
  it('puts jobs applied today after the ones still to do, keeping order', () => {
    const rows = [
      { id: 'a', applicationStatus: 'applied' },
      { id: 'b', applicationStatus: null },
      { id: 'c', applicationStatus: null },
      { id: 'd', applicationStatus: 'applied' },
    ];
    expect(todoOrder(rows).map((r) => r.id)).toEqual(['b', 'c', 'a', 'd']);
  });
});

describe('V5-170 Todo: a job whose company this profile already applied to is marked', () => {
  it('names the other job, its status and how many more; nothing when there is none', () => {
    const base = { company: 'Acme Research', profileName: 'Pat Lee' };
    expect(companyAppliedText({ ...base, companyApplied: null })).toBeNull();
    expect(companyAppliedText({ ...base, companyApplied: { jobId: 'j9', title: 'Data Analyst', status: 'applied', appliedAt: null, count: 1 } })).toBe(
      'Pat Lee already applied to Acme Research: "Data Analyst" (applied).'
    );
    expect(companyAppliedText({ ...base, companyApplied: { jobId: 'j9', title: 'Data Analyst', status: 'interview', appliedAt: null, count: 3 } })).toBe(
      'Pat Lee already applied to Acme Research: "Data Analyst" (interview) and 2 more job(s).'
    );
  });
});
