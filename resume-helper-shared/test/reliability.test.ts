import { describe, expect, it } from 'vitest';
import { extractCode, mailId, sameValue } from '../src/index';

describe('V5-83 sameValue: the page shows what we put in', () => {
  it('a phone number the site formats is the same number', () => {
    expect(sameValue('(502) 513-4714', '5025134714')).toBe(true);
    expect(sameValue('+1 502 513 4714', '5025134714')).toBe(true);
    expect(sameValue('(502) 513-4715', '5025134714')).toBe(false);
    expect(sameValue('502', '5025134714')).toBe(false);
  });

  it('a value kept as "picked | shown" matches either part (short answers too)', () => {
    expect(sameValue('+1', '+1 | +1')).toBe(true);
    expect(sameValue('No', 'No | No')).toBe(true);
    expect(sameValue('Yes', 'No | No')).toBe(false);
    expect(sameValue('United States +1', 'United States +1 | +1')).toBe(true);
  });

  it('case, spaces and punctuation do not count; "contains" only when loose', () => {
    expect(sameValue('brian.rogers@outlook.com', 'Brian.Rogers@outlook.com')).toBe(true);
    expect(sameValue('Longwood, Florida, United States', 'Longwood, Florida')).toBe(false);
    expect(sameValue('Longwood, Florida, United States', 'Longwood, Florida', true)).toBe(true);
    expect(sameValue('', 'Brian')).toBe(false);
  });
});

describe('V5-84 mailId: one email, not one conversation', () => {
  it('a new email in the same conversation is a new id; without a stamp the conversation id', () => {
    expect(mailId({ key: 'c1', stamp: 'Mon 11/24/2026 12:38 PM#a1' })).toBe('c1|Mon 11/24/2026 12:38 PM#a1');
    expect(mailId({ key: 'c1', stamp: 'Mon 11/24/2026 12:44 PM#b2' })).not.toBe(mailId({ key: 'c1', stamp: 'Mon 11/24/2026 12:38 PM#a1' }));
    expect(mailId({ key: 'c1' })).toBe('c1');
  });
});

describe('V5-85 codes as job sites send them', () => {
  it("Greenhouse's 8-character security code, alone on its line or after the sentence", () => {
    const gh = 'Security code for your application to EarnIn\nHi Brian,\nCopy and paste this code into the security code field on your application:\nx7KpQ2mZ\nAfter you enter the code, resubmit your application.';
    expect(extractCode(gh, 8)).toBe('x7KpQ2mZ');
    expect(extractCode('Your security code is: A1B2C3D4. It expires in 10 minutes.', 8)).toBe('A1B2C3D4');
  });

  it('six digits in the subject line ("123456 is your verification code")', () => {
    expect(extractCode('482913 is your verification code\nUse it to confirm your email.')).toBe('482913');
  });

  it('never a phone number, a year or a zip code', () => {
    expect(extractCode('Call us at 502-513-4714 or visit 1511 Monica Joy Cir, Longwood FL 32750. © 2026 Acme')).toBeNull();
  });
});

describe('V5-92 a letters-only code written inline (no DeepSeek needed)', () => {
  const gh = 'Security code for your application to EarnIn\nCopy and paste this code into the security code field on your application: XkPqRmTz\nAfter you enter the code, resubmit.';
  it('read when it has the length of the code boxes', () => {
    expect(extractCode(gh, 8)).toBe('XkPqRmTz');
  });
  it('not without the length (DeepSeek decides), and never a plain word', () => {
    expect(extractCode(gh)).toBeNull();
    expect(extractCode('Your verification code: password', 8)).toBeNull();
  });
});

describe('V5-99 the site a job applies on (Jobs tab)', () => {
  it('known application sites by name, others by host; a site name searches its addresses', async () => {
    const { siteOf, siteTerms, SITE_NAMES } = await import('../src/index');
    expect(siteOf('https://job-boards.greenhouse.io/embed/job_app?for=earnin&token=1')).toBe('greenhouse');
    expect(siteOf('https://jobs.ashbyhq.com/kit/123/application')).toBe('ashby');
    expect(siteOf('https://acme.wd5.myworkdayjobs.com/careers/job/1')).toBe('workday');
    expect(siteOf('https://ats.rippling.com/x/jobs/1')).toBe('rippling');
    expect(siteOf('https://careers.acme.com/apply/5')).toBe('acme.com');
    expect(siteOf(null)).toBe('');
    expect(siteTerms('UKG')).toEqual(['ultipro', 'ukg']);
    expect(SITE_NAMES).toContain('greenhouse');
  });
});
