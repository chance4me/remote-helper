// @vitest-environment happy-dom
/**
 * V8-37 — SmartRecruiters' Submit button (the user sent its markup, 2026-12-30: "this is submit button. I think
 * extension didn't recognize submit button so fix this correctly"). It is a design system's own tag with the real
 * <button> in a shadow root and the word "Submit" left outside it, in a slot:
 *
 *   <oc-button data-test="footer-submit"><spl-button>#shadow-root <button>…<slot></slot>…</button>
 *                                        <span>Submit</span></spl-button></oc-button>
 *
 * The Submit search looked only for plain buttons, so with a CLOSED shadow root there was nothing to find at all
 * and the job ended with "the form showed no Submit button" while Submit was on the screen. Now the search uses the
 * same candidates as every other button search: real buttons (also inside open shadow roots) and the design
 * system's own tag when its button cannot be reached — and the press also tries the tag itself, because some
 * design systems listen for the click there and not on their inner button.
 */
import { describe, expect, it } from 'vitest';
import { findSubmitButton, submitForm } from '../src/autofill/page-kind';

/** The real footer of a SmartRecruiters one-click form. `mode` = how the design system attaches its shadow root. */
function srFooter(mode: 'open' | 'closed'): { host: HTMLElement; inner: HTMLButtonElement | null } {
  document.title = 'Easy apply - Linux DevOps Engineer';
  document.body.innerHTML = `<main>
    <h2>Resume</h2><p>Brian Carl Rogers Resume.pdf</p>
    <h2>Message to the Hiring Team</h2><textarea>I am interested in this role.</textarea>
    <footer><oc-button type="primary" data-test="footer-submit"><spl-button type="primary"><span>Submit</span></spl-button></oc-button></footer>
  </main>`;
  const spl = document.querySelector('spl-button') as HTMLElement;
  const root = spl.attachShadow({ mode });
  root.innerHTML = '<button class="c-spl-button c-spl-button--primary" type="button"><div class="c-spl-button__content"><slot></slot></div></button>';
  return { host: document.querySelector('oc-button') as HTMLElement, inner: (root.querySelector('button') as HTMLButtonElement) ?? null };
}

describe('V8-37 a Submit button drawn by a design system', () => {
  it('is found through an open shadow root, and the real button is the one that is pressed', () => {
    const { inner } = srFooter('open');
    const b = findSubmitButton(document);
    expect(b?.label).toBe('Submit');
    expect(b?.el).toBe(inner);
  });

  it('is found by its own tag when its button sits in a closed shadow root', () => {
    srFooter('closed');
    const b = findSubmitButton(document);
    expect(b?.label).toBe('Submit');
    expect(b?.el.tagName.toLowerCase()).toBe('spl-button');
  });

  it('is pressed: the click on the inner button reaches the design system', async () => {
    const { inner } = srFooter('open');
    const spl = document.querySelector('spl-button') as HTMLElement;
    let sent = 0;
    spl.addEventListener('click', () => {
      sent++;
      spl.setAttribute('aria-busy', 'true');
    });
    const r = await submitForm(document);
    expect(r).toMatchObject({ clicked: true, label: 'Submit' });
    expect(sent).toBe(1);
    expect(inner).toBeTruthy();
  }, 40_000);

  it('a design system whose inner button swallows the click is pressed on its own tag instead', async () => {
    const { inner } = srFooter('open');
    const spl = document.querySelector('spl-button') as HTMLElement;
    let swallowed = 0;
    let sent = 0;
    inner!.addEventListener('click', (e) => {
      swallowed++;
      e.stopPropagation(); // the click never reaches the component
    });
    spl.addEventListener('click', () => {
      sent++;
      spl.setAttribute('aria-busy', 'true');
    });
    const r = await submitForm(document);
    expect(r.clicked).toBe(true);
    expect(swallowed).toBeGreaterThanOrEqual(1);
    expect(sent).toBe(1);
  }, 40_000);
});
