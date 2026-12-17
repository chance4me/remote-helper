// @vitest-environment happy-dom
/**
 * V5-141 the site already had this application (2026-12-07): Auto bid pressed Submit on a Lever posting that this
 * profile had applied to two hours before (the same posting was saved twice, as "Basis Technologies" and "Basis").
 * Lever answered with its "already-received" page ("Your application was already submitted. … We received your
 * previous application on December 7, 2026"), and the job waited 90 s and stopped with "the site did not show a
 * thank you". That page, or the site's own "you have already applied" message after Submit, means the application
 * is in: Applied ✓. "If you have already applied, …" in a job's text never counts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { TEXT_ALREADY, classifyPage, submitState } from '../src/autofill/page-kind';

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
});

/** Lever's "already-received" page (as its snapshot shows it). */
function leverAlready() {
  history.replaceState(null, '', '/basis/37da5307-8ac1-4394-8590-eacbe6408c2e/already-received?ms=1796673483354');
  document.title = 'Application already received';
  document.body.innerHTML = `<div class="main-header"><a class="main-header-logo" href="https://jobs.lever.co/basis"><img alt="Basis logo"></a></div>
    <div class="section-wrapper"><div class="posting-headline"><h2>Sr Data Scientist</h2>
      <div class="posting-categories"><div>United States</div><div>Product – Data Science /</div><div>Full Time /</div><div>Remote</div></div></div></div>
    <div class="section-wrapper page-full-width"><div class="content">
      <div class="application-notice"><svg viewBox="0 0 16 16"><path d="M9 7H7V12H9V7Z"></path></svg><strong>Your application was already submitted.</strong></div>
      <p>Thank you for your continued interest in Basis Technologies!</p>
      <p> We received your previous application on <strong>December 7, 2026</strong>. If you haven't heard back from our team yet, please know that we'll be in touch if your background meets our hiring needs.</p>
      <p>If you would like to submit a new application for this job, you are welcome to do so <strong>12 months</strong> after your last application date.</p>
      <a href="https://jobs.lever.co/basis">Browse all open roles</a></div></div>`;
}

const FORM = `<form onsubmit="return false">
  <label>Full name <input name="name" value="Jane Doe"></label><label>Email <input type="email" name="email" value="jane@outlook.com"></label>
  <label>Phone <input name="phone" value="+1 555 000 1111"></label>
  <button type="submit" class="template-btn-submit">Submit application</button></form>`;

describe('V5-141 the site already had this application', () => {
  it("Lever's already-received page after Submit: confirmed, marked as already in, with the site's words", () => {
    leverAlready();
    const st = submitState(document);
    expect(st).toMatchObject({ kind: 'confirmed', already: true, submitThere: false });
    expect(st.text).toMatch(/Your application was already submitted\. Thank you for your continued interest in Basis Technologies!/);
  });

  it('the same page after YOU pressed Submit on an autofilled tab: the site thanked you (marked applied)', () => {
    leverAlready();
    expect(classifyPage(document).kind).toBe('submitted');
  });

  it("Lever's usual thank-you page: confirmed, not marked as already in", () => {
    history.replaceState(null, '', '/basis/37da5307-8ac1-4394-8590-eacbe6408c2e/thanks');
    document.body.innerHTML = `<div class="content"><h3>Application submitted!</h3><p>Thank you for applying. We will review your application.</p></div>`;
    const st = submitState(document);
    expect(st.kind).toBe('confirmed');
    expect(st.already).toBeUndefined();
  });

  it("the site's own message on the form after Submit (\"you have already applied\"): confirmed, already in", () => {
    history.replaceState(null, '', '/acme/jobs/123/apply');
    document.body.innerHTML = `${FORM}<div role="alert">It looks like you have already applied to this job.</div>`;
    expect(submitState(document)).toMatchObject({ kind: 'confirmed', already: true, submitThere: true });
  });

  it('"If you have already applied, …" on a form is no answer: the form stays a form', () => {
    history.replaceState(null, '', '/acme/jobs/123/apply');
    document.body.innerHTML = `<p>If you have already applied, you can check your status in your candidate home.</p>${FORM}`;
    const st = submitState(document);
    expect(st.kind).toBe('form');
    expect(st.already).toBeUndefined();
  });

  it('the words that count, and the ones that do not', () => {
    for (const yes of [
      'Your application was already submitted.',
      'Application already received',
      "You've already applied to this job.",
      'You have already submitted an application for this position.',
      'We received your previous application on December 7, 2026.',
      'Our records show you already applied for this role.',
      'We already have your application on file.'
    ]) {
      expect(TEXT_ALREADY.test(yes), yes).toBe(true);
    }
    for (const no of [
      'If you have already applied, you can check your status here.',
      "If you've already applied, there is no need to apply again.",
      'Have you applied to Acme before?',
      'An account with this email already exists.',
      'Thank you for applying!'
    ]) {
      expect(TEXT_ALREADY.test(no), no).toBe(false);
    }
  });
});
