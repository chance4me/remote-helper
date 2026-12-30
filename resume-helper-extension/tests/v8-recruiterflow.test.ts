// @vitest-environment happy-dom
/**
 * Recruiterflow (recruiterflow.com/<tenant>/jobs/<id>), 2026-12-29: the form was filled down to the Additional
 * Questions and then nothing — "This field is required" under both Yes / No questions and "Experience is required".
 *
 * The markup below is its own (application-form-src-bundle.js v0.0.24):
 *  - a Yes/No question is two `<button>`s in `.yes-no-inputs`, with the question in a `<p class="form-label">`
 *    above them. React writes NO type attribute on them, and the reader only looked at `button[type="button"]`,
 *    so these questions were no fields at all.
 *  - the dates are react-datepicker with `dateFormat: "MMM yyyy"` and `onKeyDown: e.preventDefault()` — typing is
 *    blocked, and anything the picker cannot read is wiped by its next render, so the box stayed empty.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField } from '../src/autofill/filler';
import { readForm, type ScannedField } from '../src/autofill/reader';
import { formatDate } from '../src/autofill/dates';

const yesNo = (testId: string, question: string) => `
  <div class="yes-no-input-wrapper">
    <p class="form-label">${question} <span class="required">*</span></p>
    <div class="common-input-wrapper">
      <div class="yes-no-inputs">
        <button data-testid="application-form-button-${testId}-yes" class="input-styles yes-input rf-error">Yes</button>
        <button data-testid="application-form-button-${testId}-no" class="input-styles no-input rf-error">No</button>
      </div>
      <div class="error-message-container"><i class="error-icon"></i><div class="error-message">This field is required</div></div>
    </div>
  </div>`;

const page = () => `<div class="application-form-container"><form>
  <input type="text" name="candidate_profile.first_name" id="rf-application-form-first-name" class="input-styles" placeholder="First Name">
  <div class="experience-input-wrapper">
    <p class="form-label">Experience <span class="required">*</span></p>
    <div class="common-input-wrapper">
      <div class="experience-company-title-container">
        <input type="text" name="candidate_profile.company-name.0" id="rf-application-form-company" class="input-styles" placeholder="Company">
        <input type="text" name="candidate_profile.designation.0" id="rf-application-form-title" class="input-styles" placeholder="Title">
        <div class="is-current-custom-checkbox-container">
          <input type="checkbox" id="data-policy" class="policy-checkbox" name="data-policy" readonly>
          <label class="current-checkbox-label">I am currently working in this role</label>
        </div>
        <div class="date-picker-container">
          <div class="start-date-wrapper" data-testid="application-form-div-exp-start-date">
            <div class="react-datepicker__input-container">
              <input type="text" id="start-date" class="input-styles start-date-picker rf-error" placeholder="Start Date">
            </div>
          </div>
        </div>
      </div>
      <div class="error-message-container"><div class="error-message">Experience is required</div></div>
    </div>
  </div>
  <button class="add-experience-button">+Add Experience</button>
  <div class="additional-questions"><h3>Additional Questions</h3>
    ${yesNo('q10824', 'Are you legally authorized to work in the United States?')}
    ${yesNo('q10825', 'Will you now or in the future require sponsorship for employment visa status?')}
  </div>
</form></div>`;

beforeEach(() => {
  document.body.innerHTML = page();
});

const byLabel = (fields: ScannedField[], label: string) => fields.find((f) => f.label.replace(/\s+/g, ' ').includes(label));

describe('Recruiterflow: the Yes / No questions', () => {
  it('each one is a field of its own, with its question as the label and Yes / No as the options', async () => {
    const { fields } = await readForm(document, { harvest: false });
    const auth = byLabel(fields, 'Are you legally authorized to work in the United States?');
    expect(auth).toBeTruthy();
    expect(auth!.kind).toBe('single_choice');
    expect(auth!.options!.map((o) => o.t)).toEqual(['Yes', 'No']);
    expect(byLabel(fields, 'Will you now or in the future require sponsorship')).toBeTruthy();
  });

  it('answering one presses that button (and only that one)', async () => {
    const { fields, refs } = await readForm(document, { harvest: false });
    const auth = byLabel(fields, 'Are you legally authorized to work in the United States?')!;
    const yes = document.querySelector('[data-testid="application-form-button-q10824-yes"]')!;
    const no = document.querySelector('[data-testid="application-form-button-q10824-no"]')!;
    let pressed: string[] = [];
    yes.addEventListener('click', () => {
      pressed.push('yes');
      yes.classList.add('selected');
    });
    no.addEventListener('click', () => pressed.push('no'));
    const r = await fillField(refs.get(auth.id)!, { id: auth.id, pick: [auth.options![0]!.k] });
    expect(r.status).toBe('filled');
    expect(pressed).toEqual(['yes']);
  });

  it('"+Add Experience" is no answer button: it is never read as a question and never pressed', async () => {
    const { fields } = await readForm(document, { harvest: false });
    expect(fields.some((f) => /add experience/i.test(f.label) || f.options?.some((o) => /add experience/i.test(o.t)))).toBe(false);
  });
});

describe('Recruiterflow: a date box that only takes its own format', () => {
  /** react-datepicker with `dateFormat: "MMM yyyy"`: it keeps what it can read and wipes the rest on its render. */
  const asMonthYearPicker = (el: HTMLInputElement) => {
    el.addEventListener('input', () => {
      if (!/^[A-Z][a-z]{2} \d{4}$/.test(el.value)) setTimeout(() => (el.value = ''), 0);
    });
  };

  it('the box ends up with the date in the format the site understood', async () => {
    const el = document.getElementById('start-date') as HTMLInputElement;
    asMonthYearPicker(el);
    const { fields, refs } = await readForm(document, { harvest: false });
    const start = byLabel(fields, 'Start Date');
    expect(start).toBeTruthy();
    const r = await fillField(refs.get(start!.id)!, { id: start!.id, text: '2024-12-01' });
    expect(r.status).toBe('filled');
    expect(el.value).toBe('Dec 2024');
  });

  it('month names are written out ("MMM YYYY", "MMMM D, YYYY")', () => {
    const p = { y: 2024, m: 12, d: 1 };
    expect(formatDate(p, 'MMM YYYY')).toBe('Dec 2024');
    expect(formatDate(p, 'MMMM D, YYYY')).toBe('December 1, 2024');
    expect(formatDate(p, 'MM/DD/YYYY')).toBe('12/01/2024');
  });
});
