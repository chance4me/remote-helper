// @vitest-environment happy-dom
/**
 * V8-23 — Dayforce (jobs.dayforcehcm.com), 2026-12-30.
 *
 * "Clicked Apply." then twice "No application form or Apply button on this page yet: reloading it…" and at last
 * 'Could not find the application form on this page ("Apply | Dayforce Jobs"): no form fields and no Apply button.
 *  The page shows headings: "Already Have an Account?"; buttons: "Apply without an Account", "Sign In",
 *  "Create one now.".'
 *
 * The application is made WITH an account: sign in, and when that is refused make the account from the page's own
 * "Create one now." link. Dayforce keeps its "Create Account" button grey until both of its policy links have been
 * opened, asks three security questions, and sends the code to the e-mail only when the e-mail way is chosen. After
 * the sign-in it draws a dialog with a tick box and "Save" in front of the application form.
 */
import { describe, expect, it } from 'vitest';
import { classifyPage, codeWayChoice, openPolicyLinks, pageAct, saveDialog } from '../src/autofill/page-kind';
import { securityQuestions } from '../src/autofill/rules';
import { extractCode } from 'resume-helper-shared';
import type { FormField } from 'resume-helper-shared';

const at = (href: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(href);

/** The page Apply leads to: sign in, make an account, or apply without one. */
function chooseWayPage() {
  document.title = 'Apply | Dayforce Jobs';
  document.body.innerHTML = `<div>
    <h1>Already Have an Account?</h1>
    <p>Signing in keeps your application and lets you come back to it later. You can also apply without an account,
    but then nothing is saved for the next time you apply at this company.</p>
    <button type="button">Sign In</button>
    <p>New here? <a href="/en-US/kgs/candidateportal/register">Create one now.</a></p>
    <button type="button">Apply without an Account</button>
  </div>`;
}

describe('V8-23 the first Dayforce apply page', () => {
  it('is read as a choice of how to sign in, with "Sign In" to click', () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/jobs/17702/apply?flowSelection=true');
    chooseWayPage();
    const info = classifyPage(document, { title: 'Senior Software Engineer' });
    expect(info.kind).toBe('choose_login');
    expect(info.label).toBe('Sign In');
  });

  it('clicks "Sign In" on it', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/jobs/17702/apply?flowSelection=true');
    chooseWayPage();
    let clicked = '';
    for (const b of document.querySelectorAll('button, a')) b.addEventListener('click', () => (clicked = (b.textContent ?? '').trim()));
    const r = await pageAct(document, { act: 'email-way' });
    expect(r.done).toBe(true);
    expect(clicked).toBe('Sign In');
  });

  it('finds "Create one now." when the sign-in was refused', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/signin');
    document.body.innerHTML = `<div>
      <h1>Sign In</h1>
      <p>The user name or password is incorrect.</p>
      <p>Don't have an account? <a href="/register">Create one now.</a></p>
    </div>`;
    let clicked = '';
    for (const b of document.querySelectorAll('a')) b.addEventListener('click', () => (clicked = (b.textContent ?? '').trim()));
    const r = await pageAct(document, { act: 'to-signup' });
    expect(r.done).toBe(true);
    expect(clicked).toBe('Create one now.');
  });
});

/** The new-account page: "Create Account" stays grey until BOTH policy links have been opened. */
function registerPage() {
  document.title = 'Create an Account | Dayforce Jobs';
  document.body.innerHTML = `<form>
    <h1>Create an Account</h1>
    <label>Email Address<input type="email" name="email"></label>
    <label>Password<input type="password" name="pw"></label>
    <label>Confirm Password<input type="password" name="pw2"></label>
    <p>By creating an account you accept the
      <a href="/privacy" target="_blank" id="p1">Privacy Policy</a> and the
      <a href="/terms" target="_blank" id="p2">Terms of Use</a>.</p>
    <button type="submit" id="go" disabled>Create Account</button>
    <div id="box" role="dialog" style="display:none"><p>The policy.</p><button type="button" id="x">Close</button></div>
  </form>`;
  const seen = new Set<string>();
  const dialog = document.getElementById('box')!;
  document.getElementById('x')!.addEventListener('click', () => (dialog.style.display = 'none'));
  for (const id of ['p1', 'p2']) {
    document.getElementById(id)!.addEventListener('click', () => {
      seen.add(id);
      dialog.style.display = 'block';
      if (seen.size === 2) (document.getElementById('go') as HTMLButtonElement).disabled = false;
    });
  }
  return { seen, dialog };
}

describe('V8-23 the policy links the account waits for', () => {
  it('opens both and closes what they open', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/register');
    const page = registerPage();
    const opened = await openPolicyLinks(document);
    expect(opened).toEqual(['Privacy Policy', 'Terms of Use']);
    expect(page.seen.size).toBe(2);
    expect(page.dialog.style.display).toBe('none');
    expect((document.getElementById('go') as HTMLButtonElement).disabled).toBe(false);
  });

  it('makes the account: the links first, then "Create Account"', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/register');
    registerPage();
    let pressed = 0;
    document.getElementById('go')!.addEventListener('click', () => pressed++);
    const r = await pageAct(document, { act: 'signup', email: 'someone@example.com', password: 'Str0ng-Pass!2026' });
    expect(r.done).toBe(true);
    expect(r.label).toContain('after opening Privacy Policy and Terms of Use');
    expect(pressed).toBeGreaterThan(0);
    expect((document.querySelector('input[type="email"]') as HTMLInputElement).value).toBe('someone@example.com');
  });

  it('leaves an ordinary page\u2019s privacy link alone', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/register');
    document.body.innerHTML = `<form>
      <label>Email<input type="email" name="email"></label>
      <label>Password<input type="password" name="pw"></label>
      <label>Confirm<input type="password" name="pw2"></label>
      <a href="/privacy">Privacy Policy</a>
      <button type="submit" id="go">Create Account</button>
    </form>`;
    let opened = 0;
    document.querySelector('a')!.addEventListener('click', () => opened++);
    const r = await pageAct(document, { act: 'signup', email: 'someone@example.com', password: 'Str0ng-Pass!2026' });
    expect(r.done).toBe(true);
    expect(r.label).toBe('Create Account');
    expect(opened).toBe(0);
  });
});

const QUESTIONS = ['What was the name of your first pet?', 'In what city were you born?', 'What was your first car?'];
const field = (f: Partial<FormField> & { id: string }): FormField => ({ kind: 'text', label: '', required: true, ...f }) as FormField;

describe('V8-23 the security questions of the new account', () => {
  it('takes a question of its own for each list and aaaa / bbbb / cccc for the answers', () => {
    const fields: FormField[] = [];
    for (let i = 1; i <= 3; i++) {
      fields.push(field({ id: `q${i}`, kind: 'single_choice', label: `Security Question ${i}`, options: QUESTIONS.map((t, k) => ({ k: `o${k}`, t })) }));
      fields.push(field({ id: `a${i}`, kind: 'text', label: `Answer ${i}`, section: 'Security Questions' }));
    }
    const out = securityQuestions(fields);
    expect(out.size).toBe(6);
    const pick = (id: string) => (out.get(id) as { pick?: string[] } | undefined)?.pick?.[0];
    const text = (id: string) => (out.get(id) as { text?: string } | undefined)?.text;
    expect([pick('q1'), pick('q2'), pick('q3')]).toEqual(QUESTIONS);
    expect([text('a1'), text('a2'), text('a3')]).toEqual(['aaaa', 'bbbb', 'cccc']);
  });

  it('says nothing about an ordinary application question', () => {
    const out = securityQuestions([
      field({ id: 'f1', kind: 'text', label: 'First Name' }),
      field({ id: 'f2', kind: 'single_choice', label: 'Do you need sponsorship?', options: [{ k: 'o1', t: 'Yes' }, { k: 'o2', t: 'No' }] }),
    ]);
    expect(out.size).toBe(0);
  });
});

describe('V8-23 the code comes to the e-mail', () => {
  function codeWayPage() {
    document.title = 'Verify Your Account | Dayforce Jobs';
    document.body.innerHTML = `<form>
      <h1>How should we send your verification code?</h1>
      <p>We will send a one-time code so we know the account is yours. Choose where it should go.</p>
      <label><input type="radio" name="way" value="sms"> Text message to (***) ***-1234</label>
      <label><input type="radio" name="way" value="email"> Email to s***@e***.com</label>
      <button type="button">Send Code</button>
    </form>`;
  }

  it('finds the e-mail way next to the text message', () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/verify');
    codeWayPage();
    expect(codeWayChoice(document)?.label).toMatch(/^Email to/);
  });

  it('is read as the code page, and chooses the e-mail before "Send Code"', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/verify');
    codeWayPage();
    const info = classifyPage(document, { title: 'Senior Software Engineer' });
    expect(info.kind).toBe('verify_code');
    expect(info.needsSend).toBe(true);
    let sent = false;
    document.querySelector('button')!.addEventListener('click', () => (sent = true));
    const r = await pageAct(document, { act: 'send-code' });
    expect(r.done).toBe(true);
    expect(sent).toBe(true);
    expect((document.querySelector('input[value="email"]') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('input[value="sms"]') as HTMLInputElement).checked).toBe(false);
  });

  it('reads the code out of the e-mail Dayforce sends', () => {
    expect(extractCode('Following is the code for Dayforce account login: 360849\n\nThank you.')).toBe('360849');
  });
});

describe('V8-23 the dialog after the sign-in', () => {
  function savePage() {
    document.title = 'Candidate Portal | Dayforce Jobs';
    document.body.innerHTML = `<div>
      <div role="dialog" aria-modal="true">
        <h2>Before you continue</h2>
        <p>I have read and agree to the candidate privacy notice and consent to the processing of my personal
        information for this application.</p>
        <label><input type="checkbox" name="consent"> I agree</label>
        <button type="button" id="save">Save</button>
      </div>
    </div>`;
  }

  it('is seen as a box to clear before the form', () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/jobs/17702/apply');
    savePage();
    expect(saveDialog(document, 1)).not.toBeNull();
    expect(classifyPage(document, { title: 'Senior Software Engineer' }).cookieBanner).toBe(true);
  });

  it('ticks its box and presses Save', async () => {
    at('https://jobs.dayforcehcm.com/en-US/kgs/candidateportal/jobs/17702/apply');
    savePage();
    let saved = false;
    document.getElementById('save')!.addEventListener('click', () => (saved = true));
    const r = await pageAct(document, { act: 'cookies' });
    expect(r.done).toBe(true);
    expect((document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
    expect(saved).toBe(true);
  });
});
