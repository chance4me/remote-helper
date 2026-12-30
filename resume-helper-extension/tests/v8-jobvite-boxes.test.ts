// @vitest-environment happy-dom
/**
 * V8-24 — Jobvite (Abrigo, "Senior Software Engineer", jobs.jobvite.com/bankerstoolbox/job/ooMdBfwl/apply),
 * 2026-12-30. Its two required Personal Information questions are drawn as PAIRS OF TICK BOXES that behave like
 * radio buttons: "Are you legally authorized to work in the United States?*" with a "Yes" box and a "No" box, and
 * the same for the sponsorship question. Both were read as "tick all that apply", so nothing was ticked the way
 * the site wants it and the page kept showing "Please provide this information." under each — and that red line
 * was read INTO the question itself ("… United States? * Please provide this information.").
 *
 * A Yes / No pair of tick boxes is now one-of: exactly one box is ticked and the other left clear, and the site's
 * own error line never becomes part of the question.
 */
import { describe, expect, it } from 'vitest';
import { fillField } from '../src/autofill/filler';
import { readFormSync } from '../src/autofill/reader';
import { ruleAnswer, type RuleContext } from '../src/autofill/rules';

const ctx: RuleContext = {
  profile: { name: 'Jane Doe', email: 'jane@outlook.com', fields: { phone: '+1 (323) 375-4386', state: 'FL', city: 'Longwood', country: 'United States', workAuthorized: 'Yes', requireSponsorship: 'No' } },
  coverLetter: null,
};

/** The Personal Information step as the page draws it: the question on the left, Yes / No tick boxes on the right. */
function applyPage() {
  document.title = 'Abrigo Careers';
  document.body.innerHTML = `<form id="jv-form">
    <h1>Abrigo Careers</h1>
    <h2>Senior Software Engineer</h2>
    <p>Thank you for considering a career at Abrigo. Please take a minute to fill out the following form.</p>
    <h3>Personal Information</h3>
    ${[
      { id: 'q1', q: 'Are you legally authorized to work in the United States?' },
      { id: 'q2', q: 'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?' },
    ]
      .map(
        ({ id, q }) => `<table class="jv-question"><tr>
          <td class="jv-label"><label>${q}<span class="jv-required">*</span></label></td>
          <td class="jv-answer">
            <table>
              <tr><td><label for="${id}y">Yes</label></td><td><input type="checkbox" id="${id}y" name="jv${id}_yes" value="Yes"></td></tr>
              <tr><td><label for="${id}n">No</label></td><td><input type="checkbox" id="${id}n" name="jv${id}_no" value="No"></td></tr>
            </table>
            <div class="jv-error" role="alert">Please provide this information.</div>
          </td></tr></table>`,
      )
      .join('')}
    <p><strong>The above information is required.</strong> To complete this application, you must provide the minimum required information.</p>
    <a href="#full">View Full Application Form</a>
    <button type="submit">Next &rarr;</button>
  </form>`;
}

const box = (id: string) => document.getElementById(id) as HTMLInputElement;

describe('V8-24 a Yes / No pair of tick boxes is one question with one answer', () => {
  it('is read as a one-of question, and the red error line is not part of it', () => {
    applyPage();
    const read = readFormSync(document);
    expect(read).toHaveLength(2);
    expect(read.map((r) => r.field.kind)).toEqual(['single_choice', 'single_choice']);
    expect(read[0]!.field.label).toBe('Are you legally authorized to work in the United States?');
    expect(read[0]!.field.required).toBe(true);
    expect(read[0]!.field.options?.map((o) => o.t)).toEqual(['Yes', 'No']);
    expect(read[1]!.field.label).toBe('Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?');
  });

  it('is answered by rule: authorized to work "Yes", sponsorship "No"', () => {
    applyPage();
    const [work, visa] = readFormSync(document).map((r) => r.field);
    const a = ruleAnswer(work!, ctx);
    const b = ruleAnswer(visa!, ctx);
    expect(a?.status).toBe('ok');
    expect((a as { pick?: string[] }).pick?.map((k) => work!.options?.find((o) => o.k === k)?.t)).toEqual(['Yes']);
    expect(b?.status).toBe('ok');
    expect((b as { pick?: string[] }).pick?.map((k) => visa!.options?.find((o) => o.k === k)?.t)).toEqual(['No']);
  });

  it('ticks exactly one box of the pair and leaves the other clear', async () => {
    applyPage();
    const read = readFormSync(document);
    const pick = (i: number, t: string) => read[i]!.field.options!.find((o) => o.t === t)!.k;
    expect((await fillField(read[0]!, { id: read[0]!.field.id, pick: [pick(0, 'Yes')] })).status).toBe('filled');
    expect((await fillField(read[1]!, { id: read[1]!.field.id, pick: [pick(1, 'No')] })).status).toBe('filled');
    expect([box('q1y').checked, box('q1n').checked]).toEqual([true, false]);
    expect([box('q2y').checked, box('q2n').checked]).toEqual([false, true]);
  });

  it('unticks the wrong box when the answer changes (the pair never holds two ticks)', async () => {
    applyPage();
    const read = readFormSync(document);
    box('q1n').checked = true;
    const yes = read[0]!.field.options!.find((o) => o.t === 'Yes')!.k;
    expect((await fillField(read[0]!, { id: read[0]!.field.id, pick: [yes] })).status).toBe('filled');
    expect([box('q1y').checked, box('q1n').checked]).toEqual([true, false]);
  });

  it('a real "tick all that apply" list is still read as one', () => {
    document.body.innerHTML = `<form>
      <fieldset>
        <legend>Which of these tools do you use?</legend>
        <label><input type="checkbox" name="t1"> Docker</label>
        <label><input type="checkbox" name="t2"> Kubernetes</label>
        <label><input type="checkbox" name="t3"> Terraform</label>
      </fieldset>
    </form>`;
    const read = readFormSync(document);
    expect(read).toHaveLength(1);
    expect(read[0]!.field.kind).toBe('multi_choice');
  });
});
