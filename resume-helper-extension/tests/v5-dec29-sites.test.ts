// @vitest-environment happy-dom
/**
 * Site by site (2026-12-29), from the Auto bid run's own pages:
 *  - Taleo (cognizant.taleo.net): the Privacy Notice page in front of the form ("I Confirm"), and its
 *    "New User Registration" form (User Name + Password + Re-enter Password + Email + Re-enter Email, with the
 *    password rules printed above it).
 *  - Greenhouse embedded in a company page (entrupy.com/careers/apply?gh_jid=…): the form lives in an iframe the
 *    page's own script adds later — see injectNewFrames in src/autofill/service.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage, pageAct, passwordProblem, userNameFor } from '../src/autofill/page-kind';

const WORDS = '<p>' + 'Please read this notice about the collection and use of your personal information. '.repeat(3) + '</p>';

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
});

/** Taleo's Privacy Notice page: a language select, the notice, "I Confirm" and "Back to Home". */
const taleoNotice = () => {
  document.title = 'Privacy Notice';
  document.body.innerHTML = `<a href="/signin">Sign In</a><button>Printable Format</button>
    <h1>Privacy Notice</h1>
    <label>Select a language <select><option>English</option></select></label>
    ${WORDS}
    <button id="confirm">I Confirm</button><button>Back to Home</button>`;
};

describe('Taleo: the Privacy Notice in front of the application form', () => {
  it('its "I Confirm" is the accept button, and the cookies step presses it', async () => {
    taleoNotice();
    expect(classifyPage(document).cookieBanner).toBe(true);
    let clicked = 0;
    document.getElementById('confirm')!.addEventListener('click', () => (clicked += 1));
    expect(await pageAct(document, { act: 'cookies' })).toMatchObject({ done: true, label: 'I Confirm' });
    expect(clicked).toBe(1);
  });

  it('neither "Back to Home" nor "Sign In" is taken for it', async () => {
    taleoNotice();
    let wrong = 0;
    for (const b of Array.from(document.querySelectorAll('button, a'))) {
      if (b.id !== 'confirm') b.addEventListener('click', () => (wrong += 1));
    }
    await pageAct(document, { act: 'cookies' });
    expect(wrong).toBe(0);
  });
});

/** Taleo's "New User Registration": the user name is its own box, and the email is asked for twice. */
const taleoRegister = (notice = '') => {
  document.title = 'New User Registration';
  document.body.innerHTML = `${notice ? `<div role="alert">${notice}</div>` : ''}
    <h1>New User Registration</h1>
    <p>Password Tips</p>
    <p>Passwords must be at least 6 characters, no more than 32 characters and must contain 1 letter and no more than
       2 identical consecutive characters. (Example: Oneword123) Password cannot contain the username.</p>
    <label>User Name <input type="text" id="username" name="userName"></label>
    <label>Password <input type="password" id="pw1" name="password"></label>
    <label>Re-enter Password <input type="password" id="pw2" name="passwordConfirm"></label>
    <label>Email Address <input type="text" id="mail1" name="email"></label>
    <label>Re-enter Email Address <input type="text" id="mail2" name="emailConfirm"></label>
    <button id="register">Register</button><button>Cancel</button>`;
  document.getElementById('register')!.addEventListener('click', () => (document.body.innerHTML = '<p>Thank you for registering.</p>'));
};
const valueOf = (id: string) => (document.getElementById(id) as HTMLInputElement).value;

describe('Taleo: New User Registration', () => {
  it('is read as a sign-up page', () => {
    taleoRegister();
    expect(classifyPage(document).kind).toBe('signup');
  });

  it('"Register" is pressed once the form is filled', async () => {
    taleoRegister();
    expect(await pageAct(document, { act: 'signup', email: 'brian.rogers.722@outlook.com', password: 'Oneword123' })).toMatchObject({
      done: true,
      label: 'Register'
    });
  });

  it('every box is filled: the user name, BOTH email boxes and both passwords', async () => {
    taleoRegister();
    // the real Register click replaces the page: a button that does nothing instead, so the boxes can be read
    document.getElementById('register')!.replaceWith(Object.assign(document.createElement('button'), { id: 'register', textContent: 'Register' }));
    await pageAct(document, { act: 'signup', email: 'brian.rogers.722@outlook.com', password: 'Oneword123' });
    expect(valueOf('username')).toBe('brian.rogers.722');
    expect(valueOf('mail1')).toBe('brian.rogers.722@outlook.com');
    expect(valueOf('mail2')).toBe('brian.rogers.722@outlook.com');
    expect(valueOf('pw1')).toBe('Oneword123');
    expect(valueOf('pw2')).toBe('Oneword123');
  }, 15_000); // the dead button is pressed every way before it gives up

  it('"already used by a candidate" says the account exists (so the run signs in instead)', () => {
    taleoRegister('The following email address is already used by a candidate included in the database: brian.rogers.722@outlook.com.');
    expect(classifyPage(document).accountError).toBe('exists');
  });

  it('a password the printed rules refuse is not sent: the job line says which rule', async () => {
    taleoRegister();
    const r = await pageAct(document, { act: 'signup', email: 'brian.rogers.722@outlook.com', password: 'aaaa' });
    expect(r.done).toBe(false);
    expect(r.error).toMatch(/shorter than 6 characters/);
    expect(r.error).toMatch(/job-site password on the dashboard profile page/);
    expect(r.error).toMatch(/The site says: "Passwords must be at least 6 characters/);
    expect(valueOf('pw1')).toBe(''); // nothing was typed, nothing was sent
  });
});

describe('the rules a sign-up page prints', () => {
  const RULES =
    'Passwords must be at least 6 characters, no more than 32 characters and must contain 1 letter and no more than 2 identical consecutive characters. Password cannot contain the username.';

  it.each([
    ['Oneword123', null],
    ['abc12', 'it is shorter than 6 characters'],
    ['1234567890', 'it has no letter in it'],
    ['Onewwword123', 'it has more than 2 identical characters in a row'],
    ['x'.repeat(40), 'it is longer than 32 characters']
  ])('%s', (password, problem) => {
    expect(passwordProblem(RULES, password, 'brian.rogers.722')).toBe(problem);
  });

  it('a password that holds the user name is refused when the page says so', () => {
    expect(passwordProblem(RULES, 'Brian.rogers.722!x', 'brian.rogers.722')).toMatch(/contains the user name/);
    expect(passwordProblem(RULES, 'Brian.rogers.722!x', '')).toBe(null); // no user name box on this form
  });

  it('a page that prints no rules refuses nothing', () => {
    expect(passwordProblem('Create your account to apply.', 'ab', 'brian')).toBe(null);
  });

  it('the user name comes from the email, without the characters Taleo refuses', () => {
    expect(userNameFor('brian.rogers.722@outlook.com')).toBe('brian.rogers.722');
    expect(userNameFor('a b(c)@x.com')).toBe('abc');
  });
});

/**
 * entrupy.com/careers/apply?gh_jid=… (2026-12-29): the Greenhouse form is in an iframe the company page's own
 * script adds after the page itself loaded, so the page script never went into it and the whole application was
 * invisible ("no form fields and no Apply button", with the company menu as the page's buttons).
 */
describe('a form in an iframe the page added later', () => {
  it('such a frame gets the page script; the ones that already have it are left alone', async () => {
    const { framesToInject } = await import('../src/autofill/service');
    const all = [
      { frameId: 0, url: 'https://entrupy.com/careers/apply/?gh_jid=5295942007' },
      { frameId: 7, url: 'https://boards.greenhouse.io/embed/job_app?token=5295942007' },
      { frameId: 9, url: 'https://www.googletagmanager.com/ns.html' }
    ];
    expect(framesToInject(all, [0])).toEqual([7, 9]);
    expect(framesToInject(all, [0, 7, 9])).toEqual([]);
  });

  it('a frame the page drew itself (about:blank, srcdoc, a data: ad) takes no script', async () => {
    const { framesToInject } = await import('../src/autofill/service');
    const all = [
      { frameId: 0, url: 'https://entrupy.com/careers/apply/' },
      { frameId: 3, url: 'about:blank' },
      { frameId: 4, url: 'data:text/html,<b>ad</b>' },
      { frameId: 5, url: 'chrome-extension://abc/page.html' }
    ];
    expect(framesToInject(all, [0])).toEqual([]);
  });
});
