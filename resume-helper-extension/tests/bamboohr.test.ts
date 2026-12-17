// @vitest-environment happy-dom
/**
 * V5-97 BambooHR "State": a "fab-SelectToggle" button (its name "State –Select–" also says what it shows), a hidden
 * required <select> with the <label for>, and a menu found through data-menu-id whose states load after it opens.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField, resetPageLearning } from '../src/autofill/filler';
import { readForm } from '../src/autofill/reader';

const STATES = ['Alabama', 'Alaska', 'Arizona', 'California', 'Colorado', 'Florida', 'Georgia', 'Texas'];

function bamboo(): HTMLButtonElement {
  document.body.innerHTML = `<form><div class="fab-FormField">
    <div><label class="MuiInputLabel-root" for="fab-select86">State<span aria-hidden="true" class="MuiFormLabel-asterisk"> *</span></label></div>
    <div class="fabric-root"><div class="fab-Select"><div style="display: inline-block;"><div class="fab-SelectToggle__container">
      <button data-menu-id="fab-menu50" aria-expanded="false" aria-haspopup="listbox" aria-label="State –Select–" class="fab-SelectToggle" type="button">
        <div class="fab-SelectToggle__content">–Select–</div></button></div></div>
      <select aria-hidden="true" id="fab-select86" name="state.value" required tabindex="-1" style="height:0;opacity:0;position:absolute;width:0"><option value=""></option></select>
    </div></div></div></form>`;
  const btn = document.querySelector('button')!;
  btn.addEventListener('click', () => {
    if (document.getElementById('fab-menu50')) return;
    const vessel = document.createElement('div');
    vessel.id = 'fab-menu50';
    vessel.className = 'fab-MenuVessel';
    vessel.innerHTML = '<div class="fab-MenuList"><div class="fab-MenuSearch"><input class="fab-MenuSearch__input"></div><div class="fab-MenuList__scrollContainer"></div></div>';
    document.body.appendChild(vessel);
    // the states come a moment later (loaded for the country)
    setTimeout(() => {
      vessel.querySelector('.fab-MenuList__scrollContainer')!.innerHTML = STATES.map((s) => `<div role="option" class="fab-MenuOption">${s}</div>`).join('');
      vessel.querySelectorAll('[role="option"]').forEach((o) =>
        o.addEventListener('click', () => {
          btn.querySelector('.fab-SelectToggle__content')!.textContent = o.textContent;
          btn.setAttribute('aria-label', `State ${o.textContent}`);
          vessel.remove();
        })
      );
    }, 500);
  });
  return btn;
}

beforeEach(() => resetPageLearning());

describe('V5-97 BambooHR State dropdown', () => {
  it('is one required "State" dropdown with its states read from the menu, and Florida is picked', async () => {
    bamboo();
    const { fields, refs } = await readForm(document);
    const state = fields.find((f) => /state/i.test(f.label))!;
    expect(state).toMatchObject({ label: 'State', required: true, kind: 'single_choice' });
    expect(state.options!.map((o) => o.t)).toEqual(STATES);
    const ref = refs.get(state.id)!;
    const k = state.options!.find((o) => o.t === 'Florida')!.k;
    expect((await fillField(ref, { id: state.id, pick: [k], texts: ['Florida'] })).status).toBe('filled');
    expect(document.querySelector('.fab-SelectToggle__content')!.textContent).toBe('Florida');
  }, 20_000);
});

describe('V5-98 Submit / Next wait while a file still uploads', () => {
  it('a progress bar or "Uploading…" at the upload box is busy; done (100%), page step bars and "profile" are not', async () => {
    const { uploadsBusy } = await import('../src/autofill/page-kind');
    document.body.innerHTML = `<div class="file-upload"><div class="file-upload__wrapper"><div role="progressbar" aria-valuenow="40" class="file-upload__progressbar"><span style="width:40%"></span></div></div></div>`;
    expect(uploadsBusy(document)).toBe(true);
    document.querySelector('[role="progressbar"]')!.setAttribute('aria-valuenow', '100');
    expect(uploadsBusy(document)).toBe(false);
    document.body.innerHTML = `<div class="resume-dropzone"><span>Uploading… 63%</span><input type="file"></div>`;
    expect(uploadsBusy(document)).toBe(true);
    // a page's step bar and a profile box are not uploads
    document.body.innerHTML = `<div class="wizard"><div class="progressBar" role="progressbar" aria-valuenow="2" aria-valuemax="5">Step 2 of 5</div>
      <div><div><div><div><div class="profile-card">Profile 50% complete</div></div></div></div></div><form><input name="first"><input name="last"><input name="email"><select name="state"></select><div><div><div><div><input type="file"></div></div></div></div></form></div>`;
    expect(uploadsBusy(document)).toBe(false);
  });
});
