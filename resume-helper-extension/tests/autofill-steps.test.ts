// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { findNextButton, nextStep } from '../src/autofill/content';

describe('multi-step forms (Workday…)', () => {
  it('finds Next / Continue; never Submit or "Continue with LinkedIn"', () => {
    document.body.innerHTML = `<button>Continue with LinkedIn</button><button>Back</button><button>Save and Continue</button><button>Submit</button>`;
    const r = findNextButton(document);
    expect(r.label).toBe('Save and Continue');
    expect(r.submit).toBe(true);
    document.body.innerHTML = `<button>Back</button><button>Submit application</button>`;
    expect(findNextButton(document)).toEqual({ submit: true });
  });

  it('Workday footer button: clicks it and waits for the next step', async () => {
    document.body.innerHTML = `<form id="f"><label for="a">First Name</label><input id="a"></form>
      <button data-automation-id="pageFooterNextButton">Next</button>`;
    document.querySelector('button')!.addEventListener('click', () => {
      setTimeout(() => (document.getElementById('f')!.innerHTML = '<label for="b">Years of experience</label><input id="b">'), 300);
    });
    const r = await nextStep(document);
    expect(r).toMatchObject({ clicked: true, label: 'Next', moved: true });
  }, 20_000);

  it('stops when the site shows an error after Next', async () => {
    document.body.innerHTML = `<form><label for="a">Email *</label><input id="a"></form><div id="err"></div><button>Next</button>`;
    document.querySelector('button')!.addEventListener('click', () => {
      document.getElementById('err')!.innerHTML = '<div role="alert">Email is required</div>';
    });
    const r = await nextStep(document);
    expect(r).toMatchObject({ clicked: true, errors: 'Email is required' });
  }, 20_000);
});

describe('Workday last page', () => {
  it('the footer button that says "Submit" is never clicked', () => {
    document.body.innerHTML = `<button data-automation-id="pageFooterNextButton">Submit</button>`;
    expect(findNextButton(document)).toEqual({ submit: true });
    document.body.innerHTML = `<button data-automation-id="pageFooterNextButton">Save and Continue</button>`;
    expect(findNextButton(document).label).toBe('Save and Continue');
  });
});

describe('V5-30 Next button scoring (#4)', () => {
  it('many wordings, bottom bars and arrow buttons; never Back, drafts, sign-in, menus or Submit', async () => {
    const { nextScore } = await import('../src/autofill/content');
    for (const t of ['Next', 'Next: Experience', 'Continue →', 'Save & Continue', 'Save and Next', 'Proceed', 'Next step', 'Continue to review', 'Review']) expect(nextScore(t), t).toBeGreaterThan(0);
    for (const t of ['Back', 'Previous', 'Save as draft', 'Save for later', 'Skip', 'Continue with LinkedIn', 'Sign in', 'Upload resume', 'Submit application', 'Apply now', 'Cancel', 'Add another']) expect(nextScore(t), t).toBe(0);
  });
  it('prefers the main button in the bottom bar over a plain text link; a menu link does not count', () => {
    document.body.innerHTML = `<nav><a href="/x">Continue</a></nav><main><a href="/y">Continue reading</a>
      <div class="form-footer"><button class="btn btn-primary">Continue</button></div></main>`;
    const r = findNextButton(document);
    expect(r.label).toBe('Continue');
    expect((r.el as HTMLElement).className).toContain('btn-primary');
    expect(r.submit).toBe(false);
  });
  it('an arrow-only button named "Next" is found; the last page is only reported when Submit is there', () => {
    document.body.innerHTML = `<div class="stepper"><button aria-label="Next">→</button></div>`;
    expect(findNextButton(document).label).toBe('→');
    document.body.innerHTML = `<header><button>Submit</button></header><p>Thanks</p>`;
    expect(findNextButton(document)).toEqual({ submit: false }); // a "Submit" in the site menu is not the form's
    document.body.innerHTML = `<form><button type="submit">Submit Application</button></form>`;
    expect(findNextButton(document)).toEqual({ submit: true });
  });
});
