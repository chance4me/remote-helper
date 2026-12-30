// @vitest-environment happy-dom
/**
 * V8-13 Oracle Cloud candidate experience (fa-*.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/…/apply/email).
 *
 * The log of 2026-12-30 (IHG "Manager, AI & Automation – Americas Commercial Delivery" and SAIC "ServiceNow
 * Developer", the same ending for both):
 *   Clicked "APPLY NOW."
 *   No application form or Apply button on this page yet: reloading it (1 of 2) … (2 of 2)
 *   Could not find the application form on this page (…): no form fields and no Apply button. The page shows
 *   headings: "Are You Still With Us?", "Work Summary", "Job application form"; buttons: "Skip to main content.",
 *   "Back to Job Details", "terms and conditions", "CANCEL", "NEXT".
 *
 * The page WAS the application: Oracle's first apply step is "Email Address *" + "I agree with the terms and
 * conditions *" + CANCEL / NEXT (markup below follows its own bundle: a plain `input.input-row__control`, a
 * visually hidden checkbox with its label, and the buttons inside `<footer class="apply-flow-pagination__buttons">`).
 * Two boxes were read — and a page needed THREE to count as a form, so the job stopped on it. The many fields
 * come on the next step.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage } from '../src/autofill/page-kind';
import { isConsentBox, ruleAnswer } from '../src/autofill/rules';
import { readFormSync } from '../src/autofill/reader';
import type { FormField } from 'resume-helper-shared';

const at = (href: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(href);

/** Oracle's apply/email step, as its own templates build it. */
function oracleEmailStep() {
  document.title = 'Manager, AI & Automation – Americas Commercial Delivery - IHG Career Careers';
  document.body.innerHTML = `
    <a class="oj-helper-hidden-accessible" href="#main">Skip to main content.</a>
    <div role="dialog" aria-hidden="true"><h2>Are You Still With Us?</h2></div>
    <main id="main">
      <h2>Work Summary</h2>
      <h1>Job application form</h1>
      <header class="apply-flow-dialog__header"><h2>You don't need to have an account</h2></header>
      <section class="apply-flow-dialog__content email-verification">
        <p class="apply-flow-dialog__text">Get started right away by simply using your email.</p>
        <div class="apply-flow-dialog__form">
          <div class="input-row input-row--text">
            <label for="primary-email" id="label-primary-email">Email Address <span>*</span></label>
            <div class="input-row__control-container">
              <input class="input-row__control" id="primary-email" name="primary-email" type="email" aria-labelledby="label-primary-email" required>
            </div>
            <div class="input-row__error">The Email Address field is required.</div>
          </div>
          <div class="input-row input-row--checkbox">
            <input type="checkbox" class="input-row__hidden-control" id="terms-agreement" required>
            <div class="input-row__control-container">
              <label class="apply-flow-input-checkbox" for="terms-agreement">
                <span class="apply-flow-input-checkbox__button"></span>
                I agree with the <a href="/terms" target="_blank">terms and conditions</a> <span>*</span>
              </label>
            </div>
          </div>
        </div>
      </section>
      <footer class="apply-flow-pagination__buttons">
        <button type="button"><span class="button__label">CANCEL</span></button>
        <button type="submit"><span class="button__label">NEXT</span></button>
      </footer>
      <a href="/job/172824">Back to Job Details</a>
    </main>`;
}

beforeEach(() => {
  document.body.innerHTML = '';
  at('https://fa-evax-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/172824/apply/email');
});

describe('V8-13 Oracle Cloud: the first apply step is a form, not a dead end', () => {
  it('its two boxes are read (the email and the terms tick box)', () => {
    oracleEmailStep();
    const labels = readFormSync(document).map((r) => r.field.label);
    expect(labels.some((l) => /email address/i.test(l))).toBe(true);
    expect(labels.some((l) => /terms and conditions/i.test(l))).toBe(true);
  });

  it('the page is a form (it used to be "no form fields and no Apply button")', () => {
    oracleEmailStep();
    const info = classifyPage(document);
    expect(info.kind).toBe('form');
    expect(info.fields).toBeGreaterThanOrEqual(2);
  });

  it('a page with one box and a Next button inside an apply flow counts too', () => {
    document.body.innerHTML = `<main><h1>Job application form</h1>
      <label for="e">Email Address *</label><input id="e" type="email" required>
      <button>Continue</button></main>`;
    expect(classifyPage(document).kind).toBe('form');
  });

  it('a page with a box or two and NO apply flow around it is still not a form', () => {
    at('https://www.example-corp.com/about');
    document.title = 'About us';
    document.body.innerHTML = `<main><h1>About us</h1>
      <p>Example Corp has built water heaters in the Midwest since 1946. Our people care about
      the craft, and our stores are open seven days a week across twelve states.</p>
      <label for="n">Newsletter email</label><input id="n" type="email">
      <button>Continue</button></main>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('unknown');
    // …and the job's line now says which boxes it did see, instead of "no form fields"
    expect(info.shown?.fields?.some((f) => /newsletter/i.test(f))).toBe(true);
  });

  it('a job page with an Apply button is still a job page (the new rule never takes it)', () => {
    at('https://fa-evax-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/172824');
    document.title = 'Manager, AI & Automation - IHG Career Careers';
    document.body.innerHTML = `<main><h1>Manager, AI &amp; Automation</h1>
      <label for="s">Search jobs</label><input id="s" type="search">
      <button>APPLY NOW</button><button>Continue</button></main>`;
    expect(classifyPage(document).kind).toBe('job');
  });
});

describe('V8-13 the required "I agree with the terms and conditions" box is ticked by rule', () => {
  const field = (o: Partial<FormField>): FormField => ({ id: 'f1', kind: 'checkbox', label: '', required: true, ...o }) as FormField;
  const ctx = { profile: { name: 'Pat', email: 'pat@outlook.com', fields: {} }, coverLetter: null };

  it('agreement boxes: ticked', () => {
    for (const l of [
      'I agree with the terms and conditions *',
      'I have read and accept the Privacy Policy',
      'I certify that the information given is true and complete',
      'I consent to the processing of my personal data'
    ]) {
      expect(ruleAnswer(field({ label: l }), ctx), l).toMatchObject({ status: 'ok', pick: ['on'] });
    }
  });

  it('marketing boxes and optional ones are left alone', () => {
    expect(isConsentBox('Send me job alerts by email')).toBe(false);
    expect(isConsentBox('I agree to receive marketing text messages')).toBe(false);
    // optional agreement: no rule, DeepSeek / the memory decide as before
    expect(ruleAnswer(field({ label: 'I agree with the terms and conditions', required: false }), ctx)).toBeNull();
  });
});
