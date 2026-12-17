// @vitest-environment happy-dom
/**
 * V5-50…: fixes for the real sites the bidder reported (2026-11-23), each widget rebuilt from the saved page
 * snapshots (Greenhouse React-Select, Workday prompt lists, Lever, JazzHR, Rippling).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { bestSuggestion, detectMeaning, eligibilityOption, hispanicOption, raceOption, trimOptions, type FieldOption } from 'resume-helper-shared';
import { attachVerified, fillField, resetPageLearning, type Trusted } from '../src/autofill/filler';
import { classifyPage } from '../src/autofill/page-kind';
import { readForm, readFormSync } from '../src/autofill/reader';
import { choiceFromProfile, ruleAnswer } from '../src/autofill/rules';
import { findBySig } from '../src/autofill/signature';

const opts = (t: string[]): FieldOption[] => t.map((x, i) => ({ k: `o${i + 1}`, t: x }));
const pickText = (o: FieldOption[], k: string | null) => o.find((x) => x.k === k)?.t;

beforeEach(() => {
  document.body.innerHTML = '';
  resetPageLearning();
});

/**
 * Greenhouse's new form (Remix + React-Select): the typed-text box sits in "select__input-container" (its class
 * says "container"), the chosen value in "select__single-value", picks of a multi-select are chips BEFORE the box.
 */
function reactSelect(id: string, label: string, options: string[], multi = false): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'select__container';
  wrap.innerHTML = `<label id="${id}-label" for="${id}" class="label select__label">${label}<span aria-hidden="true">*</span></label>
    <div class="select-shell remix-css-b62m3t-container"><div class="select__control remix-css-13cymwt-control">
      <div class="select__value-container"><div class="select__placeholder">Select...</div>
        <div class="select__input-container" data-value=""><input class="select__input" id="${id}" role="combobox" aria-expanded="false" aria-haspopup="true" aria-labelledby="${id}-label" aria-required="true" type="text" value=""></div>
      </div><div class="select__indicators"><button type="button" aria-label="Toggle flyout" tabindex="-1"><svg></svg></button></div></div></div>`;
  const input = wrap.querySelector('input')!;
  const values = wrap.querySelector('.select__value-container')!;
  const shell = wrap.querySelector('.select-shell')!;
  const picked: string[] = [];
  const render = () => {
    values.querySelectorAll('.select__single-value, .select__multi-value, .select__placeholder').forEach((e) => e.remove());
    const box = values.querySelector('.select__input-container')!;
    if (!picked.length) values.insertBefore(Object.assign(document.createElement('div'), { className: 'select__placeholder', textContent: 'Select...' }), box);
    else if (multi) for (const p of picked) values.insertBefore(Object.assign(document.createElement('div'), { className: 'select__multi-value', textContent: p }), box);
    else values.insertBefore(Object.assign(document.createElement('div'), { className: 'select__single-value', textContent: picked[0]! }), box);
  };
  input.addEventListener('mousedown', () => {
    if (shell.querySelector('.select__menu')) return;
    const menu = document.createElement('div');
    menu.className = 'select__menu';
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    if (multi) list.setAttribute('aria-multiselectable', 'true');
    for (const o of options.filter((x) => !picked.includes(x))) {
      const d = document.createElement('div');
      d.setAttribute('role', 'option');
      d.className = 'select__option';
      d.textContent = o;
      d.addEventListener('click', () => {
        if (multi) picked.push(o);
        else picked.splice(0, picked.length, o);
        render();
        menu.remove();
      });
      list.appendChild(d);
    }
    menu.appendChild(list);
    shell.appendChild(menu);
  });
  input.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape') shell.querySelector('.select__menu')?.remove();
  });
  return wrap;
}

describe('V5-50 Greenhouse React-Select: the chosen value is read from the right box (#5 visa, #10 country)', () => {
  it('a pick is "filled" (not "Could not choose the option") and read back as the current value', async () => {
    const form = document.createElement('form');
    form.appendChild(reactSelect('question_1', 'Do you currently require or will you need sponsorship for employment visa status now or in the future?', ['Yes', 'No']));
    document.body.appendChild(form);
    const { refs } = await readForm(document);
    const ref = [...refs.values()][0]!;
    expect(ref.field.kind).toBe('single_choice');
    expect(ref.field.current).toBe('');
    const no = ref.field.options!.find((o) => o.t === 'No')!.k;
    const r = await fillField(ref, { id: ref.field.id, pick: [no] });
    expect(r.status).toBe('filled');
    expect(readFormSync(document)[0]!.field.current).toBe('No');
  });

  it('a multi-select keeps ONE identity while chips are added, shows its chips, and the same pick is never added twice (#11)', async () => {
    const form = document.createElement('form');
    form.appendChild(reactSelect('race', 'How would you describe your racial/ethnic background? (mark all that apply)', ['Black or of African descent', 'East Asian', 'South Asian', 'White or European'], true));
    document.body.appendChild(form);
    const { refs } = await readForm(document);
    const ref = [...refs.values()][0]!;
    expect(ref.field.kind).toBe('multi_choice');
    const sigBefore = ref.field.sig;
    const east = ref.field.options!.find((o) => o.t === 'East Asian')!.k;
    expect((await fillField(ref, { id: ref.field.id, pick: [east] })).status).toBe('filled');
    const again = readFormSync(document)[0]!;
    expect(again.field.sig).toBe(sigBefore);
    expect(again.field.current).toBe('East Asian');
    // asked again (the old bug: every round added one more chip)
    expect((await fillField(again, { id: again.field.id, texts: ['East Asian'] })).status).toBe('filled');
    expect(document.querySelectorAll('.select__multi-value').length).toBe(1);
  });

  it('a dropdown that already shows a value is not opened again on the next read', async () => {
    const form = document.createElement('form');
    form.appendChild(reactSelect('q2', 'Are you authorized to work in the USA?', ['Yes', 'No']));
    document.body.appendChild(form);
    const ref = [...(await readForm(document)).refs.values()][0]!;
    await fillField(ref, { id: ref.field.id, texts: ['Yes'] });
    let opened = 0;
    document.getElementById('q2')!.addEventListener('mousedown', () => opened++);
    const again = [...(await readForm(document)).refs.values()][0]!;
    expect(again.field.current).toBe('Yes');
    expect(opened).toBe(0);
    // and a field already answered in this run is skipped by its signature
    document.body.innerHTML = '';
    const f2 = document.createElement('form');
    f2.appendChild(reactSelect('q3', 'Gender', ['Male', 'Female']));
    document.body.appendChild(f2);
    const sig = readFormSync(document)[0]!.field.sig;
    let opened3 = 0;
    document.getElementById('q3')!.addEventListener('mousedown', () => opened3++);
    const skipped = [...(await readForm(document, { skip: new Set([sig]) })).refs.values()][0]!;
    expect(opened3).toBe(0);
    expect(skipped.field.options).toBeUndefined();
    // filled from the option texts the background sends along
    expect((await fillField(skipped, { id: skipped.field.id, pick: ['o1'], texts: ['Male'] })).status).toBe('filled');
  });
});

describe('V5-51 a Train-mode recipe never lands on another element at the same place (#10 "Location (City) = United States +1")', () => {
  it('a different id is a different element', () => {
    document.body.innerHTML = `<form><div><div><div></div><div><input id="country" role="combobox" type="text"></div></div></div></form>`;
    const recipeSig = JSON.stringify({ tag: 'input', path: 'div>div>div:1>div:2>input', id: 'candidate-location', role: 'combobox', type: 'text', text: 'Location (City)' });
    expect(findBySig(document, recipeSig)).toBeNull();
  });
});

/** Workday's prompt list: a search box; groups ("Job Board >") open a deeper list ("← Job Board", Glassdoor, LinkedIn…). */
function workdayPrompt(label: string, tree: Record<string, string[] | null>): HTMLInputElement {
  document.body.innerHTML = `<form><div data-automation-id="formField-source"><label for="source--source"><span>${label}<abbr aria-hidden="true">*</abbr></span></label>
    <div data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect"><div data-automation-id="multiselectInputContainer">
      <div class="css-ujzx5o"><input placeholder="Search" aria-required="true" autocomplete="off" data-uxi-widget-type="selectinput" id="source--source" value="">
      <div data-automation-id="promptAriaInstruction">0 items selected</div></div><div class="pills"></div>
    </div></div></div></form>`;
  const input = document.getElementById('source--source') as HTMLInputElement;
  const pills = document.querySelector('.pills')!;
  let popup: HTMLElement | null = null;
  const show = (group: string | null) => {
    popup?.remove();
    popup = document.createElement('div');
    popup.setAttribute('data-automation-id', 'activeListContainer');
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    const items = group ? tree[group]! : Object.keys(tree);
    if (group) {
      const back = document.createElement('div');
      back.setAttribute('role', 'option');
      back.textContent = `← ${group}`;
      back.addEventListener('click', () => show(null));
      list.appendChild(back);
    }
    for (const t of items) {
      const o = document.createElement('div');
      o.setAttribute('role', 'option');
      o.setAttribute('data-automation-id', 'promptOption');
      o.innerHTML = `<span>${t}</span>${!group && tree[t] ? '<svg class="wd-icon-chevron-right-small wd-icon"></svg>' : ''}`;
      o.addEventListener('click', () => {
        if (!group && tree[t]) return show(t);
        pills.innerHTML = `<div data-automation-id="selectedItem" role="option">${t}</div>`;
        popup?.remove();
        popup = null;
      });
      list.appendChild(o);
    }
    popup.appendChild(list);
    document.body.appendChild(popup);
  };
  input.addEventListener('mousedown', () => show(null));
  input.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape') {
      popup?.remove();
      popup = null;
    }
  });
  return input;
}

describe('V5-52 Workday prompt list with levels: "How Did You Hear About Us?" (#1, #2)', () => {
  const tree = { 'Campus Recruiting': null, 'Job Board': ['Corporate Website', 'Glassdoor', 'Indeed', 'LinkedIn'], Referral: null };

  it('is a dropdown (not a text box) and its options are read level by level: "Job Board › LinkedIn"', async () => {
    workdayPrompt('How Did You Hear About Us?', tree);
    const ref = [...(await readForm(document)).refs.values()].find((r) => r.field.label === 'How Did You Hear About Us?')!;
    expect(ref.kind).toBe('combobox');
    expect(ref.field.required).toBe(true);
    expect(ref.field.options!.map((o) => o.t)).toEqual(['Campus Recruiting', 'Job Board › Corporate Website', 'Job Board › Glassdoor', 'Job Board › Indeed', 'Job Board › LinkedIn', 'Referral']);
    const k = ref.field.options!.find((o) => o.t === 'Job Board › LinkedIn')!.k;
    const r = await fillField(ref, { id: ref.field.id, pick: [k] });
    expect(r.status).toBe('filled');
    expect(document.querySelector('[data-automation-id="selectedItem"]')!.textContent).toBe('LinkedIn');
    expect(readFormSync(document)[0]!.field.current).toBe('LinkedIn');
  });

  it('an answer that only names the group: the deeper options go to DeepSeek, its choice is clicked', async () => {
    workdayPrompt('How Did You Hear About Us?', tree);
    const ref = readFormSync(document)[0]!;
    ref.field.id = 'f1';
    const asked: string[][] = [];
    const r = await fillField(ref, { id: 'f1', text: 'Job Board' }, undefined, async (q, options) => {
      asked.push([q, ...options]);
      return 'Indeed';
    });
    expect(asked[0]).toEqual(['How Did You Hear About Us? (Job Board)', 'Corporate Website', 'Glassdoor', 'Indeed', 'LinkedIn']);
    expect(r.status).toBe('filled');
    expect(document.querySelector('[data-automation-id="selectedItem"]')!.textContent).toBe('Indeed');
  });

  it('"Country Phone Code" with a chosen pill is a dropdown with that value; it is never the phone number', () => {
    document.body.innerHTML = `<form><div><label for="pc"><span>Country / Territory Phone Code<abbr>*</abbr></span></label>
      <div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><div class="x"><input data-uxi-widget-type="selectinput" id="pc" placeholder="Search" value=""></div>
      <div><ul role="listbox" data-automation-id="selectedItemList"><li><div data-automation-id="selectedItem" role="option">United States of America (+1)</div></li></ul></div></div></div></div>
      <div><label for="ext">Phone Extension</label><input id="ext" type="text"></div></form>`;
    const refs = readFormSync(document);
    expect(refs[0]!.kind).toBe('combobox');
    expect(refs[0]!.field.current).toBe('United States of America (+1)');
    expect(refs[0]!.field.meaning ?? null).toBeNull();
    expect(detectMeaning('Phone Extension')).toBeNull();
    expect(detectMeaning('Country Phone Code')).toBeNull();
    const ext = refs.find((r) => r.field.label === 'Phone Extension')!.field;
    expect(ruleAnswer(ext, { profile: { name: 'Jane Doe', email: 'j@x.com', fields: { phone: '+1 323 375 4386' } }, coverLetter: null })).toMatchObject({ status: 'none' });
  });
});

describe('V5-53 Lever: a real <select> in a styled box, the country list cut for DeepSeek (#4)', () => {
  const countries = ['Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Angola', 'Argentina', 'Australia', 'Austria', 'Belgium', 'Brazil', 'Canada', 'China', 'France', 'Germany', 'India', 'Ireland', 'Italy', 'Japan', 'Mexico', 'Netherlands', 'Spain', 'Sweden'];
  const long = [...countries, ...Array.from({ length: 80 }, (_, i) => `Country ${i}`), 'United Kingdom', 'United States', 'Uruguay'];

  it('one field, the question without the option texts, "United States" kept, and chosen from the profile', async () => {
    document.body.innerHTML = `<form><ul><li class="application-question"><label><div class="application-label">What is your location?</div>
      <div class="application-field"><div class="select-wrapper dropdown"><select name="loc"><option value="">Select...</option>${long.map((c) => `<option>${c}</option>`).join('')}</select><svg class="arrow"></svg></div></div></label></li></ul></form>`;
    const refs = readFormSync(document);
    expect(refs.length).toBe(1);
    const f = refs[0]!.field;
    expect(f.label).toBe('What is your location?');
    expect(f.optionsTruncated).toBe(true);
    expect(f.options!.some((o) => o.t === 'United States')).toBe(true);
    const k = choiceFromProfile(f, { phone: '+1 678 561 3588' });
    expect(pickText(f.options!, k)).toBe('United States');
    // a text answer from DeepSeek is matched against EVERY option of the select, not only the ones it saw
    const r = await fillField(refs[0]!, { id: f.id, text: 'Uruguay' });
    expect(r.status).toBe('filled');
    expect((document.querySelector('select') as HTMLSelectElement).value).toBe('Uruguay');
  });

  it('long lists keep "United States", "Other" and "Decline" when cut', () => {
    const cut = trimOptions(opts([...Array.from({ length: 100 }, (_, i) => `C${i}`), 'United States', 'Other', 'Decline to answer']), 80);
    expect(cut.length).toBe(80);
    expect(cut.slice(-3).map((o) => o.t)).toEqual(['United States', 'Other', 'Decline to answer']);
  });
});

describe('V5-54 search boxes that only take a picked suggestion (#3 Location (City), Lever "Current location")', () => {
  it('Lever: a text box with a results list next to it is a search box; the suggestion with the city AND the state is picked', async () => {
    document.body.innerHTML = `<form><ul><li class="application-question"><label><div class="application-label">Current location <span class="required">✱</span></div>
      <div class="application-field"><input class="location-input" id="location-input" type="text" name="location" required=""><input id="selected-location" type="hidden" name="selectedLocation" value="">
      <div class="dropdown-container"><div class="dropdown-results"></div></div></div></label></li></ul></form>`;
    const input = document.getElementById('location-input') as HTMLInputElement;
    const results = document.querySelector('.dropdown-results')!;
    const hidden = document.getElementById('selected-location') as HTMLInputElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const q = input.value.toLowerCase();
        const all = ['Longwood, Ohio, United States', 'Longwood, Florida, United States', 'Longwood, Meath, Ireland'];
        results.innerHTML = all.filter((c) => c.toLowerCase().startsWith(q)).map((c) => `<div class="dropdown-location">${c}</div>`).join('');
        results.querySelectorAll('div').forEach((d) =>
          d.addEventListener('click', () => {
            input.value = d.textContent!;
            hidden.value = 'place-1';
            results.innerHTML = '';
          })
        );
      }, 100);
    });
    const ref = readFormSync(document)[0]!;
    expect(ref.kind).toBe('combobox');
    expect(ref.field.kind).toBe('search_choice');
    expect(ref.field.meaning).toBe('location');
    const ans = ruleAnswer(ref.field, { profile: { name: 'Brian Rogers', email: 'b@x.com', fields: { city: 'Longwood', state: 'FL', phone: '+1 678 561 3588' } }, coverLetter: null });
    expect(ans).toMatchObject({ status: 'ok', text: 'Longwood, Florida, United States' });
    ref.field.id = 'f1';
    const r = await fillField(ref, { id: 'f1', text: (ans as { text: string }).text });
    expect(r.status).toBe('filled');
    expect(input.value).toBe('Longwood, Florida, United States');
    expect(hidden.value).toBe('place-1');
  }, 20000);

  it('the best suggestion holds the most parts of the answer (a state counts as its code too)', () => {
    const list = ['Longwood, Meath, Ireland', 'Town of Longwood, Wisconsin, United States', 'Longwood, FL, USA', 'Longwood, Florida, United States'];
    expect(bestSuggestion('Longwood, Florida, United States', list)).toBe(3);
    expect(bestSuggestion('Longwood, Florida, United States', list.slice(0, 3))).toBe(2);
    expect(bestSuggestion('Longwood', list)).toBe(0);
  });
});

describe('V5-55 JazzHR address: City / State / Postal boxes are not the street (#9 screenshot)', () => {
  it('a box without its own label takes its placeholder as the label', () => {
    document.body.innerHTML = `<form><div class="form-group"><label for="resumator-address-value">Address</label>
      <div class="row"><div class="col"><input type="text" id="resumator-address-value" placeholder="Address"></div></div>
      <div class="row"><div class="col"><input type="text" id="resumator-city-value" placeholder="City"></div>
      <div class="col"><input type="text" id="resumator-state-value" placeholder="State/Province"></div>
      <div class="col"><input type="text" id="resumator-postal-value" placeholder="Postal"></div></div></div></form>`;
    const fields = readFormSync(document).map((r) => [r.field.label, r.field.meaning]);
    expect(fields).toEqual([
      ['Address', 'address1'],
      ['City', 'city'],
      ['State/Province', 'state'],
      ['Postal', 'postalCode']
    ]);
  });
});

describe('V5-56 the site did not take a typed value (Rippling LinkedIn, #6)', () => {
  it('a box whose value attribute stays behind (while the others follow) is typed again for real', async () => {
    document.body.innerHTML = `<form><div><label for="fn">First name</label><input id="fn" value=""></div><div><label for="li">LinkedIn Link *</label><input id="li" aria-required="true" value=""></div></form>`;
    const fn = document.getElementById('fn') as HTMLInputElement;
    const li = document.getElementById('li') as HTMLInputElement;
    // the site's state follows the first box (React keeps the attribute in sync), not the LinkedIn box
    fn.addEventListener('input', () => fn.setAttribute('value', fn.value));
    const typed: string[] = [];
    const trusted: Trusted = {
      click: async () => true,
      insertText: async (el, text) => {
        typed.push(text);
        (el as HTMLInputElement).value = text;
        el.setAttribute('value', text);
        return true;
      }
    };
    const refs = readFormSync(document);
    refs.forEach((r, i) => (r.field.id = `f${i + 1}`));
    expect((await fillField(refs[0]!, { id: 'f1', text: 'Brian' }, trusted)).status).toBe('filled');
    expect(typed).toEqual([]);
    const r = await fillField(refs[1]!, { id: 'f2', text: 'https://www.linkedin.com/in/brian' }, trusted);
    expect(typed).toEqual(['https://www.linkedin.com/in/brian']);
    expect(r.status).toBe('filled');
    expect(li.getAttribute('value')).toBe('https://www.linkedin.com/in/brian');
  });

  it('plain pages (no attribute syncing) are not typed twice', async () => {
    document.body.innerHTML = `<form><div><label for="a">First name</label><input id="a" value=""></div></form>`;
    const typed: string[] = [];
    const trusted: Trusted = { click: async () => true, insertText: async (_el, t) => (typed.push(t), true) };
    const ref = readFormSync(document)[0]!;
    expect((await fillField(ref, { id: ref.field.id, text: 'Brian' }, trusted)).status).toBe('filled');
    expect(typed).toEqual([]);
  });
});

describe('V5-57 uploads (#8 Greenhouse progress bar, #9 JazzHR "Attach resume")', () => {
  it('Greenhouse swaps the input for a progress bar: we wait for it and never drop a second copy', async () => {
    document.body.innerHTML = `<form><div class="field-wrapper"><div role="group" aria-labelledby="upload-label-resume" class="file-upload">
      <div id="upload-label-resume" class="label upload-label">Resume/CV<span class="required">*</span></div>
      <div class="file-upload__wrapper"><button type="button">Attach</button><input id="resume" class="visually-hidden" type="file"></div></div></div></form>`;
    const input = document.getElementById('resume') as HTMLInputElement;
    const wrapper = document.querySelector('.file-upload__wrapper')!;
    let drops = 0;
    document.addEventListener('drop', () => drops++, true);
    input.addEventListener('change', () => {
      const name = input.files![0]!.name;
      wrapper.innerHTML = '<div role="progressbar" aria-valuenow="0" class="file-upload__progressbar"><span style="width: 0%;"></span></div>';
      setTimeout(() => (wrapper.innerHTML = `<div class="file-upload__filename">${name}</div><button>Remove</button>`), 1200);
    });
    const r = await attachVerified(input, new File(['x'], 'Brian Rogers Resume.pdf', { type: 'application/pdf' }));
    expect(r).toEqual({ attached: true });
    expect(drops).toBe(0);
  }, 20000);

  it('JazzHR: an upload hidden behind "Attach resume" is opened first (never "Paste resume")', async () => {
    document.body.innerHTML = `<form><div id="resumator-resume" class="form-group"><label for="resumator-resume-value">Resume<i class="asterisk">*</i></label>
      <div id="resumator-resume-options"><a id="resumator-choose-upload" href="#">Attach resume</a> or <a id="resumator-choose-paste" href="#">Paste resume</a></div>
      <div id="wrap"><input type="file" id="resumator-resume-value" style="display:none"></div></div></form>`;
    const input = document.getElementById('resumator-resume-value') as HTMLInputElement;
    let pasted = false;
    document.getElementById('resumator-choose-upload')!.addEventListener('click', (e) => {
      e.preventDefault();
      input.style.display = '';
    });
    document.getElementById('resumator-choose-paste')!.addEventListener('click', () => (pasted = true));
    const r = await attachVerified(input, new File(['x'], 'Brian Rogers Resume.pdf', { type: 'application/pdf' }));
    expect(r.attached).toBe(true);
    expect(input.style.display).toBe('');
    expect(pasted).toBe(false);
    expect(input.files![0]!.name).toBe('Brian Rogers Resume.pdf');
  });
});

describe('V5-58 answers from the profile: race, Hispanic, sponsorship (#5, #11)', () => {
  const block = opts(['Black or of African descent', 'East Asian', 'Hispanic, Latinx or of Spanish Origin', 'Indigenous, American Indian or Alaska Native', 'Middle Eastern or North African Native', 'Hawaiian or Pacific Islander', 'South Asian', 'Southeast Asian', 'White or European', 'I prefer to self-describe', "I don't wish to answer"]);
  const eeo = opts(['American Indian or Alaskan Native', 'Asian', 'Black or African American', 'White', 'Native Hawaiian or Other Pacific Islander', 'Two or More Races']);

  it('"Asian (Original China)" is "East Asian" when Asia is split, else "Asian"; never South / Southeast Asian', () => {
    expect(pickText(block, raceOption('Asian (Original China)', block))).toBe('East Asian');
    expect(pickText(eeo, raceOption('Asian (Original China)', eeo))).toBe('Asian');
    expect(pickText(block, raceOption('Indian', block))).toBe('South Asian');
    expect(pickText(block, raceOption('White', block))).toBe('White or European');
    expect(raceOption('', block)).toBeNull();
  });

  it('Hispanic / Latino from the profile (Asian → No); sponsorship and work authorization from "Work eligibility"', () => {
    const yn = opts(['Yes', 'No', 'Decline To Self Identify']);
    expect(pickText(yn, hispanicOption({ ethnicity: 'Asian (Original China)' }, yn))).toBe('No');
    const fields = { requireSponsorship: 'No', workAuthorized: 'Yes' };
    const yesNo = opts(['Yes', 'No']);
    expect(pickText(yesNo, eligibilityOption('Do you currently require or will you need sponsorship for employment visa status now or in the future?', yesNo, fields))).toBe('No');
    expect(pickText(yesNo, eligibilityOption('Are you authorized to work lawfully in the location posted for this position?', yesNo, fields))).toBe('Yes');
    expect(pickText(yesNo, eligibilityOption('Are you able to work in the US without sponsorship?', yesNo, fields))).toBe('Yes');
    expect(eligibilityOption('Do you need sponsorship?', yesNo, {})).toBeNull();
    // through the rules: the race question of Block gets ONE pick
    const f = { id: 'f1', kind: 'multi_choice' as const, label: 'How would you describe your racial/ethnic background? (mark all that apply)', required: true, options: block };
    expect(ruleAnswer(f, { profile: { name: 'B R', email: 'b@x.com', fields: { ethnicity: 'Asian (Original China)' } }, coverLetter: null })).toMatchObject({ pick: ['o2'] });
  });
});

describe('V5-59 "Start Your Application" window (#7 GE Vernova Workday)', () => {
  it('is "choose how to apply"; Autofill with Resume is chosen (2026-12-07, the user)', () => {
    document.body.innerHTML = `<div role="dialog"><h2>Start Your Application</h2><a role="button" data-automation-id="autofillWithResume">Autofill with Resume</a>
      <a role="button" data-automation-id="applyManually">Apply Manually</a><a role="button" data-automation-id="useMyLastApplication">Use My Last Application</a></div>`;
    const info = classifyPage(document);
    expect(info.kind).toBe('choose_method');
    expect(info.label).toBe('Autofill with Resume');
  });
});
