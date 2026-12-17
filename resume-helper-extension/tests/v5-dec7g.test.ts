// @vitest-environment happy-dom
/**
 * V5-133: Workday "When are you available to start?" (TNSI, 2026-12-07): MM / DD / YYYY showed 12/07/2026 after typing,
 * but Workday's form never got the date ("…is required and must have a value" after Save and Continue), and the field
 * was not filled again (its error line was not seen, it already showed a value). Now the day is picked in Workday's
 * calendar; the error line marks the field; the question's title is its label.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField } from '../src/autofill/filler';
import { readForm } from '../src/autofill/reader';

beforeEach(() => {
  document.body.innerHTML = '';
});

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Workday's date question: typing only changes what the boxes show; a day picked in the calendar is the value. */
function workdayDate(error = false): { saved: () => string } {
  let saved = '';
  const id = 'secondaryQuestionnaire--a19d';
  document.body.innerHTML = `<div data-automation-id="formField-a19d"><fieldset><legend><div data-automation-id="richText"><p><b>When are you available to start?</b><abbr title="required">*</abbr></p></div></legend>
    <div><div><div aria-hidden="true" id="hiddenDateValueId-${id}">current value is MM/DD/YYYY</div>
    <div id="${id}" role="group" data-automation-id="dateInputWrapper"><div tabindex="-1">
      <div><input role="spinbutton" aria-label="Month" aria-required="true" data-automation-id="dateSectionMonth-input" id="${id}-dateSectionMonth-input" value=""></div><div>/</div>
      <div><input role="spinbutton" aria-label="Day" aria-required="true" data-automation-id="dateSectionDay-input" id="${id}-dateSectionDay-input" value=""></div><div>/</div>
      <div><input role="spinbutton" aria-label="Year" aria-required="true" data-automation-id="dateSectionYear-input" id="${id}-dateSectionYear-input" value=""></div>
    </div><div aria-label="Calendar" data-automation-id="dateIcon" role="button" tabindex="0"><span></span></div></div>
    <div hidden="" id="helpText-${id}">use right and left arrows to navigate spin buttons</div></div>
    ${error ? `<div><p id="error1-${id}" data-automation-id="inputAlert"><span>Error: </span>The field When are you available to start? is required and must have a value.</p></div>` : ''}
    </div></fieldset></div>`;
  const box = (p: string) => document.querySelector(`[data-automation-id="dateSection${p}-input"]`) as HTMLInputElement;
  let shown = { y: 2026, m: 12 };
  let popup: HTMLElement | null = null;
  const draw = () => {
    popup?.remove();
    popup = document.createElement('div');
    popup.setAttribute('data-automation-id', 'datePicker');
    const days = new Date(shown.y, shown.m, 0).getDate();
    let cells = '';
    for (let d = 1; d <= days; d++) cells += `<button type="button" data-automation-id="datePickerDay" aria-label="${MONTHS[shown.m - 1]} ${d}, ${shown.y}">${d}</button>`;
    popup.innerHTML = `<div data-automation-id="datePickerHeader">${MONTHS[shown.m - 1]} ${shown.y}</div>
      <button type="button" aria-label="Previous Month" data-automation-id="datePickerPreviousMonth">‹</button>
      <button type="button" aria-label="Next Month" data-automation-id="datePickerNextMonth">›</button><div role="grid">${cells}</div>`;
    popup.querySelector('[aria-label="Next Month"]')!.addEventListener('click', () => {
      shown = shown.m === 12 ? { y: shown.y + 1, m: 1 } : { y: shown.y, m: shown.m + 1 };
      draw();
    });
    popup.querySelector('[aria-label="Previous Month"]')!.addEventListener('click', () => {
      shown = shown.m === 1 ? { y: shown.y - 1, m: 12 } : { y: shown.y, m: shown.m - 1 };
      draw();
    });
    popup.querySelectorAll('[data-automation-id="datePickerDay"]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = Number(b.textContent);
        box('Month').value = String(shown.m);
        box('Day').value = String(d);
        box('Year').value = String(shown.y);
        saved = `${shown.m}/${d}/${shown.y}`;
        popup?.remove();
        popup = null;
      })
    );
    document.body.appendChild(popup);
  };
  document.querySelector('[data-automation-id="dateIcon"]')!.addEventListener('click', draw);
  return { saved: () => saved };
}

describe('V5-133 Workday date: picked in its calendar', () => {
  it('the day is picked in the calendar (Workday keeps it), also in another month', async () => {
    const wd = workdayDate();
    const scan = await readForm(document, { harvest: false });
    const ref = [...scan.refs.values()].find((r) => r.kind === 'date_parts')!;
    expect(ref.field.label).toBe('When are you available to start?');
    const r = await fillField(ref, { id: ref.field.id, text: '01/15/2027' });
    expect(r.status).toBe('filled');
    expect(wd.saved()).toBe('1/15/2027');
  });

  it('Workday\'s "Error: … is required and must have a value" marks the field (it is filled again after Save and Continue)', async () => {
    workdayDate(true);
    const scan = await readForm(document, { harvest: false });
    const ref = [...scan.refs.values()].find((r) => r.kind === 'date_parts')!;
    expect(ref.field.invalid).toBe(true);
    expect(ref.field.label).toBe('When are you available to start?');
  });
});
