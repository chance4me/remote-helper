// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { closeStages, groupFor, isDone, newJob, openTabCount, rerun, statusLine, type BidRun } from '../src/bid/plan';
import { findSubmitButton, pageAct, pageErrors, submitForm, submitState } from '../src/autofill/page-kind';
import { nextScore } from '../src/autofill/content';

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = '';
  history.replaceState(null, '', '/jobs/123/apply');
});

const FORM = `<form onsubmit="return false">
  <label>First name <input name="first" value="Jane"></label><label>Last name <input name="last" value="Doe"></label>
  <label>Email <input type="email" name="email" value="jane@outlook.com"></label>
  <button type="button">Upload resume</button><button type="button">Save as draft</button>
  <button type="submit" id="go" class="btn-primary">Submit application</button></form>`;

describe('V5-70 Submit button: found, pressed once', () => {
  it('the form\'s own Submit (not upload / draft / LinkedIn / newsletter / code buttons)', () => {
    document.body.innerHTML = `<header><nav><button>Submit a referral</button></nav></header>${FORM}
      <button>Apply with LinkedIn</button><button>Subscribe to job alerts</button><button>Submit code</button>`;
    expect(findSubmitButton(document)).toMatchObject({ label: 'Submit application' });
    document.body.innerHTML = `<form><input name="a"><button type="button">Next</button></form>`;
    expect(findSubmitButton(document)).toBeNull();
  });

  it('Workday: the footer button only when it says Submit', () => {
    document.body.innerHTML = `<button data-automation-id="pageFooterNextButton">Save and Continue</button>`;
    expect(findSubmitButton(document)).toBeNull();
    document.body.innerHTML = `<button data-automation-id="pageFooterNextButton">Submit</button>`;
    expect(findSubmitButton(document)).toMatchObject({ label: 'Submit' });
  });

  it('"Next" never treats Submit as a next step', () => {
    expect(nextScore('Submit application')).toBe(0);
    expect(nextScore('Continue')).toBeGreaterThan(0);
  });

  it('one click on Submit', async () => {
    document.body.innerHTML = FORM;
    let clicks = 0;
    document.getElementById('go')!.addEventListener('click', () => clicks++);
    const r = await submitForm(document);
    expect(r).toMatchObject({ clicked: true, label: 'Submit application' });
    expect(clicks).toBe(1);
  });
});

describe('V5-71 after Submit: did it go through?', () => {
  it('a thank-you page = confirmed (with the site\'s words)', () => {
    document.body.innerHTML = `<h1>Thank you for applying!</h1><p>Your application to Acme was received. We will be in touch.</p>`;
    const st = submitState(document);
    expect(st.kind).toBe('confirmed');
    expect(st.text).toMatch(/Thank you for applying/);
  });

  it('a "submitted" toast (role=alert) is not an error; the form still there is not confirmed', () => {
    document.body.innerHTML = `<div role="alert">Your application has been submitted.</div><p>Candidate home</p>`;
    expect(pageErrors(document)).toBe('');
    expect(submitState(document).kind).toBe('confirmed');
    // the intro of the form talks about "application submitted", the Submit button is still there
    document.body.innerHTML = `<p>After your application submitted, we review it.</p>${FORM}`;
    expect(submitState(document).kind).toBe('form');
  });

  it('Greenhouse: 8 security-code boxes under the form = code (8 characters)', () => {
    document.body.innerHTML = `${FORM}<div class="security-code"><p>A security code was sent to jane@outlook.com. Enter the 8-character code to submit your application.</p>
      <div>${Array.from({ length: 8 }, (_, i) => `<input id="security-input-${i}" aria-label="Security code character ${i + 1}">`).join('')}</div></div>`;
    expect(submitState(document)).toMatchObject({ kind: 'code', codeLength: 8 });
  });

  it('the code typed into the boxes, then the form\'s Submit pressed (no Verify button)', async () => {
    document.body.innerHTML = `${FORM}<div><p>Enter the 8-character security code we emailed you.</p>
      <div>${Array.from({ length: 8 }, (_, i) => `<input id="security-input-${i}" maxlength="1" aria-label="Security code character ${i + 1}">`).join('')}</div></div>`;
    let clicks = 0;
    document.getElementById('go')!.addEventListener('click', () => clicks++);
    const r = await pageAct(document, { act: 'code', code: 'XkPqRmTz', submit: true });
    expect(r.done).toBe(true);
    expect(Array.from(document.querySelectorAll<HTMLInputElement>('[id^="security-input"]')).map((i) => i.value).join('')).toBe('XkPqRmTz');
    expect(clicks).toBe(1);
  });

  it('the site\'s errors, a CAPTCHA, a "check your email" page', () => {
    document.body.innerHTML = `${FORM}<div class="field-error">Phone is required</div>`;
    expect(submitState(document)).toMatchObject({ kind: 'errors', text: 'Phone is required' });
    document.body.innerHTML = `<h2>Almost done</h2><p>Check your email: we sent a link to confirm your application.</p>`;
    expect(submitState(document).kind).toBe('email');
  });
});

describe('V5-72 the submitted state in the line', () => {
  const run = (): BidRun => ({ id: 'r', profileId: 'p', profileName: 'Jane', email: 'j@o.com', createdAt: 0, status: 'done', message: '', groups: {}, jobs: [] });

  it('applied: finished, its own green tab group, not counted against the tab limit; Submit step done', () => {
    const j = newJob({ jobId: 'a', title: 'Engineer', company: 'Acme', url: 'https://x' }, 0);
    j.stages = { resume: 'done', apply: 'done', fill: 'done', check: 'done', submit: 'now' };
    j.stage = 'submit';
    closeStages(j, 'applied');
    expect(j.stages).toMatchObject({ submit: 'done', account: 'skipped', email: 'skipped' });
    j.state = 'applied';
    j.tabId = 5;
    expect(isDone('applied')).toBe(true);
    expect(groupFor('applied')).toBe('applied');
    const r = run();
    r.jobs.push(j);
    expect(openTabCount(r)).toBe(0);
    expect(statusLine(r, 0)?.text).toBe('Auto bid done: 1 submitted, 0 ready to submit, 0 need you, 0 skipped.');
  });

  it('ready leaves Submit open; added again forgets the old Submit', () => {
    const j = newJob({ jobId: 'a', title: 'E', company: 'A', url: 'https://x', readyResumeId: 'f' }, 0);
    j.stages = { resume: 'done', fill: 'done', check: 'now' };
    j.stage = 'check';
    closeStages(j, 'ready');
    expect(j.stages.submit).toBeUndefined();
    j.state = 'applied';
    j.submittedAt = 5;
    rerun(j);
    expect(j.submittedAt).toBeUndefined();
    expect(j.state).toBe('queued');
  });
});
