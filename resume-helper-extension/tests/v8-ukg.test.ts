// @vitest-environment happy-dom
/**
 * UKG / UltiPro, site by site (2026-12-29). The whole way from the job page to the account, as the site draws it:
 *
 *  1. recruiting2.ultipro.com/<tenant>/JobBoard/…/OpportunityDetail — the job page. Its buttons are UKG's Ignite
 *     web components: `ukg-button` is a SHADOW-DOM component (flag 17 in ignite.esm.js = shadow + delegatesFocus),
 *     so the real <button> is in its shadow root and the words ("Apply now") stay outside it, in the page. Its form
 *     components (`ukg-input`, `ukg-textarea`, `ukg-select`) are scoped, not shadow: their boxes ARE in the page.
 *  2. signin-us.ultipro.com/u/login — "Welcome, come on in!": email + password, "Sign in", "Continue with Google",
 *     "Create or reset your password", "Don't have an account? Sign up".
 *  3. its sign-up page: the account is created there with the profile's email and job-site password.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage, pageAct } from '../src/autofill/page-kind';

/** A `ukg-button`: the real button in an open shadow root, the words (and an icon tag) left in the page. */
function ukgButton(label: string, opts: { icon?: boolean } = {}) {
  const host = document.createElement('ukg-button');
  if (opts.icon) host.appendChild(document.createElement('ukg-icon'));
  host.appendChild(document.createTextNode(label));
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<button part="button" type="button"><slot></slot></button>';
  const inner = root.querySelector('button')!;
  let clicks = 0;
  inner.addEventListener('click', () => (clicks += 1));
  return { host, inner, clicks: () => clicks };
}

const DESCRIPTION =
  '<p>Husch Blackwell LLP is a full-service litigation and business law firm with multiple locations across the United States, serving clients with domestic and international operations. At Husch Blackwell we believe that diverse, equitable and inclusive teams lead to better outcomes.</p>';

/** The job page of image 6: the top bar, the title, "Apply now" with its icon, and the Job Details block. */
function jobPage() {
  document.title = 'Financial Systems Solutions Architect | Career Opportunities';
  document.body.innerHTML = `
    <header><a href="/opportunities">Find Opportunities</a><button>U.S. English</button><a href="/login">Sign In</a></header>
    <h1>Financial Systems Solutions Architect</h1>
    <h2>Job Details</h2>${DESCRIPTION}
    <dl><dt>Posted on</dt><dd>September 10, 2026</dd><dt>Remote</dt><dd>Multiple Locations</dd></dl>`;
  const apply = ukgButton('Apply now', { icon: true });
  document.querySelector('h1')!.after(apply.host);
  return apply;
}

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
});

describe('1. the job page', () => {
  it('is a job page, and its Apply button is the one beside the title', () => {
    jobPage();
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply now' });
  });

  it('pressing Apply clicks the real button inside ukg-button, not the top bar\'s "Sign In"', async () => {
    const apply = jobPage();
    let topBar = 0;
    for (const e of Array.from(document.querySelectorAll('header a, header button'))) e.addEventListener('click', () => (topBar += 1));
    expect(await pageAct(document, { act: 'apply' })).toMatchObject({ done: true, label: 'Apply now' });
    expect(apply.clicks()).toBe(1);
    expect(topBar).toBe(0);
  });

  it('the icon tag in the button is not read as part of its words', () => {
    const apply = jobPage();
    expect(apply.host.querySelector('ukg-icon')).not.toBeNull();
    expect(classifyPage(document).label).toBe('Apply now');
  });
});

/** signin-us.ultipro.com/u/login — the page of image 2. */
function signInPage() {
  document.title = 'Sign in | UKG';
  document.body.innerHTML = `
    <h1>Welcome, come on in!</h1>
    <form method="post">
      <label for="username">Email address</label><input id="username" name="username" type="email" autocomplete="email">
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
      <a href="/u/reset-password">Create or reset your password</a>
      <button type="submit" data-action-button-primary="true">Sign in</button>
      <p>Don't have an account? <a href="/u/signup?state=hqFo2SBBUG84czBISTBhaU1Ya0FQTEw3MGZ">Sign up</a></p>
      <div>OR</div>
      <button type="button">Continue with Google</button>
    </form>`;
}
const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;

describe('2. the sign-in page the Apply button leads to', () => {
  it('is read as a sign-in page', () => {
    signInPage();
    expect(classifyPage(document).kind).toBe('signin');
  });

  it('signing in types the email and the password and presses "Sign in"', async () => {
    signInPage();
    let google = 0;
    let signUp = 0;
    document.querySelectorAll('button')[1]!.addEventListener('click', () => (google += 1));
    document.querySelector('a[href^="/u/signup"]')!.addEventListener('click', () => (signUp += 1));
    // the real "Sign in" sends the form and the page goes away: what was in the boxes is kept here first
    let sent: string[] = [];
    document.querySelector('button[type="submit"]')!.addEventListener('click', () => {
      sent = [value('username'), value('password')];
      document.body.innerHTML = '<p>Signing you in…</p>';
    });
    const r = await pageAct(document, { act: 'signin', email: 'brian.rogers.722@outlook.com', password: 'Oneword123' });
    expect(r).toMatchObject({ done: true, label: 'Sign in' });
    expect(sent).toEqual(['brian.rogers.722@outlook.com', 'Oneword123']);
    expect([google, signUp]).toEqual([0, 0]);
  });

  it('with no account on the site yet, "Don\'t have an account? Sign up" is the way on', async () => {
    signInPage();
    let signUp = 0;
    document.querySelector('a[href^="/u/signup"]')!.addEventListener('click', () => (signUp += 1));
    expect(await pageAct(document, { act: 'to-signup' })).toMatchObject({ done: true });
    expect(signUp).toBe(1);
  });

  it('"Create or reset your password" is never taken for the sign-up link', async () => {
    signInPage();
    let reset = 0;
    document.querySelector('a[href="/u/reset-password"]')!.addEventListener('click', () => (reset += 1));
    await pageAct(document, { act: 'to-signup' });
    expect(reset).toBe(0);
  });
});

/** signin-us.ultipro.com/u/signup — no "new-password" word on the box: the page's own title says what it is. */
function signUpPage() {
  document.title = 'Sign up | UKG';
  document.body.innerHTML = `
    <h1>Create your account</h1>
    <form method="post">
      <label for="email">Email address</label><input id="email" name="email" type="email">
      <label for="pw">Password</label><input id="pw" name="password" type="password">
      <button type="submit" data-action-button-primary="true">Continue</button>
      <p>Already have an account? <a href="/u/login">Log in</a></p>
    </form>`;
}

describe('3. the sign-up page', () => {
  it('is read as a sign-up page (its title says so, although the box says nothing)', () => {
    signUpPage();
    expect(classifyPage(document).kind).toBe('signup');
  });

  it('the account is created with the profile email and the job-site password', async () => {
    signUpPage();
    document.querySelector('button')!.addEventListener('click', () => (document.body.innerHTML = '<h1>Verify your email</h1><p>We sent you a link.</p>'));
    const r = await pageAct(document, { act: 'signup', email: 'brian.rogers.722@outlook.com', password: 'Oneword123' });
    expect(r).toMatchObject({ done: true, label: 'Continue' });
  });

  it('what the site then shows is read as "a verification email was sent"', () => {
    document.title = 'Verify your email';
    document.body.innerHTML = '<h1>Verify your email</h1><p>We have sent a verification email to brian.rogers.722@outlook.com. Please confirm your email address to continue.</p>';
    expect(classifyPage(document).kind).toBe('email_sent');
  });

  it('a sign-in page is still a sign-in page (its box says "current-password")', () => {
    signInPage();
    expect(classifyPage(document).kind).toBe('signin');
  });
});

/**
 * 4. The application form itself. UKG's form components are SCOPED, not shadow (`ukg-input` is flag 2 in
 * ignite.esm.js, `ukg-select` / `ukg-checkbox` flag 6): the real boxes and their labels are in the page, inside the
 * custom element, which is why the form reader sees them.
 */
const ukgField = (id: string, label: string, type = 'text') =>
  `<ukg-input class="sc-ukg-input-h"><label class="sc-ukg-input" for="${id}">${label}</label><input class="sc-ukg-input" id="${id}" name="${id}" type="${type}"></ukg-input>`;

describe('4. the application form', () => {
  const applyForm = () => {
    document.title = 'Apply | Career Opportunities';
    document.body.innerHTML = `<h1>Financial Systems Solutions Architect</h1><h2>Personal Information</h2>
      <form>${ukgField('firstName', 'First Name')}${ukgField('lastName', 'Last Name')}${ukgField('email', 'Email Address', 'email')}
        ${ukgField('phone', 'Phone Number', 'tel')}
        <ukg-select class="sc-ukg-select-h"><label class="sc-ukg-select" for="state">State</label>
          <select class="sc-ukg-select" id="state" name="state"><option value="">Select a state</option><option>Missouri</option></select></ukg-select>
      </form>
      <ukg-button><ukg-icon></ukg-icon>Continue</ukg-button>`;
  };

  it('is read as a form page', () => {
    applyForm();
    expect(classifyPage(document).kind).toBe('form');
  });

  it('every box is read with the label that stands in its ukg-input', async () => {
    applyForm();
    const { readForm } = await import('../src/autofill/reader');
    const scan = await readForm(document, { harvest: false });
    expect(scan.fields.map((f) => f.label)).toEqual(['First Name', 'Last Name', 'Email Address', 'Phone Number', 'State']);
  });
});
