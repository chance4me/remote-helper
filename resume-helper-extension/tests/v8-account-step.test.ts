// @vitest-environment happy-dom
/**
 * V8-14 — the LAST step of creating the account is not the application form (UKG / Chimes, 2026-12-30).
 *
 * After the emailed code, recruiting.ultipro.com/<tenant>/AuthCode/Register shows a small card:
 *   "Almost there! Please provide your name to set up your account"
 *   First name * · Last name * · Phone number * · [ ] "By checking this box, I have read and agree to the
 *   Consent and Privacy Policy*" · "Create account" (greyed out until the box is ticked)
 *
 * Three boxes made it the application form. The live log of that job:
 *   "Application form found: filling every page…" · "4 empty field(s) to answer" · "4 filled ✓" ·
 *   "Step 1: no "Next" or "Submit" button found. Check the page." — because "Create account" is never a Next
 *   button on a form. The job then stopped with Cloudflare's box on the page and had to be driven by hand.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { findNextButton, greyedButton, nextScore } from '../src/autofill/content';
import { accountStepPage, classifyPage } from '../src/autofill/page-kind';
import { readFormSync } from '../src/autofill/reader';
import { ruleAnswer, type RuleContext } from '../src/autofill/rules';
import { breaksPage } from '../src/common/net-watch';

const ctx: RuleContext = { profile: { name: 'Brian Carl Rogers', email: 'brian@outlook.com', fields: { phone: '+1 (323) 375-4386', state: 'FL' } }, coverLetter: null };

const at = (href: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(href);

/** The card of the screenshot (its "Create account" is disabled until the tick box is ticked). */
function registerPage(opts: { enabled?: boolean } = {}) {
  at('https://recruiting.ultipro.com/CHI1001CHIM/AuthCode/Register?state=returnUrl%3D%2Fchi1001chim%2FJobBoard');
  document.title = 'Create account';
  document.body.innerHTML = `
    <header><a href="/opportunities">Find Opportunities</a><button>U.S. English</button><a href="/login">Sign In</a></header>
    <main>
      <h1>Almost there!</h1>
      <p>Please provide your name to set up your account</p>
      <form>
        <label for="first">First name *</label><input id="first" name="firstName" type="text" required>
        <label for="last">Last name *</label><input id="last" name="lastName" type="text" required>
        <label for="phone">Phone number *</label><input id="phone" name="phone" type="tel" required>
        <input id="consent" type="checkbox" required>
        <label for="consent">By checking this box, I have read and agree to the <a href="/privacy">Consent and Privacy Policy</a>*</label>
        <button type="submit"${opts.enabled ? '' : ' disabled'}>Create account</button>
      </form>
    </main>
    <footer>About Chimes</footer>`;
}

/** The application form that comes after it (many questions, its own Next button). */
function applicationPage() {
  at('https://recruiting.ultipro.com/chi1001chim/JobBoard/962517aa/OpportunityApply?opportunityId=3b0ebf18');
  document.title = 'Information Security Engineer';
  document.body.innerHTML = `
    <header><a href="/account">Create account</a></header>
    <main>
      <h1>Information Security Engineer</h1>
      <label for="first">First name *</label><input id="first" type="text">
      <label for="last">Last name *</label><input id="last" type="text">
      <label for="email">Email *</label><input id="email" type="email">
      <label for="why">Why do you want to work at Chimes?</label><textarea id="why"></textarea>
      <label for="res">Upload Resume DOC, DOCX, or PDF (Max file size 6MB).</label><input id="res" type="file">
      <button type="button">Next</button>
    </main>`;
}

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
  at('https://example.com/');
});

describe('V8-14 the account step is not the application form', () => {
  it('the UKG register page is read as the account step, not as a plain form', () => {
    registerPage();
    expect(accountStepPage(document)).toBe(true);
    expect(classifyPage(document)).toMatchObject({ kind: 'form', accountStep: true });
  });

  it('it is still the account step when its "Create account" is greyed out (nothing ticked yet)', () => {
    registerPage();
    expect(document.querySelector<HTMLButtonElement>('form button')!.disabled).toBe(true);
    expect(classifyPage(document).accountStep).toBe(true);
    // the job's line says what the site waits for, instead of "no Next or Submit button"
    expect(greyedButton(document)).toBe('Create account');
  });

  it('the application form after it is a plain form (a "Create account" link in its top bar changes nothing)', () => {
    applicationPage();
    expect(accountStepPage(document)).toBe(false);
    const info = classifyPage(document);
    expect(info.kind).toBe('form');
    expect(info.accountStep).toBeUndefined();
  });

  it('a page that asks the job\'s own questions is never the account step, however it is titled', () => {
    registerPage();
    document.querySelector('form')!.insertAdjacentHTML(
      'beforeend',
      '<label for="salary">What are your salary expectations?</label><input id="salary" type="text">'
    );
    expect(accountStepPage(document)).toBe(false);
  });

  it('and neither is a page with a resume upload on it', () => {
    registerPage();
    document.querySelector('form')!.insertAdjacentHTML('beforeend', '<label for="cv">Resume</label><input id="cv" type="file">');
    expect(accountStepPage(document)).toBe(false);
  });

  describe('its button goes on ("Create account" is the Next button here, and only here)', () => {
    it('findNextButton takes it on the account step', () => {
      registerPage({ enabled: true });
      expect(findNextButton(document)).toMatchObject({ label: 'Create account' });
    });

    it('and never on the application form', () => {
      applicationPage();
      expect(findNextButton(document)).toMatchObject({ label: 'Next' });
    });

    it('nextScore: "Create account" counts only with the account flag', () => {
      expect(nextScore('Create account')).toBe(0);
      expect(nextScore('Create account', true)).toBe(10);
      expect(nextScore('Register', true)).toBe(10);
      // the words that are never a next button stay that way on an account page too
      for (const t of ['Back', 'Cancel', 'Continue with Google', 'Sign in', 'Submit application']) expect(nextScore(t, true), t).toBe(0);
    });
  });

  it('its required consent box is ticked by rule (no AI call for it)', () => {
    registerPage();
    const consent = readFormSync(document).find((r) => r.field.kind === 'checkbox')!.field;
    expect(consent.label).toMatch(/Consent and Privacy Policy/);
    expect(ruleAnswer({ ...consent, required: true }, ctx)).toMatchObject({ status: 'ok', pick: ['on'] });
  });

  it("Cloudflare's own frame dropping out never makes the page 'broken' (it would empty the filled form)", () => {
    const err = 'net::ERR_EMPTY_RESPONSE';
    const cf = { type: 'sub_frame', host: 'brunhild.challenges.cloudflare.com', initiator: 'https://challenges.cloudflare.com', error: err };
    expect(breaksPage(cf, 'recruiting.ultipro.com', 'site')).toBe(false);
    expect(breaksPage(cf, 'recruiting.ultipro.com', 'any')).toBe(false);
    // the site's own script failing still breaks it
    const own = { type: 'script', host: 'recruiting.ultipro.com', initiator: 'https://recruiting.ultipro.com', error: err };
    expect(breaksPage(own, 'recruiting.ultipro.com', 'site')).toBe(true);
  });
});
