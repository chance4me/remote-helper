// @vitest-environment happy-dom
/**
 * V8-12 ADP (myjobs.adp.com / workforcenow.adp.com) — "SaaS Developer @ Marco Technologies", 2026-12-30.
 *
 * What the stored log showed:
 *   01:36:10 Signed in with …; the site sent a verification code. Waiting here up to 1 min…
 *   01:36:40 Email arrived ("Important Rheem Careers Confirm your identity 6:12 PM Hello , Just one more step…")
 *   01:36:48 Verification code typed.
 *   01:37:09 Stuck on the verify code page.
 *   run message: Email found for Marco Technologies: code ("Important Rheem Careers Confirm your identity …")
 *
 * Two faults: (1) RHEEM's ADP code email was taken for a MARCO job — both companies send through ADP, so the
 * platform words ("adp") carried the match while the company never did; (2) once the wrong code was typed, the
 * seconds the site spends checking it counted as "the same page three times", so the job stopped instead of
 * asking for a new code. And after the right code, ADP shows a consent page whose "I Agree" nobody pressed.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { brandOf, mailCompany, mailFitsCompany, mailScore, matchWaiting, type MailSummary } from 'resume-helper-shared';
import { classifyPage, pageAct } from '../src/autofill/page-kind';

const mail = (o: Partial<MailSummary>): MailSummary => ({ key: 'k1', from: '', subject: '', preview: '', ...o });

const RHEEM = mail({
  from: 'Rheem Careers <noreply@myjobs.adp.com>',
  subject: 'Important Rheem Careers Confirm your identity',
  preview: 'Hello , Just one more step before you get started. You must confirm your identity with the code 418322'
});
const MARCO = { jobId: 'j1', host: 'myjobs.adp.com', company: 'Marco Technologies', kind: 'code' as const, since: Date.now(), codeLength: 6 };

describe('V8-12 an ADP code email of ANOTHER company is never typed for this job', () => {
  it('the brand in front of "Careers" is the company the email is for', () => {
    expect(brandOf('Rheem Careers <noreply@myjobs.adp.com>')).toBe('rheem');
    expect(brandOf('Important Rheem Careers Confirm your identity')).toBe('rheem');
    expect(brandOf('Marco Technologies Careers')).toBe('marco technologies');
    // a platform / a department is no company name
    expect(brandOf('ADP Careers <noreply@adp.com>')).toBeNull();
    expect(brandOf('Talent Acquisition <noreply@workday.com>')).toBeNull();
    expect(brandOf('noreply@myjobs.adp.com')).toBeNull();
    expect(brandOf('Verify your email')).toBeNull();
  });

  it('mailCompany reads it when the subject does not say "application to …"', () => {
    expect(mailCompany(RHEEM)).toBe('rheem');
    // the older wording still wins over the brand
    expect(mailCompany(mail({ subject: 'Security code for your application to Sayari', from: 'Greenhouse <no-reply@greenhouse.io>' }))).toBe('Sayari');
  });

  it('Rheem\'s email does not fit a Marco job, and fits a Rheem job', () => {
    expect(mailFitsCompany(RHEEM, 'Marco Technologies')).toBe(false);
    expect(mailFitsCompany(RHEEM, 'Rheem Manufacturing')).toBe(true);
    // it used to score high enough to be taken ("adp" in the sender + the verification words)
    expect(mailScore(RHEEM, MARCO)).toBeGreaterThanOrEqual(5);
    // …and is refused all the same, even as the only job waiting
    expect(matchWaiting(RHEEM, [MARCO])).toBeNull();
  });

  it('this job\'s own ADP email is still taken', () => {
    const own = mail({
      from: 'Marco Technologies Careers <noreply@myjobs.adp.com>',
      subject: 'Confirm your identity',
      preview: 'Just one more step. Your verification code is 905551'
    });
    expect(matchWaiting(own, [MARCO])?.jobId).toBe('j1');
    // an email that names no company at all is decided by the other signs, as before
    const plain = mail({ from: 'noreply@myjobs.adp.com', subject: 'Confirm your identity', preview: 'Your verification code is 905551' });
    expect(matchWaiting(plain, [MARCO])?.jobId).toBe('j1');
  });
});

describe('V8-12 the consent page after the code ("I Agree")', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = '';
  });

  const adpConsent = () => {
    document.title = 'Application';
    document.body.innerHTML = `<main>
      <h1>Before you continue</h1>
      <p>By clicking "I Agree" you confirm that you have read and agree to the Terms of Use and the Privacy Policy,
         and you consent to the processing of your personal data for this application.</p>
      <label><input type="checkbox" id="ack"> I have read and accept the Terms of Use</label>
      <button id="go">I Agree</button>
    </main>`;
  };

  it('is read as a notice page with an accept button, whatever its heading says', () => {
    adpConsent();
    const info = classifyPage(document);
    expect(info.cookieBanner).toBe(true);
  });

  it('the cookies step ticks the box first, then presses "I Agree"', async () => {
    adpConsent();
    let clicked = 0;
    document.getElementById('go')!.addEventListener('click', () => clicked++);
    const r = await pageAct(document, { act: 'cookies' });
    expect((document.getElementById('ack') as HTMLInputElement).checked).toBe(true);
    expect(clicked).toBe(1);
    expect(r.label).toContain('I Agree');
  });

  it('an ordinary sign-in page with a privacy link and a "Continue" button is NOT pressed', () => {
    document.title = 'Sign in';
    document.body.innerHTML = `<form>
      <h1>Sign in</h1>
      <label for="e">Email</label><input id="e" type="email">
      <label for="p">Password</label><input id="p" type="password">
      <button>Continue</button>
      <footer><a href="/privacy">Privacy Policy</a></footer>
    </form>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('signin');
    expect(info.cookieBanner).toBe(false);
  });
});
