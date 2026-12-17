import { describe, expect, it } from 'vitest';
import { baseDomain, extractCode, extractLink, hostWords, maskMail, matchWaiting, readMailReply } from '../src/mail';

describe('V4-41 verification codes', () => {
  it('finds 6-digit and letter+digit codes near "code"; skips years, prices, phone numbers', () => {
    expect(extractCode('Your verification code is 482913. It expires in 10 minutes.')).toBe('482913');
    expect(extractCode('Hello Jane,\nUse this code to verify your email:\n\nA7K29Q\n\nThanks, 2026 Acme Inc.')).toBe('A7K29Q');
    expect(extractCode('Your one-time passcode: 123 456')).toBe('123456');
    expect(extractCode('Thanks for applying in 2026! Salary $120000. Call 5551234 for help.')).toBeNull();
    expect(extractCode('Welcome to Acme careers. Your account is ready.')).toBeNull();
  });
});

describe('V4-42 verification links', () => {
  const host = 'honesthealth.wd503.myworkdayjobs.com';
  it('picks the verify link on the job site / ATS, not unsubscribe or privacy links', () => {
    const link = extractLink(
      {
        text: 'Please verify your account',
        links: [
          { href: 'https://www.workday.com/privacy', text: 'Privacy' },
          { href: 'https://honesthealth.wd503.myworkdayjobs.com/en-US/honesthealth/activate/abc123?token=xyz', text: 'Verify Account' },
          { href: 'https://email.example.com/unsubscribe?u=1', text: 'Unsubscribe' }
        ]
      },
      host
    );
    expect(link).toBe('https://honesthealth.wd503.myworkdayjobs.com/en-US/honesthealth/activate/abc123?token=xyz');
  });
  it('unwraps Outlook safe links', () => {
    const real = 'https://jobs.lever.co/acme/confirm?token=1';
    const link = extractLink({ text: '', links: [{ href: `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(real)}&data=x`, text: 'Confirm email' }] }, 'jobs.lever.co');
    expect(link).toBe(real);
  });
  it('host helpers', () => {
    expect(baseDomain(host)).toBe('myworkdayjobs.com');
    expect(hostWords(host)).toEqual(['honesthealth', 'myworkdayjobs']);
  });
});

describe('V4-43 matching new emails to waiting jobs', () => {
  const a = { host: 'honesthealth.wd503.myworkdayjobs.com', company: 'Honest Health', kind: 'link' as const };
  const b = { host: 'fictiv.wd1.myworkdayjobs.com', company: 'Fictiv', kind: 'code' as const };
  it('by company / site words; newsletters are ignored', () => {
    expect(matchWaiting({ key: '1', from: 'Honest Health Careers', subject: 'Please verify your candidate account', preview: '' }, [a, b])).toBe(a);
    expect(matchWaiting({ key: '2', from: 'fictiv@myworkday.com', subject: 'Your verification code', preview: '' }, [a, b])).toBe(b);
    expect(matchWaiting({ key: '3', from: 'News', subject: '10 tips for your weekend', preview: '' }, [a, b])).toBeNull();
  });
  it('one job waiting: any new verification email fits', () => {
    expect(matchWaiting({ key: '4', from: 'no-reply@ats.example', subject: 'Confirm your email address', preview: '' }, [a])).toBe(a);
  });
});

describe('V5-73 codes asked for after Submit', () => {
  it('Greenhouse 8-letter security code alone on its line after "code"; the site\'s box length wins', () => {
    const mail = 'Hi Jane,\nCopy and paste this code into the security code field on your application:\nXkPqRmTz\nThanks, Acme Recruiting';
    expect(extractCode(mail)).toBe('XkPqRmTz');
    expect(extractCode(mail, 8)).toBe('XkPqRmTz');
    // plain words are never a code
    expect(extractCode('Your security code is below.\nWelcome\nThanks')).toBeNull();
    // two candidates: the one with the length of the code boxes
    expect(extractCode('Your code: 4821\nReference code: A1B2C3D4', 8)).toBe('A1B2C3D4');
  });

  it('DeepSeek\'s letter-only code is taken only when the email shows it', () => {
    const m = maskMail({ from: 'no-reply@greenhouse.io', subject: 'Security code', text: 'Enter this code: XkPqRmTz', links: [] });
    expect(readMailReply({ code: 'XkPqRmTz' }, m)).toEqual({ code: 'XkPqRmTz' });
    expect(readMailReply({ code: 'Abcdefgh' }, m)).toBeNull();
  });
});
