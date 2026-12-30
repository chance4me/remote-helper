// @vitest-environment happy-dom
/**
 * The Auto bid log of 2026-12-29: 7 of 18 jobs stopped with "Could not find the application form on this page
 * (…): no form fields and no Apply button" — the line said the page's title and nothing else, so nothing could be
 * fixed without opening the job again. Three things are checked here:
 *  1. such a page now says what it showed (its headings and buttons) in PageInfo.shown;
 *  2. an Apply button with decoration around its words ("Apply Now »", "Apply (opens in a new window)") is an Apply
 *     button (APPLY_RE matches the whole label, so it was not one before);
 *  3. a page that IS a privacy / consent notice (Cognizant's careers site: the job page never came, only "Privacy
 *     Notice") has its accept button taken, as a cookie banner's is.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage, pageAct, plainLabel } from '../src/autofill/page-kind';

/** Enough words that the page is not read as "still being drawn" (stillLoading: under 80 letters = loading). */
const WORDS = '<p>' + 'We are hiring an engineer to build and run our data platform in a small, friendly team. '.repeat(3) + '</p>';

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
});

describe('a page with no form and no Apply button says what it showed', () => {
  it('its headings and buttons are in PageInfo.shown', () => {
    document.title = 'Applied AI Engineer | Career Opportunities';
    document.body.innerHTML = `<h1>Applied AI Engineer</h1><h2>Job Details</h2>${WORDS}
      <button>Share this job</button><a href="/jobs">Back to search</a><button>Sign In</button>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('unknown');
    expect(info.shown).toEqual({ headings: ['Applied AI Engineer', 'Job Details'], buttons: ['Share this job', 'Back to search', 'Sign In'] });
  });

  it('a page with nothing to click says so', () => {
    document.title = 'Apply | Dayforce Jobs';
    document.body.innerHTML = `<h1>Apply</h1>${WORDS}`;
    expect(classifyPage(document).shown).toEqual({ headings: ['Apply'], buttons: [] });
  });

  it('a page that is read as something else carries no such list', () => {
    document.body.innerHTML = `<h1>Senior Engineer</h1>${WORDS}<button>Apply now</button>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('job');
    expect(info.shown).toBeUndefined();
  });
});

describe('an Apply button with decoration around its words', () => {
  it.each([['Apply Now »'], ['Apply »'], ['Apply now →'], ['Apply!'], ['Apply for this job ›'], ['Apply (opens in a new window)'], ['• Apply Now']])(
    '"%s" is an Apply button',
    (label) => {
      document.body.innerHTML = `<h1>Integration Solutions Engineer</h1>${WORDS}<button>${label}</button>`;
      expect(classifyPage(document)).toMatchObject({ kind: 'job', label });
    }
  );

  it('plainLabel keeps the words themselves', () => {
    expect(plainLabel('Apply Now »')).toBe('Apply Now');
    expect(plainLabel('Apply (opens in a new tab)')).toBe('Apply');
    expect(plainLabel('Sign in')).toBe('Sign in');
  });

  it('a button of another site is still not one ("Easy Apply »" on a job board)', () => {
    document.body.innerHTML = `<h1>Engineer</h1>${WORDS}<button>Easy Apply »</button>`;
    expect(classifyPage(document).kind).toBe('unknown');
  });
});

describe('a page that is a privacy notice', () => {
  it('its accept button is taken, and pressing it clicks that button', async () => {
    document.title = 'Privacy Notice';
    document.body.innerHTML = `<h1>Privacy Notice</h1>${WORDS}
      <button id="ok">I Accept</button><a href="/privacy">Read more</a>`;
    const info = classifyPage(document);
    expect(info.cookieBanner).toBe(true);
    let clicked = '';
    document.getElementById('ok')!.addEventListener('click', () => (clicked = 'I Accept'));
    expect(await pageAct(document, { act: 'cookies' })).toMatchObject({ done: true });
    expect(clicked).toBe('I Accept');
  });

  it('"Continue" on such a page is its accept button too', () => {
    document.title = 'Candidate Privacy Statement';
    document.body.innerHTML = `<h1>Candidate Privacy Statement</h1>${WORDS}<button>Continue</button>`;
    expect(classifyPage(document).cookieBanner).toBe(true);
  });

  it('an ordinary page with a "Continue" button is no notice', () => {
    document.title = 'Integration Solutions Engineer';
    document.body.innerHTML = `<h1>Integration Solutions Engineer</h1>${WORDS}<button>Continue</button>`;
    expect(classifyPage(document).cookieBanner).toBe(false);
  });

  it('a form page is never one (its own Continue is not an accept button)', () => {
    document.title = 'Privacy Notice';
    document.body.innerHTML = `<h1>Privacy Notice</h1>${WORDS}<label>First name <input name="first"></label>
      <label>Last name <input name="last"></label><label>Email <input type="email" name="email"></label><button>Continue</button>`;
    expect(classifyPage(document).cookieBanner).toBe(false);
  });
});

/**
 * UKG's job board (recruiting2.ultipro.com, 2026-12-29) draws its buttons with the Ignite design system: the real
 * <button> sits in a shadow root and the words stay outside it, in the page. The inner button — the one the engine
 * finds and clicks — has no text at all, so "Apply now" was no Apply button and the job ended as "no form fields
 * and no Apply button".
 */
describe('a design system button (its words outside its shadow root)', () => {
  /** `<ignite-button>Apply now</ignite-button>` with the real button in a shadow root, as Ignite draws it. */
  const igniteButton = (label: string, mode: 'open' | 'closed' = 'open') => {
    const host = document.createElement('ignite-button');
    host.textContent = label;
    const root = host.attachShadow({ mode });
    root.innerHTML = '<button part="button"><slot></slot></button>';
    return { host, inner: () => root.querySelector('button')! };
  };

  it('its words name it, and the page is a job page', () => {
    document.title = 'Financial Systems Solutions Architect';
    document.body.innerHTML = `<h1>Financial Systems Solutions Architect</h1><h2>Job Details</h2>${WORDS}`;
    document.body.append(igniteButton('Apply now').host);
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply now' });
  });

  it('pressing Apply clicks the real button inside it', async () => {
    document.body.innerHTML = `<h1>Financial Systems Solutions Architect</h1>${WORDS}`;
    const b = igniteButton('Apply now');
    document.body.append(b.host);
    let clicked = 0;
    b.inner().addEventListener('click', () => (clicked += 1));
    expect(await pageAct(document, { act: 'apply' })).toMatchObject({ done: true, label: 'Apply now' });
    expect(clicked).toBe(1);
  });

  it('with a closed shadow root the tag itself is the button', async () => {
    document.body.innerHTML = `<h1>Financial Systems Solutions Architect</h1>${WORDS}`;
    const b = igniteButton('Apply now', 'closed');
    document.body.append(b.host);
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply now' });
    let clicked = 0;
    b.host.addEventListener('click', () => (clicked += 1));
    expect(await pageAct(document, { act: 'apply' })).toMatchObject({ done: true });
    expect(clicked).toBe(1);
  });

  it('its "Sign up" link is found on the sign-in page it leads to', async () => {
    document.title = 'Welcome, come on in!';
    document.body.innerHTML = `<h1>Welcome, come on in!</h1>${WORDS}
      <label>Email address <input type="email" name="email"></label>
      <label>Password <input type="password" name="password"></label>`;
    const signIn = igniteButton('Sign in');
    const signUp = igniteButton("Don't have an account? Sign up");
    document.body.append(signIn.host, signUp.host);
    expect(classifyPage(document).kind).toBe('signin');
    let went = 0;
    signUp.inner().addEventListener('click', () => (went += 1));
    expect(await pageAct(document, { act: 'to-signup' })).toMatchObject({ done: true });
    expect(went).toBe(1);
  });
});

describe('a button whose icon carries its own name as text', () => {
  it('"badge Apply now" (a font icon in the button) is an Apply button', () => {
    document.body.innerHTML = `<h1>Financial Systems Solutions Architect</h1>${WORDS}
      <button><span class="material-icons">badge</span> Apply now</button>`;
    expect(classifyPage(document).kind).toBe('job');
  });

  it('an icon marked aria-hidden counts the same', () => {
    document.body.innerHTML = `<h1>Engineer</h1>${WORDS}<button><span aria-hidden="true">arrow_forward</span> Apply</button>`;
    expect(classifyPage(document).kind).toBe('job');
  });

  it('dropping the icon makes no other button an Apply button', () => {
    document.body.innerHTML = `<h1>Engineer</h1>${WORDS}<button><span class="material-icons">bookmark</span> Save job</button>
      <button><span class="material-icons">send</span> Easy Apply</button>`;
    expect(classifyPage(document).kind).toBe('unknown');
  });
});
