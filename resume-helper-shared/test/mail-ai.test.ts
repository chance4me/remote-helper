import { describe, expect, it } from 'vitest';
import { allLinks, extractLink, mailQuestion, maskMail, readMailReply, textLinks } from '../src/mail';

const TOKEN = 'https://acme.wd5.myworkdayjobs.com/en-US/careers/activate/9f8e7d6c5b4a?token=SECRET123';

describe('V5-43 verification links written as plain text', () => {
  it('a plain-text address is found (and the words before it count)', () => {
    const mail = { text: `Welcome!\nTo verify your email, copy this link into your browser: ${TOKEN}.\nThanks`, links: [] };
    expect(textLinks(mail.text)[0]).toMatchObject({ href: TOKEN });
    expect(extractLink(mail, 'acme.wd5.myworkdayjobs.com')).toBe(TOKEN);
  });
  it('hyperlinks first, each address once', () => {
    const mail = { text: `Click ${TOKEN}`, links: [{ href: TOKEN, text: 'Verify email' }] };
    expect(allLinks(mail)).toEqual([{ href: TOKEN, text: 'Verify email' }]);
  });
});

describe('V5-115 Workday "Verify your candidate account" (Greystar, 2026-12-07)', () => {
  const URL_ =
    'https://greystar.wd1.myworkdayjobs.com/external/activate/35yb1i2y1qqrt7qqbkpjqy9w65s3a7vmff2vfdpbmvm16udk4l8r7uabua3e6q0q8x319jqkdt5exnlc4s0s663jh0bdklqhzaj/?redirect=%2Fen-US%2Fexternal%2Fjob%2FRemote%252C-United-States%2FCloud-Platform-Engineer_R0191955%2Fapply%2FautofillWithResume';
  const host = 'greystar.wd1.myworkdayjobs.com';
  const text = (u: string) => `GREYSTAR\n\nClick this link to confirm your email address and complete setup for your candidate account:\n${u}\nThe link will expire after hours.\n\nThis email was intended for jane@example.com`;

  it('the address written in the email is the link (hyperlink or plain text)', () => {
    expect(extractLink({ text: text(URL_), links: [] }, host)).toBe(URL_);
    expect(extractLink({ text: text(URL_), links: [{ href: URL_, text: URL_ }] }, host)).toBe(URL_);
  });

  it('an address the email broke over several lines is joined again (never the first line only)', () => {
    const wrapped = URL_.match(/.{1,76}/g)!.join('\n');
    expect(textLinks(text(wrapped))[0]!.href).toBe(URL_);
    const firstLine = wrapped.split('\n')[0]!;
    expect(extractLink({ text: text(wrapped), links: [{ href: firstLine, text: firstLine }] }, host)).toBe(URL_);
  });

  it('the line after the address that is a sentence is not glued to it', () => {
    expect(textLinks(`Open https://x.myworkdayjobs.com/activate/abc\nThanks.\n`)[0]!.href).toBe('https://x.myworkdayjobs.com/activate/abc');
  });
});

describe('V5-44 DeepSeek help for verification emails (the address stays in the browser)', () => {
  const mail = {
    subject: 'Action needed for your Acme account',
    from: 'Acme Careers <noreply@myworkday.com>',
    text: `Hi Jane,\nPlease finish setting up your account: ${TOKEN}\nIf you did not ask for this, ignore it. Privacy: https://acme.com/privacy`,
    links: [
      { href: 'https://acme.com/privacy', text: 'Privacy policy' },
      { href: TOKEN, text: 'Finish setting up' }
    ]
  };
  it('the question shows [LINK n] with link texts and domains only, never the address or token', () => {
    const m = maskMail(mail);
    const q = mailQuestion(m, 'link');
    expect(q).not.toContain('SECRET123');
    expect(q).not.toContain('/activate/');
    expect(q).toContain('[LINK 2] "Finish setting up" on acme.wd5.myworkdayjobs.com');
    expect(q).toContain('Please finish setting up your account: [LINK 2]');
    expect(q).toMatch(/Reply ONLY with JSON/);
  });
  it('the reply (a link number, or a code) maps back to the real link / code', () => {
    const m = maskMail(mail);
    expect(readMailReply({ link: 2, code: null }, m)).toEqual({ link: TOKEN });
    expect(readMailReply({ link: '[LINK 2]' }, m)).toEqual({ link: TOKEN });
    expect(readMailReply({ link: null, code: '48-21-93' }, m)).toEqual({ code: '482193' });
    expect(readMailReply({ link: 9, code: 'none' }, m)).toBeNull();
    expect(readMailReply(null, m)).toBeNull();
  });
});
