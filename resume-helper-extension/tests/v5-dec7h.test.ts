// @vitest-environment happy-dom
/**
 * V5-134: Workday (Campbell's, 2026-12-07) "Step 3: no "Next" or "Submit" button found" while "Save and Continue" was
 * on the page: the Field of Study / Skills search lists were left open, and while a list is open Workday puts
 * aria-hidden="true" on the whole page, so the button counted as hidden. Now open lists are closed first (Escape with
 * its old key number 27, which Workday's lists check), then the button is looked for.
 *
 * V5-135: Workday (Thomson Reuters) sign-in says "You need to reset your password due to an administrator request.
 * Click Forgot Password to continue.": a new kind of account message ('reset'), so the runner makes a new account at
 * once instead of trying the same sign-in again.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { findNextButton } from '../src/autofill/content';
import { classifyPage, closeStrayLists, openLists } from '../src/autofill/page-kind';
import { pressKey } from '../src/autofill/dom-util';

beforeEach(() => {
  document.body.innerHTML = '';
});

/** A Workday step with "Save and Continue", and a search list left open (the page behind it hidden). */
function coveredStep(closeOnKeyCodeOnly = true) {
  document.body.innerHTML = `<div id="root" aria-hidden="true"><div data-automation-id="applyFlowPage"><h2>My Experience</h2>
      <div data-automation-id="formField-fieldOfStudy"><label>Field of Study</label>
        <div data-uxi-widget-type="selectinput" aria-expanded="true"><input data-automation-id="searchBox" enterkeyhint="search" id="fos"></div></div>
      <div data-automation-id="pageFooter"><button data-automation-id="pageFooterBackButton">Back</button>
        <button data-automation-id="pageFooterNextButton">Save and Continue</button></div></div></div>
    <div data-automation-popup="true"><div data-automation-id="activeListContainer" role="listbox"><div role="option">Computer Science</div><div role="option">Computer Engineering</div></div></div>`;
  const close = () => {
    document.querySelector('[data-automation-id="activeListContainer"]')?.closest('[data-automation-popup]')?.remove();
    document.getElementById('root')!.removeAttribute('aria-hidden');
  };
  document.addEventListener(
    'keydown',
    (e) => {
      // Workday's lists look at the old key number, not e.key
      if (closeOnKeyCodeOnly ? e.keyCode === 27 : e.key === 'Escape') close();
    },
    true
  );
}

describe('V5-134 a list left open hides the page', () => {
  it('pressKey gives Escape its key number 27 (and Enter 13)', () => {
    const seen: number[] = [];
    document.addEventListener('keydown', (e) => seen.push(e.keyCode, e.which));
    pressKey(document.body, 'Escape');
    pressKey(document.body, 'Enter');
    expect(seen).toEqual([27, 27, 13, 13]);
  });

  it('while the list is open, the button counts as hidden (the old failure)', () => {
    coveredStep();
    expect(openLists(document).length).toBe(1);
    expect(findNextButton(document).el).toBeUndefined();
  });

  it('closeStrayLists closes it, then "Save and Continue" is found', async () => {
    coveredStep();
    expect(await closeStrayLists(document)).toBe(true);
    expect(openLists(document).length).toBe(0);
    expect(document.getElementById('root')!.hasAttribute('aria-hidden')).toBe(false);
    const next = findNextButton(document);
    expect(next.label).toMatch(/save and continue/i);
  });

  it('nothing open: nothing pressed, true at once', async () => {
    document.body.innerHTML = `<div id="root"><button data-automation-id="pageFooterNextButton">Save and Continue</button></div>`;
    let keys = 0;
    document.addEventListener('keydown', () => keys++);
    expect(await closeStrayLists(document)).toBe(true);
    expect(keys).toBe(0);
  });
});

/** Workday's sign-in page, with a message above the form. */
function signinPage(message: string) {
  document.body.innerHTML = `<div data-automation-id="signInContent"><h2>Sign In</h2>
    ${message ? `<div role="alert"><p>${message}</p></div>` : ''}
    <form data-automation-id="signInFormo">
      <div data-automation-id="formField-email"><label for="em">Email Address</label><input id="em" type="text" data-automation-id="email"></div>
      <div data-automation-id="formField-password"><label for="pw">Password</label><input id="pw" type="password" data-automation-id="password"></div>
      <button data-automation-id="forgotPasswordLink">Forgot your password?</button>
      <div role="button" data-automation-id="signInSubmitButton">Sign In</div>
    </form>
    <button data-automation-id="createAccountLink">Create Account</button></div>`;
}

describe('V5-135 "reset your password due to an administrator request"', () => {
  it('is its own account message: reset', () => {
    signinPage('You need to reset your password due to an administrator request. Click Forgot Password to continue.');
    const info = classifyPage(document);
    expect(info.kind).toBe('signin');
    expect(info.accountError).toBe('reset');
  });

  it('similar wordings', () => {
    for (const m of ['Your password has expired. Please reset it.', 'You must change your password before you continue.', 'Password reset required.']) {
      signinPage(m);
      expect(classifyPage(document).accountError, m).toBe('reset');
    }
  });

  it('a wrong password stays bad_login; no message stays nothing; Workday\'s hidden message list does not count', () => {
    signinPage('Wrong email address or password.');
    expect(classifyPage(document).accountError).toBe('bad_login');
    signinPage('');
    expect(classifyPage(document).accountError).toBeUndefined();
    const s = document.createElement('script');
    s.type = 'application/json';
    s.textContent = '{"WDRES.VPSAUTH.ForceReset":"You need to reset your password due to an administrator request."}';
    document.body.appendChild(s);
    expect(classifyPage(document).accountError).toBeUndefined();
  });
});
