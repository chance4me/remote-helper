// @vitest-environment happy-dom
/**
 * V5-138: a form with a CAPTCHA (Opti9 on applytojob / JazzHR, 2026-12-07: "I'm not a robot" already ticked, the job
 * stopped anyway). The user's decision: a captcha helper extension may solve it, so the runner waits up to a minute,
 * presses Submit ONCE, and stops at any error or CAPTCHA after that. A solved CAPTCHA (its answer box filled) no longer
 * counts as "captcha": the page is read as usual (form / errors / thank you), with `captcha: true` (press once only).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { captchaSolved, submitState } from '../src/autofill/page-kind';

beforeEach(() => {
  document.body.innerHTML = '';
  history.replaceState(null, '', '/apply/pdDOF9yKYu/Network-Engineer-III');
});

/** JazzHR-like form with a reCAPTCHA v2 box (the anchor frame drawn 304 x 78). */
function form(opts: { token?: string; answerBox?: boolean; error?: string } = {}) {
  document.body.innerHTML = `<form onsubmit="return false">
    <label>First name <input name="first" value="Brian"></label><label>Last name <input name="last" value="Rogers"></label>
    <label>Email <input type="email" name="email" value="b@outlook.com"></label>
    <label>Will you now or in the future require sponsorship? <select name="sp"><option>Yes</option><option selected>No</option></select></label>
    <div class="g-recaptcha"><div><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=abc&size=normal"></iframe></div>
      ${opts.answerBox === false ? '' : `<textarea id="g-recaptcha-response" name="g-recaptcha-response" class="g-recaptcha-response" style="display:none">${opts.token ?? ''}</textarea>`}</div>
    ${opts.error ? `<div class="alert alert-danger" role="alert">${opts.error}</div>` : ''}
    <button type="submit" class="btn-primary">Submit Application</button></form>`;
  const frame = document.querySelector('iframe')!;
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 304, bottom: 78, width: 304, height: 78, toJSON: () => ({}) }) as DOMRect;
}

const TOKEN = '03AFcWeA5' + 'x'.repeat(300);

describe('V5-138 CAPTCHA on the form: solved or not', () => {
  it('not solved yet: captcha (the runner waits up to 1 min, then presses Submit once)', () => {
    form();
    expect(captchaSolved(document)).toBe(false);
    expect(submitState(document)).toMatchObject({ kind: 'captcha', captcha: true, submitThere: true });
  });

  it('solved (by a captcha helper or by hand): read as a normal form, marked captcha (pressed once only)', () => {
    form({ token: TOKEN });
    expect(captchaSolved(document)).toBe(true);
    expect(submitState(document)).toMatchObject({ kind: 'form', captcha: true, submitThere: true });
  });

  it('solved, and the site shows an error after Submit: errors (the runner stops there)', () => {
    form({ token: TOKEN, error: 'Please correct the errors below: Phone is required.' });
    expect(submitState(document)).toMatchObject({ kind: 'errors', captcha: true });
  });

  it('the site reset the CAPTCHA with a message: captcha, with its words', () => {
    form({ error: 'Please complete the Human Check.' });
    expect(submitState(document)).toMatchObject({ kind: 'captcha', text: 'Please complete the Human Check.' });
  });

  it('no answer box to read (another kind of CAPTCHA): cannot tell, counts as not solved', () => {
    form({ answerBox: false });
    expect(captchaSolved(document)).toBeNull();
    expect(submitState(document).kind).toBe('captcha');
  });

  it('no CAPTCHA at all: no captcha mark', () => {
    document.body.innerHTML = `<form><label>Email <input name="e" value="b@outlook.com"></label><label>Name <input name="n" value="Brian"></label><button type="submit">Submit</button></form>`;
    const st = submitState(document);
    expect(st.kind).toBe('form');
    expect(st.captcha).toBeUndefined();
    expect(captchaSolved(document)).toBeNull();
  });
});
