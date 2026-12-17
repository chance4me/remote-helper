/**
 * V5-131: several Greenhouse "Security code for your application to <Company>" emails come from the same sender
 * (Sayari, 2026-12-07): the code of one company must never be typed for another company's job.
 */
import { describe, expect, it } from 'vitest';
import { mailCompany, mailFitsCompany, matchWaiting, type MailSummary } from '../src';

const gh = (company: string, key = company): MailSummary => ({
  key,
  from: 'Greenhouse no-reply@us.greenhouse-mail.io',
  subject: `Security code for your application to ${company}`,
  preview: 'Copy and paste this code into the security code field on your application'
});

describe('V5-131 the company named in a code email', () => {
  it('reads the company from the subject (also with the time / first words behind it)', () => {
    expect(mailCompany(gh('Sayari'))).toBe('Sayari');
    expect(mailCompany({ subject: 'Greenhouse, Security code for your application to Sayari, 8:13 AM, Copy and paste this code' })).toMatch(/^Sayari/);
    expect(mailCompany({ subject: 'Thank you for applying to Acme Corp!' })).toBe('Acme Corp!');
    expect(mailCompany({ subject: 'Your application to the Senior Engineer role at Zippy' })).toBe('Zippy');
    expect(mailCompany({ subject: 'Verify your candidate account' })).toBeNull();
  });

  it('fits this company, another one, or says none', () => {
    expect(mailFitsCompany(gh('Sayari'), 'Sayari')).toBe(true);
    expect(mailFitsCompany(gh('Sayari'), 'Sayari Labs, Inc.')).toBe(true);
    expect(mailFitsCompany(gh('CrowdStrike'), 'Crowd Strike')).toBe(true);
    expect(mailFitsCompany(gh('Open AI'), 'OpenAI')).toBe(true);
    expect(mailFitsCompany(gh('Xero'), 'Sayari')).toBe(false);
    expect(mailFitsCompany({ subject: 'Verify your candidate account' }, 'Sayari')).toBeNull();
  });

  it('an email that names another company never goes to this job, even when it is the only job waiting', () => {
    const sayari = { jobId: 'S', host: 'job-boards.greenhouse.io', company: 'Sayari', kind: 'code' as const };
    const xero = { jobId: 'X', host: 'job-boards.greenhouse.io', company: 'Xero', kind: 'code' as const };
    expect(matchWaiting(gh('Xero'), [sayari])).toBeNull();
    expect(matchWaiting(gh('Sayari'), [sayari])?.jobId).toBe('S');
    expect(matchWaiting(gh('Xero'), [sayari, xero])?.jobId).toBe('X');
    // an email that names no company: as before (the only job waiting)
    expect(matchWaiting({ key: 'w', from: 'noreply@myworkday.com', subject: 'Your verification code', preview: 'Your code is 123456' }, [sayari])?.jobId).toBe('S');
  });
});
