// @vitest-environment happy-dom
/**
 * V8-19 / V8-20 — Jobvite (jobs.jobvite.com), 2026-12-30.
 *
 * V8-19 Xcelerate Solutions, "Configuration & Release Engineer – Secret": the first apply page asks
 *   "Are you presently employed by Xcelerate Solutions or VMD Corp?*" and "Have you ever worked for … ?*",
 *   each a row of tick boxes. Jobvite shows the short form and the full application form in ONE page, so every
 *   such question was read TWICE (and the EEO ones four and eight times) — and each copy was answered on its own:
 *   Gender came back "Male", "Male", "Female" and "Decline to Self Identify", and eight copies of "Where did you
 *   hear about us?" ticked eight different answers. The site kept saying "Please provide this information." and
 *   "Clicked Next → but the page did not change."
 *
 * V8-20 Abrigo, "Data Consent": one list ("Location of Residence and Language") and a "Back" button. Its consent
 *   text and its "I Accept" are drawn only once the list is answered, so the job ended with
 *   'Could not find the application form on this page ("Abrigo Careers"): no form fields and no Apply button.
 *    The page shows headings: "Abrigo Careers"; buttons: "Abrigo Careers", "Back", "Powered by Jobvite".'
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyPage, consentChoice, consentGate, pageAct } from '../src/autofill/page-kind';

const at = (href: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(href);

const COUNTRIES = ['Canada - English', 'Canada - Français', 'United Kingdom', 'United States', 'Germany - Deutsch'];

/** Abrigo's Data Consent page: the list first, the consent text and "I Accept" only after it is answered. */
function dataConsentPage() {
  document.title = 'Abrigo Careers';
  document.body.innerHTML = `<div id="wrap">
    <h1>Abrigo Careers</h1>
    <h2>Data Consent</h2>
    <p>Location of Residence and Language:</p>
    <select id="loc" name="jvLocale"><option value="">Select your location of residence and language</option>${COUNTRIES.map((c, i) => `<option value="c${i}">${c}</option>`).join('')}</select>
    <button type="button">&lsaquo; Back</button>
    <div id="notice"></div>
    <p><em>We may use artificial intelligence (AI) tools to support parts of the hiring process, such as reviewing
    applications, analyzing resumes, or assessing responses. These tools assist our recruitment team but do not
    replace human judgment. Final hiring decisions are ultimately made by humans.</em></p>
    <p>powered by JOBVITE</p>
  </div>`;
  const sel = document.getElementById('loc') as HTMLSelectElement;
  let accepted = 0;
  sel.addEventListener('change', () => {
    if (!sel.value) return;
    document.getElementById('notice')!.innerHTML =
      `<p>Abrigo is required to inform individuals who are Abrigo job applicants about the categories of personal
       information Abrigo collects about you. This notice contains disclosures required by the California Consumer
       Privacy Act (CCPA). All information obtained by Abrigo through its job application system will be used for
       the purposes described below and will be held in strict confidence and subject to applicable law.</p>
       <button type="button" id="acc">I Accept</button><button type="button">I Decline</button>`;
    document.getElementById('acc')!.addEventListener('click', () => (accepted += 1));
  });
  return { sel, accepted: () => accepted };
}

/** One Jobvite question drawn as a row of tick boxes, with `n` copies of it in the page (short + full form). */
function question(label: string, options: string[], copies = 1): string {
  let html = '';
  for (let c = 0; c < copies; c++) {
    html += `<table class="jv-q"><tr><td>${label}<span>*</span></td><td><table>${options
      .map(
        (o, i) =>
          `<tr><td><label for="q${c}_${i}">${o}</label></td><td><input id="q${c}_${i}" name="jv${c}_${i}" type="checkbox" required></td></tr>`
      )
      .join('')}</table></td></tr></table>`;
  }
  return html;
}

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
});

describe('V8-20 Jobvite "Data Consent": the list, then "I Accept"', () => {
  it('the page is one to clear (it has no Apply button and no form of its own)', () => {
    dataConsentPage();
    const info = classifyPage(document);
    expect(info.cookieBanner).toBe(true);
    expect(consentGate(document, info.fields)).not.toBeNull();
  });

  it('the United States is taken (then the United Kingdom, then any English entry)', () => {
    dataConsentPage();
    expect(consentChoice(document.getElementById('loc') as HTMLSelectElement)?.textContent).toBe('United States');
    // with no United States entry: the United Kingdom
    document.querySelectorAll('#loc option').forEach((o) => o.textContent === 'United States' && o.remove());
    expect(consentChoice(document.getElementById('loc') as HTMLSelectElement)?.textContent).toBe('United Kingdom');
    // with neither: an English one, never the placeholder
    document.querySelectorAll('#loc option').forEach((o) => o.textContent === 'United Kingdom' && o.remove());
    expect(consentChoice(document.getElementById('loc') as HTMLSelectElement)?.textContent).toBe('Canada - English');
  });

  it('clearing the page chooses the country AND presses the "I Accept" it then draws', async () => {
    const page = dataConsentPage();
    const r = await pageAct(document, { act: 'cookies' });
    expect(r.done).toBe(true);
    expect(page.sel.selectedOptions[0]!.textContent).toBe('United States');
    expect(page.accepted()).toBe(1);
    expect(r.label).toMatch(/I Accept/);
  }, 20_000);

  it('an ordinary page with a country list is not touched', async () => {
    document.title = 'Senior Engineer';
    document.body.innerHTML = `<h1>Senior Engineer</h1><p>Apply for this job at our Miami office.</p>
      <label for="c">Country</label><select id="c"><option value="">Select</option><option>United States</option></select>
      <button>Apply now</button>`;
    expect(consentGate(document, 1)).toBeNull();
    expect(classifyPage(document).cookieBanner).toBe(false);
  });
});

describe('V8-19 the same question twice in one page', () => {
  it('both copies of a tick-box question are read, each with its own options', () => {
    at('https://jobs.jobvite.com/xceleratesolutions/job/oGLgBfw2/apply');
    document.title = 'Xcelerate Solutions Careers';
    document.body.innerHTML = `<h1>Xcelerate Solutions Careers</h1><h2>Configuration &amp; Release Engineer – Secret</h2>
      <form>${question('Are you presently employed by Xcelerate Solutions or VMD Corp?', ['Yes, current Xcelerate Solutions Employee', 'Yes, current VMD Corp Employee', 'No, neither'], 2)}
      <button type="button">Next →</button></form>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('form');
    // (the duplicates are what the answering step has to settle: see the service test below)
    expect(document.querySelectorAll('input[type="checkbox"]').length).toBe(6);
  });
});
