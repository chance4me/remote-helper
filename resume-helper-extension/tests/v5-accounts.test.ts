// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptFileLoading": true}}
/**
 * Sign-in / sign-up pages and "are you human" checks, from the saved pages of 2026-12-07 (snapshots on the server):
 *
 * V5-143 Thomson Reuters (Workday): the top bar's own "Sign In" button came first in the page and was pressed instead
 *        of the form's ("Could not sign in"). The form's button (hidden under Workday's click layer) is pressed.
 * V5-144 Stryker (Workday): after the emailed link, "Invalid Token" stood above "Email Address" and was read as a
 *        wrong password; a message already on the page counted as the site's answer to Sign In.
 * V5-145 Blue Cross RI / Quantiphi (Workday): the sign-in box still loading (three dots) = loading, not "no form".
 * V5-146 UKG: its sign-up page has ONE password box ("Create your account"); "The user already exists." → "Log in".
 * V5-147 EA / IBM job pages: "share this job" buttons (Email, LinkedIn) are no sign-in choices; Apply is clicked.
 * V5-148 jobdiva: its "Quick security check" dialog waits hidden in a 0 x 0 box: no CAPTCHA page; shown = Cloudflare's.
 * V5-151 jobdiva "Register with Us": the "Start with my resume" card (a plain div) is the way on, like "Autofill with Resume".
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage, clippedAway, pageAct, workdayAuthLoading } from '../src/autofill/page-kind';
import { linkKey } from '../src/bid/plan';

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = '';
  history.replaceState(null, '', '/');
});

const rect = (el: Element, width: number, height: number) =>
  ((el as HTMLElement).getBoundingClientRect = () => ({ width, height, top: 10, left: 10, right: 10 + width, bottom: 10 + height, x: 10, y: 10, toJSON: () => ({}) }) as DOMRect);

/** Workday's sign-in box as Thomson Reuters / Stryker drew it: a click layer over the hidden real button. */
const WD_SIGNIN = `<div data-automation-id="signInContent"><div dir="ltr"><div><h3 id="authViewTitle">Sign In</h3>
  <form data-automation-id="signInFormo">
    <div data-automation-id="formField-email"><label for="input-6"><span>Email Address<abbr aria-hidden="true">*</abbr></span></label>
      <input type="text" data-automation-id="email" id="input-6" aria-required="true" autocomplete="email"></div>
    <div data-automation-id="formField-password"><label for="input-7"><span>Password<abbr aria-hidden="true">*</abbr></span></label>
      <input type="password" data-automation-id="password" id="input-7" aria-required="true" autocomplete="current-password"></div>
    <div data-automation-id="noCaptchaWrapper"><div><div><div aria-label="Submit" role="button" tabindex="0" data-automation-id="click_filter" id="layer"></div>
      <button type="submit" data-automation-id="signInSubmitButton" tabindex="-2" aria-hidden="true">Sign In</button></div></div></div>
  </form>
  <div>Don't have an account yet?<button data-automation-id="createAccountLink">Create Account</button></div>
  <div><button data-automation-id="forgotPasswordLink">Forgot your password?</button></div></div></div></div>`;

/** A fake for Chrome's real clicks: `onReal` runs for each (Workday answers only those). */
function realClicks(onReal: (el: Element) => void) {
  const got: Element[] = [];
  return {
    got,
    trusted: {
      click: async (el: Element) => {
        got.push(el);
        onReal(el);
        return true;
      },
      insertText: async (el: HTMLInputElement, t: string) => void (el.value = t)
    }
  };
}

describe('V5-143 the account form\'s own button, never the top bar\'s (Thomson Reuters "Could not sign in")', () => {
  it('Workday sign-in: the top bar "Sign In" (first in the page) is never pressed; the form\'s, under its click layer, is (a real click)', async () => {
    document.body.innerHTML = `<div data-automation-id="headerContainer"><div><button data-automation-id="utilityButtonSignIn" id="top">Sign In</button></div></div>
      <div data-automation-id="applyFlowPage"><ol data-automation-id="progressBar"><li data-automation-id="progressBarActiveStep"><label>Create Account/Sign In</label></li>
      <li data-automation-id="progressBarInactiveStep"><label>My Information</label></li></ol>${WD_SIGNIN}</div>`;
    let topPressed = 0;
    document.getElementById('top')!.addEventListener('click', () => topPressed++);
    document.querySelector('form')!.addEventListener('submit', (e) => e.preventDefault());
    expect(classifyPage(document).kind).toBe('signin');
    const real = realClicks(() => (document.body.innerHTML = '<h2>My Information</h2><label for="f">First Name</label><input id="f">'));
    const r = await pageAct(document, { act: 'signin', email: 'jane@example.com', password: 'Secret#123abc' }, real.trusted as never);
    expect(r).toEqual({ done: true, label: 'Sign In' });
    expect(topPressed).toBe(0);
    expect(real.got).toHaveLength(1);
    expect((real.got[0] as HTMLElement).id).toBe('layer');
    expect(document.body.textContent).toContain('My Information');
  }, 20_000);

  it('another site: a "Sign in" link in the header is passed over for the form\'s button', async () => {
    document.body.innerHTML = `<header><nav><a href="/login" id="top">Sign in</a></nav></header>
      <main><h1>Welcome back</h1><form id="f"><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password">
      <button type="submit" id="go">Sign in</button></form></main>`;
    let top = 0;
    document.getElementById('top')!.addEventListener('click', (e) => (e.preventDefault(), top++));
    document.getElementById('f')!.addEventListener('submit', (e) => {
      e.preventDefault();
      document.body.innerHTML = '<h1>Your applications</h1>';
    });
    const r = await pageAct(document, { act: 'signin', email: 'jane@example.com', password: 'Secret#123abc' });
    expect(r.done).toBe(true);
    expect(top).toBe(0);
    expect(document.body.textContent).toContain('Your applications');
  }, 20_000);

  it('Workday Create Account (Kaleris): when even real clicks do nothing, the form\'s own submit is sent with its hidden button', async () => {
    document.body.innerHTML = `<div data-automation-id="signInContent"><h3>Create Account</h3><form data-automation-id="signInFormo">
      <label for="e">Email Address*</label><input type="text" id="e" data-automation-id="email">
      <label for="p1">Password*</label><input type="password" id="p1" data-automation-id="password" autocomplete="new-password">
      <label for="p2">Verify New Password*</label><input type="password" id="p2" data-automation-id="verifyPassword" autocomplete="new-password">
      <input id="c" type="checkbox" data-automation-id="createAccountCheckbox"><label for="c">I consent to submit my application information to Kaleris</label>
      <div data-automation-id="noCaptchaWrapper"><div><div><div aria-label="Create Account" role="button" tabindex="0" data-automation-id="click_filter"></div>
      <button type="submit" data-automation-id="createAccountSubmitButton" tabindex="-2" aria-hidden="true">Create Account</button></div></div></div></form>
      <div>Already have an account?<button data-automation-id="signInLink">Sign In</button></div></div>`;
    let submitter: Element | null = null;
    document.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      submitter = (e as SubmitEvent).submitter ?? document.querySelector('[data-automation-id="createAccountSubmitButton"]');
      document.body.innerHTML = '<h2>Verify your account</h2><p>We sent a verification email. Check your email to activate your account.</p>';
    });
    const real = realClicks(() => undefined);
    const r = await pageAct(document, { act: 'signup', email: 'jane@example.com', password: 'Secret#123abc' }, real.trusted as never);
    expect(r).toEqual({ done: true, label: 'Create Account' });
    expect(submitter).not.toBeNull();
    expect(real.got.length).toBeGreaterThanOrEqual(1); // the real clicks were tried first
  }, 30_000);
});

describe('V5-144 "Invalid Token" after the emailed link (Stryker): no wrong password; an old message is no answer', () => {
  const stryker = () => {
    history.replaceState(null, '', '/strykercareers/login/error?redirect=%2Fen-US%2Fstrykercareers%2Fjob%2Fx%2Fapply%2FautofillWithResume');
    document.title = 'Sign In';
    document.body.innerHTML = `<div id="banner" data-automation-id="legalNotice" class="cookie-banner"><p>We use cookies to measure and improve your experience while accessing this site.
      Please indicate if you agree to the use of cookies. If you decline, cookies will not be tracked for you.</p><button>Decline</button><button>Accept Cookies</button></div>
      ${WD_SIGNIN.replace('<h3 id="authViewTitle">Sign In</h3>', '<h3 id="authViewTitle">Sign In</h3><div>Invalid Token</div>')}`;
  };

  it('the page is a sign-in page whose message is about the LINK (bad_link), never "wrong email or password"', () => {
    stryker();
    expect(classifyPage(document)).toMatchObject({ kind: 'signin', accountError: 'bad_link' });
    // a real refusal next to it is still one
    document.querySelector('#authViewTitle')!.insertAdjacentHTML('afterend', '<div role="alert">Wrong email address or password.</div>');
    expect(classifyPage(document).accountError).toBe('bad_login');
  });

  it('"The link has expired" / "invalid verification link" are refused links too; a plain sign-in page has no message', () => {
    document.body.innerHTML = `<h1>Sign in</h1><p>This verification link has expired.</p><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password"><button>Sign in</button>`;
    expect(classifyPage(document).accountError).toBe('bad_link');
    document.querySelector('p')!.textContent = 'Invalid verification link.';
    expect(classifyPage(document).accountError).toBe('bad_link');
    document.querySelector('p')!.textContent = 'Please sign in.';
    expect(classifyPage(document).accountError).toBeUndefined();
  });

  it('Sign In with the cookie banner closing meanwhile: the old "Invalid Token" is not taken for the answer, the real click is made', async () => {
    stryker();
    document.querySelector('form')!.addEventListener('submit', (e) => e.preventDefault());
    // Workday ignores script clicks; meanwhile the cookie banner goes away (a big change of the page text)
    document.getElementById('layer')!.addEventListener('click', () => document.getElementById('banner')?.remove());
    const real = realClicks(() => {
      history.replaceState(null, '', '/en-US/strykercareers/job/x/apply/autofillWithResume');
      document.body.innerHTML = '<h2>Autofill with Resume</h2>';
    });
    const r = await pageAct(document, { act: 'signin', email: 'jane@example.com', password: 'Secret#123abc' }, real.trusted as never);
    expect(r.done).toBe(true);
    expect(real.got).toHaveLength(1);
    expect(location.pathname).toContain('/apply/autofillWithResume');
  }, 20_000);

  it('a refused password that empties the box counts as the site\'s answer (no second, third, fourth press)', async () => {
    document.body.innerHTML = `<h1>Sign in</h1><form id="f"><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password"><button type="submit">Sign in</button></form>`;
    let presses = 0;
    document.getElementById('f')!.addEventListener('submit', (e) => {
      e.preventDefault();
      presses++;
      (document.getElementById('p') as HTMLInputElement).value = '';
    });
    await pageAct(document, { act: 'signin', email: 'jane@example.com', password: 'Secret#123abc' });
    expect(presses).toBe(1);
  }, 20_000);

  it('the fingerprint of a link tells the same link again, and keeps no part of it', () => {
    const a = 'https://stryker.wd1.myworkdayjobs.com/strykercareers/activate/9f8e7d6c5b4a?redirect=%2Fen-US%2Fjob';
    expect(linkKey(a)).toBe(linkKey(a));
    expect(linkKey(a)).not.toBe(linkKey(`${a}x`));
    expect(linkKey(a)).not.toContain('9f8e7d6c5b4a');
    expect(linkKey(a).length).toBeLessThan(16);
  });
});

describe('V5-145 Workday\'s sign-in box still loading (Blue Cross RI, Quantiphi "Could not find the application form ("Sign In")")', () => {
  const loading = `<div data-automation-id="auth_container"><button data-automation-id="auth_signin_link" aria-hidden="true" type="button" style="display: none;"><span title="Sign In">Sign In</span></button>
    <div><div data-automation-id="signInContent"><div dir="ltr"><div><div><div></div><div></div><div></div></div></div></div></div></div></div>`;

  it('its three dots and nothing else: loading (waited for, then reloaded), never "no form"', () => {
    history.replaceState(null, '', '/en-US/bcbsricareers/login?redirect=%2Fen-US%2Fbcbsricareers%2Fjob%2Fx%2Fapply%2FautofillWithResume');
    document.title = 'Sign In';
    document.body.innerHTML = `<header><a href="#">Search for Jobs</a><a href="#">Introduce Yourself</a></header>
      <div aria-live="assertive"><span title="Careers page is loaded">Careers page is loaded</span></div><main>${loading}<div>Follow Us</div></main>
      <footer>© 2026 Workday, Inc. All rights reserved.</footer>`;
    expect(workdayAuthLoading(document)).toBe(true);
    expect(classifyPage(document)).toMatchObject({ kind: 'unknown', loading: true });
  });

  it('once drawn it is the sign-in page', () => {
    document.body.innerHTML = `<main>${WD_SIGNIN}</main>`;
    expect(workdayAuthLoading(document)).toBe(false);
    expect(classifyPage(document).kind).toBe('signin');
  });
});

describe('V5-146 a sign-up page with one password box (UKG "Create your account"): "The user already exists." → Log in', () => {
  const ukgSignup = (exists: boolean) => {
    history.replaceState(null, '', '/u/signup?state=hqFo2SAyWkV3&ui_locales=en');
    document.title = 'Sign up | UKG';
    document.body.innerHTML = `<main><section><h1>Create your account</h1><p>Enter the credentials you will use to sign in</p>
      <form method="POST" id="f"><input type="hidden" name="state" value="hqFo2SAyWkV3">
        <label id="email-label" for="email">Email address <span aria-hidden="true">*</span></label>
        <input inputmode="email" id="email" type="text" aria-labelledby="email-label" aria-invalid="${exists}" aria-required="true" autocomplete="email" name="email" value="jane@example.com">
        ${exists ? '<span id="error-element-email" class="ulp-input-error-message" data-error-code="email-in-use">The user already exists.</span>' : ''}
        <label id="password-label" for="password">Password <span aria-hidden="true">*</span></label>
        <input id="password" type="password" aria-labelledby="password-label" aria-required="true" autocomplete="new-password" name="password">
        <button type="submit" name="action">Continue</button></form>
      <div><p>Already have an account? <a href="/u/login?state=hqFo2SAyWkV3&ui_locales=en" id="login">Log in</a></p></div>
      <form data-provider="google" method="post"><button type="submit" data-provider="google"><span>Continue with Google</span></button></form></section></main>`;
  };

  it('is read as a sign-up page; with "The user already exists." its "Log in" link is clicked', async () => {
    ukgSignup(false);
    expect(classifyPage(document).kind).toBe('signup');
    ukgSignup(true);
    expect(classifyPage(document)).toMatchObject({ kind: 'signup', accountError: 'exists' });
    let clicked = false;
    document.getElementById('login')!.addEventListener('click', (e) => (e.preventDefault(), (clicked = true)));
    const r = await pageAct(document, { act: 'to-signin' });
    expect(r).toMatchObject({ done: true, label: 'Log in' });
    expect(clicked).toBe(true);
  });

  it('its log-in page (current password) stays a sign-in page; "Continue" is pressed, never "Continue with Google"', async () => {
    history.replaceState(null, '', '/u/login?state=hqFo2SAyWkV3');
    document.body.innerHTML = `<main><h1>Welcome</h1><form id="f"><label for="u">Email address</label><input id="u" type="text" name="username" autocomplete="email">
      <label for="p">Password</label><input id="p" type="password" autocomplete="current-password"><button type="submit" name="action">Continue</button></form>
      <p>Don't have an account? <a href="/u/signup?state=x">Sign up</a></p>
      <form data-provider="google"><button type="submit" id="g">Continue with Google</button></form></main>`;
    expect(classifyPage(document).kind).toBe('signin');
    let google = 0;
    let sent = 0;
    document.getElementById('g')!.addEventListener('click', (e) => (e.preventDefault(), google++));
    document.getElementById('f')!.addEventListener('submit', (e) => {
      e.preventDefault();
      sent++;
      document.body.innerHTML = '<h1>Your profile</h1>';
    });
    expect((await pageAct(document, { act: 'signin', email: 'jane@example.com', password: 'Secret#123abc' })).done).toBe(true);
    expect(google).toBe(0);
    expect(sent).toBe(1);
  }, 20_000);

  it('a one-box page that refuses the email as taken (its error line) is a sign-up page, wherever it is', () => {
    document.body.innerHTML = `<form><label for="e">Email</label><input id="e" type="email" aria-invalid="true"><div class="field-error">This email is already registered.</div>
      <label for="p">Password</label><input id="p" type="password"><button>Next</button></form>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'signup', accountError: 'exists' });
  });

  it('"Already registered? Sign in" on a sign-in page is a link, not "the account exists"', () => {
    document.body.innerHTML = `<h1>Sign in</h1><form><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password" autocomplete="current-password">
      <button>Sign in</button></form><p>Already registered? <a href="#">Sign in</a></p><p>New here? <a href="#">Create an account</a></p>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('signin');
    expect(info.accountError).toBeUndefined();
  });
});

describe('V5-147 a job page\'s share buttons are no sign-in choices (EA, IBM "Stuck on the choose login page")', () => {
  it('EA: "Email" (share by email) and "LinkedIn" (share) next to Apply: a job page, Apply is clicked', async () => {
    history.replaceState(null, '', '/en_US/careers/JobDetail/Developer-Experience-Technical-Director-Apex-Legends/213988');
    document.body.innerHTML = `<header><nav><ul><li><a class="menu__link" href="/en_US/careers/Login" data-map="user-signin-link">Login</a></li></ul></nav></header>
      <main><h1>Developer Experience Technical Director</h1><p>Locations: Los Angeles</p>
      <a class="button button--primary" href="#apply" id="apply">Apply</a>
      <div class="social-share"><a id="shareButton--linkedin-213988" class="shareButton shareButton--linkedin tpt_socialShareIcon" aria-label="Share on LinkedIn" role="link" href="#">LinkedIn</a>
      <a id="shareButton--email-213988" class="shareButton shareButton--email tpt_socialShareIcon" aria-label="Share with a friend via e-mail" role="link" href="mailto:?subject=Job">Email</a>
      <a id="shareButton--facebook-213988" class="shareButton shareButton--facebook" aria-label="Share on Facebook" role="link" href="#">Facebook</a></div></main>
      <footer><a href="https://www.linkedin.com/company/electronic-arts" aria-label="Linkedin"></a></footer>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply' });
    let applied = 0;
    document.getElementById('apply')!.addEventListener('click', (e) => (e.preventDefault(), applied++));
    expect((await pageAct(document, { act: 'apply' })).done).toBe(true);
    expect(applied).toBe(1);
  });

  it('IBM: the same with "Apply now" (its share list: Email, X, LinkedIn)', () => {
    document.body.innerHTML = `<header><a class="menu__link" href="/en_US/careers/Login" role="menuitem">Login</a></header>
      <main><h1>Staff Product Manager</h1>
      <a id="shareButton--email-134051" class="shareButton shareButton--email" aria-label="Share with a friend via e-mail" role="link" href="#">Email</a>
      <a id="shareButton--twitter-134051" class="shareButton shareButton--twitter" aria-label="Share on X" role="link" href="#">X</a>
      <a id="shareButton--linkedin-134051" class="shareButton shareButton--linkedin" aria-label="Share on LinkedIn" role="link" href="#">LinkedIn</a>
      <a class="button button--primary" href="/en_US/careers/Login?jobId=133996" data-tracking="apply-now-cta">Apply now</a></main>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply now' });
  });

  it('a real sign-in choice page (Google, LinkedIn, email) is still one', () => {
    document.body.innerHTML = `<main><h1>Sign in to apply</h1><button>Continue with Google</button><button>Continue with LinkedIn</button><button id="mail">Continue with email</button></main>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'choose_login', label: 'Continue with email' });
  });
});

describe('V5-148 "are you human" checks: only what is on screen counts (jobdiva), Cloudflare\'s is told apart', () => {
  /** jobdiva's page: its dialog with Cloudflare's box inside, in a 0 x 0 box (hidden) or shown. */
  const jobdiva = (shown: boolean, token = '') => {
    history.replaceState(null, '', '/portal/?a=z1jd#/jobs/29445623');
    document.body.innerHTML = `<div id="jobdivaheader"><img id="logo" alt="Mitchell Martin"></div>
      <div id="root"><div data-reactroot="" class="container-fluid h-100">
        <div id="holder" style="${shown ? 'position: fixed; inset: 0px;' : 'position: absolute; width: 0px; height: 0px; overflow: hidden;'}">
          <div role="dialog" aria-modal="true" aria-label="Security check" style="width: 100%; max-width: 400px; margin: auto;">
            <h2>Quick security check</h2><p>Please confirm you're human to continue. This only takes a moment.</p>
            <div style="display: flex; min-height: 65px;"><div id="cfbox" style="margin: 0px auto; width: 100%;"><div><div></div>
              <input type="hidden" name="cf-turnstile-response" id="cf-chl-widget-hv9fu_response" value="${token}"></div></div></div></div></div>
        <nav><a href="#">Create Job Alert</a><a href="#">Search Jobs</a><a href="#">Sign In</a><a href="#">Register With Us</a></nav>
        <main><h3>Engineer</h3><p># 26-26001 $56-$66 per hour Charlotte, NC, United States Onsite IT-Contract</p><button id="apply">Apply Now</button></main></div></div>`;
  };

  it('the dialog waiting in its 0 x 0 box: the job page as it is (Apply Now), no CAPTCHA page', () => {
    jobdiva(false);
    expect(clippedAway(document.querySelector('h2')!)).toBe(true);
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply Now' });
    jobdiva(false, `1.${'x'.repeat(790)}`); // (and with Cloudflare's answer already in it)
    expect(classifyPage(document).kind).toBe('job');
  });

  it('the dialog on screen: a CAPTCHA page, Cloudflare\'s', () => {
    jobdiva(true);
    expect(clippedAway(document.querySelector('h2')!)).toBe(false);
    expect(classifyPage(document)).toMatchObject({ kind: 'captcha', cloudflare: true });
  });

  it('Cloudflare\'s full-page check ("Verifying you are human…", "Performance & security by Cloudflare") is Cloudflare\'s', () => {
    document.title = 'Just a moment...';
    document.body.innerHTML = `<div class="main-wrapper"><h1>www.example.com</h1><p>Verifying you are human. This may take a few seconds.</p>
      <p>www.example.com needs to review the security of your connection before proceeding.</p><div>Ray ID: 8f1 · Performance &amp; security by Cloudflare</div></div>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'captcha', cloudflare: true });
  });

  it('Cloudflare\'s box on a sign-in page: still the sign-in page, its box noted as Cloudflare\'s; solved = no box', () => {
    document.body.innerHTML = `<h1>Sign in</h1><form><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password">
      <div class="cf-turnstile" id="box"><input type="hidden" name="cf-turnstile-response" value=""></div><button>Sign in</button></form>`;
    rect(document.getElementById('box')!, 300, 65);
    expect(classifyPage(document)).toMatchObject({ kind: 'signin', captchaBox: true, cloudflare: true });
    (document.querySelector('[name="cf-turnstile-response"]') as HTMLInputElement).value = `0.${'y'.repeat(300)}`;
    const solved = classifyPage(document);
    expect(solved.kind).toBe('signin');
    expect(solved.captchaBox).toBeUndefined();
  });

  it('a page with nothing but an unsolved box is a CAPTCHA page; the invisible reCAPTCHA badge is no box', () => {
    document.body.innerHTML = `<main><h1>Apply</h1><div id="box"><input type="hidden" name="cf-turnstile-response" value=""></div></main>`;
    rect(document.getElementById('box')!, 300, 65);
    expect(classifyPage(document)).toMatchObject({ kind: 'captcha', cloudflare: true });
    document.body.innerHTML = `<main><h1>Engineer</h1><button>Apply now</button><div class="grecaptcha-badge"><iframe id="badge"></iframe></div>
      <textarea name="g-recaptcha-response" style="display:none"></textarea></main>`;
    const badge = document.getElementById('badge') as HTMLIFrameElement;
    Object.defineProperty(badge, 'src', { value: 'https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Le&size=invisible', configurable: true });
    rect(badge, 256, 60);
    expect(classifyPage(document)).toMatchObject({ kind: 'job' });
    // (a reCAPTCHA box a person ticks is one)
    Object.defineProperty(badge, 'src', { value: 'https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Le&size=normal', configurable: true });
    rect(badge, 304, 78);
    expect(classifyPage(document)).toMatchObject({ kind: 'captcha' });
  });
});

describe('V5-151 jobdiva "Register with Us": its "Start with my resume" card is pressed (no "Could not find the application form")', () => {
  /** jobdiva's register page as saved at 19:07: a plain div card, no button role; the security check hidden. */
  const register = (onCard: () => void) => {
    history.replaceState(null, '', '/portal/?a=5cjd#/signup?jobid=33323633&jobno=26-17985&jobtitle=Project+Manager');
    document.body.innerHTML = `<div id="root"><div data-reactroot="" class="container-fluid h-100">
        <div style="position: absolute; width: 0px; height: 0px; overflow: hidden;"><div role="dialog" aria-label="Security check">
          <h2>Quick security check</h2><p>Please confirm you're human to continue. This only takes a moment.</p>
          <input type="hidden" name="cf-turnstile-response" value=""></div></div>
        <nav><a href="#">Create Job Alert</a><a href="#">Search Jobs</a><a href="#">Sign In</a><a href="#">Register With Us</a></nav>
        <div>Applying to <a href="#/jobs/33323633">Job #26-17985</a></div>
        <div class="col-12 px-0 jd-reg-title"><h2>Register with Us</h2></div>
        <div class="col-12 px-0"><h4>Powerful job match functions, easy one-click applications, and your saved resumes all in one place.</h4></div>
        <div class="col-12 px-0 d-flex flex-column gap-16"><div class="jd-actioncard jd-reg-introcard" id="card"><svg></svg>
          <div><div>Start with my resume</div><div>Have a resume already? We'll scan it to pre-fill many of the fields in the next steps, speeding up registration.</div></div></div></div>
      </div></div>`;
    document.getElementById('card')!.addEventListener('click', onCard);
  };

  it('the page is a "how do you want to apply?" choice, and pressing it reaches the card', async () => {
    let pressed = 0;
    register(() => pressed++);
    expect(classifyPage(document)).toMatchObject({ kind: 'choose_method', label: 'Start with my resume' });
    const r = await pageAct(document, { act: 'manual' });
    expect(r).toEqual({ done: true, label: 'Start with my resume' });
    expect(pressed).toBeGreaterThan(0);
  });

  it('only on a page without boxes: words like it on a form, or a long paragraph, are no choice', () => {
    document.body.innerHTML = `<form><h2>Upload a Resume</h2><label for="f">Upload Your Resume *</label><input type="file" id="f">
      <p>Start with my resume</p><label for="n">First name</label><input id="n"><label for="l">Last name</label><input id="l"><button>Next</button></form>`;
    expect(classifyPage(document).kind).toBe('form');
    document.body.innerHTML = `<main><h1>Careers</h1><p>Start with my resume and a cover letter, then we will call you back within a week.</p></main>`;
    expect(classifyPage(document).kind).not.toBe('choose_method');
  });
});
