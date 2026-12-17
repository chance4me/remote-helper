// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField } from '../src/autofill/filler';
import { applyRecipes, readForm, readFormSync } from '../src/autofill/reader';
import { sigString } from '../src/autofill/signature';

const byLabel = <T extends { label: string }>(fields: T[], label: string) => fields.find((f) => f.label === label);

/** A tiny custom dropdown like React-Select / Workday: opens on mousedown, menu in a portal. */
function installDropdown(trigger: HTMLElement, options: string[], display: HTMLElement) {
  trigger.addEventListener('mousedown', () => {
    if (document.getElementById('menu')) return;
    const menu = document.createElement('div');
    menu.id = 'menu';
    menu.setAttribute('role', 'listbox');
    for (const o of options) {
      const d = document.createElement('div');
      d.setAttribute('role', 'option');
      d.textContent = o;
      d.addEventListener('click', () => {
        display.textContent = o;
        menu.remove();
      });
      menu.appendChild(d);
    }
    document.body.appendChild(menu);
  });
  trigger.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape') document.getElementById('menu')?.remove();
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('V3-10 reader: Greenhouse-like page', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <form>
        <h2>Personal information</h2>
        <div class="field"><label for="first_name">First Name *</label><input id="first_name" name="first_name" required></div>
        <div class="field"><label for="last_name">Last Name *</label><input id="last_name" name="last_name"></div>
        <div class="field"><label for="email">Email</label><input id="email" type="email"></div>
        <div class="field"><label for="resume">Resume/CV</label><input id="resume" type="file"></div>
        <div class="field"><label for="comp">What are your compensation expectations? *</label><textarea id="comp"></textarea></div>
        <div class="field"><label for="auth">Are you legally authorized to work in the US?</label>
          <select id="auth"><option value="">Select...</option><option value="1">Yes</option><option value="0">No</option></select></div>
        <h2>Voluntary Self-Identification</h2>
        <fieldset><legend>Gender</legend>
          <label><input type="radio" name="gender" value="m"> Male</label>
          <label><input type="radio" name="gender" value="f"> Female</label>
          <label><input type="radio" name="gender" value="d"> Decline to self-identify</label>
        </fieldset>
        <fieldset><legend>Which tools do you use?</legend>
          <label><input type="checkbox" name="tools[]" value="xl"> Excel</label>
          <label><input type="checkbox" name="tools[]" value="pbi"> Power BI</label>
        </fieldset>
        <div><label><input type="checkbox" id="agree"> I agree to the privacy policy</label></div>
        <input type="hidden" name="token" value="x"><button type="submit">Submit</button>
      </form>`;
  });

  it('finds every field with label, kind, required, options, meaning, section', async () => {
    const { fields } = await readForm(document);
    expect(fields.map((f) => f.kind)).toEqual(['text', 'text', 'email', 'file', 'textarea', 'single_choice', 'single_choice', 'multi_choice', 'checkbox']);
    expect(byLabel(fields, 'First Name')).toMatchObject({ required: true, meaning: 'firstName' });
    expect(byLabel(fields, 'Last Name')).toMatchObject({ required: true, meaning: 'lastName' });
    expect(byLabel(fields, 'Email')).toMatchObject({ meaning: 'email' });
    expect(byLabel(fields, 'What are your compensation expectations?')).toMatchObject({ kind: 'textarea', required: true, meaning: null });
    const auth = byLabel(fields, 'Are you legally authorized to work in the US?')!;
    expect(auth.options!.map((o) => o.t)).toEqual(['Yes', 'No']); // "Select..." placeholder dropped
    const gender = byLabel(fields, 'Gender')!;
    expect(gender.options!.map((o) => o.t)).toEqual(['Male', 'Female', 'Decline to self-identify']);
    expect(gender.section).toBe('Voluntary Self-Identification');
    expect(byLabel(fields, 'Which tools do you use?')!.options!.map((o) => o.t)).toEqual(['Excel', 'Power BI']);
    expect(byLabel(fields, 'I agree to the privacy policy')!.kind).toBe('checkbox');
    expect(fields.map((f) => f.id)).toEqual(['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9']);
  });

  it('V3-50 fills and checks text, select, radio, checkbox group, single checkbox', async () => {
    const { fields, refs } = await readForm(document);
    const ref = (label: string) => refs.get(byLabel(fields, label)!.id)!;
    expect((await fillField(ref('First Name'), { id: '', text: 'Jane' })).status).toBe('filled');
    expect((document.getElementById('first_name') as HTMLInputElement).value).toBe('Jane');
    expect((await fillField(ref('Are you legally authorized to work in the US?'), { id: '', pick: ['o1'] })).status).toBe('filled');
    expect((document.getElementById('auth') as HTMLSelectElement).value).toBe('1');
    expect((await fillField(ref('Gender'), { id: '', pick: ['o1'] })).status).toBe('filled');
    expect((document.querySelector('input[value="m"]') as HTMLInputElement).checked).toBe(true);
    expect((await fillField(ref('Which tools do you use?'), { id: '', pick: ['o2'] })).status).toBe('filled');
    expect((document.querySelector('input[value="pbi"]') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('input[value="xl"]') as HTMLInputElement).checked).toBe(false);
    expect((await fillField(ref('I agree to the privacy policy'), { id: '', pick: ['on'] })).status).toBe('filled');
    expect((document.getElementById('agree') as HTMLInputElement).checked).toBe(true);
    expect((await fillField(ref('Resume/CV'), { id: '', text: 'x' })).status).toBe('skipped');
  });

  it('reads current values (already filled fields)', async () => {
    (document.getElementById('first_name') as HTMLInputElement).value = 'Ann';
    (document.querySelector('input[value="f"]') as HTMLInputElement).checked = true;
    const { fields } = await readForm(document);
    expect(byLabel(fields, 'First Name')!.current).toBe('Ann');
    expect(byLabel(fields, 'Gender')!.current).toBe('Female');
  });
});

describe('V3-11 reader: Lever / Ashby-like questions (label is plain text, Yes/No buttons)', () => {
  it('question text from the container; pill buttons become one choice', async () => {
    document.body.innerHTML = `
      <form>
        <ul>
          <li class="application-question"><div class="text">Do you require visa sponsorship?<span>*</span></div>
            <div><label><input type="radio" name="cards[0]" value="Yes">Yes</label><label><input type="radio" name="cards[0]" value="No">No</label></div></li>
          <li class="application-question"><div class="text">LinkedIn Profile</div><input type="text" name="urls[LinkedIn]"></li>
        </ul>
        <div class="q"><div class="label">Are you willing to relocate?</div>
          <div class="pills"><button type="button">Yes</button><button type="button">No</button></div></div>
      </form>`;
    const { fields, refs } = await readForm(document);
    expect(fields.map((f) => [f.label, f.kind, f.required])).toEqual([
      ['Do you require visa sponsorship?', 'single_choice', true],
      ['LinkedIn Profile', 'text', false],
      ['Are you willing to relocate?', 'single_choice', false]
    ]);
    expect(fields[1]!.meaning).toBe('linkedin');
    const pills = refs.get(fields[2]!.id)!;
    pills.members[0]!.addEventListener('click', (e) => (e.currentTarget as HTMLElement).setAttribute('aria-pressed', 'true'));
    expect((await fillField(pills, { id: '', pick: ['o1'] })).status).toBe('filled');
  });
});

describe('V3-12 custom dropdowns: opened, read, closed, filled', () => {
  it('React-Select / Workday style list in a portal', async () => {
    document.body.innerHTML = `
      <form><div class="field"><label id="lbl-state">State *</label>
        <div class="select__control"><div class="select__single-value" id="disp">Select...</div>
          <input role="combobox" aria-labelledby="lbl-state" aria-autocomplete="list" id="state-input"></div></div></form>`;
    const input = document.getElementById('state-input')!;
    installDropdown(input, ['California', 'Texas', 'New York'], document.getElementById('disp')!);
    const { fields, refs } = await readForm(document);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ label: 'State', kind: 'single_choice', required: true });
    expect(fields[0]!.options!.map((o) => o.t)).toEqual(['California', 'Texas', 'New York']);
    expect(document.getElementById('menu')).toBeNull(); // closed again
    const r = await fillField(refs.get('f1')!, { id: 'f1', pick: ['o2'] });
    expect(r.status).toBe('filled');
    expect(document.getElementById('disp')!.textContent).toBe('Texas');
  });

  it('a combobox that shows nothing until typing becomes "type to search"', async () => {
    document.body.innerHTML = `<label for="city">City</label><input id="city" role="combobox" aria-autocomplete="list">`;
    const { fields } = await readForm(document);
    expect(fields[0]!.kind).toBe('search_choice');
  });

  it('V3-13 long lists are shortened and marked', async () => {
    document.body.innerHTML = `<label for="c">Country</label><select id="c">${Array.from({ length: 200 }, (_, i) => `<option>Country ${i}</option>`).join('')}</select>`;
    const { fields } = await readForm(document);
    expect(fields[0]!.options).toHaveLength(80);
    expect(fields[0]!.optionsTruncated).toBe(true);
  });
});

describe('V3-14 follow-up questions appear on the second read', () => {
  it('new field after "Yes"', async () => {
    document.body.innerHTML = `<form><fieldset><legend>Do you need sponsorship?</legend>
      <label><input type="radio" name="s" value="y" id="sy">Yes</label><label><input type="radio" name="s" value="n">No</label></fieldset><div id="more"></div></form>`;
    document.getElementById('sy')!.addEventListener('change', () => {
      document.getElementById('more')!.innerHTML = '<label for="visa">Which visa?</label><input id="visa">';
    });
    const first = await readForm(document);
    expect(first.fields).toHaveLength(1);
    await fillField(first.refs.get('f1')!, { id: 'f1', pick: ['o1'] });
    const second = await readForm(document);
    expect(second.fields.map((f) => f.label)).toEqual(['Do you need sponsorship?', 'Which visa?']);
  });
});

describe('V3-60 recipes', () => {
  it('ignore, fix label, add a missed field', () => {
    document.body.innerHTML = `
      <input id="search-box" aria-label="Search jobs">
      <div><span>Q1</span><input id="weird" name="x1"></div>
      <div id="custom" class="fancy-picker" tabindex="0">Pick a start date</div>`;
    const doc = document;
    const refs = readFormSync(doc);
    expect(refs.map((r) => r.field.label)).toEqual(['Search jobs', 'Q1']);
    const out = applyRecipes(doc, refs, [
      {
        ignore: [sigString(doc.getElementById('search-box')!)],
        fix: [{ sig: sigString(doc.getElementById('weird')!), label: 'Years of experience', kind: 'number' }],
        add: [{ sig: sigString(doc.getElementById('custom')!), label: 'Start date', kind: 'single_choice' }],
        macros: []
      }
    ]);
    expect(out.map((r) => [r.field.label, r.field.kind])).toEqual([
      ['Years of experience', 'number'],
      ['Start date', 'single_choice']
    ]);
  });
});

describe('phone with a country-code picker', () => {
  it('marks the phone field so only the number is typed', async () => {
    document.body.innerHTML = `<form>
      <div><label for="p1">Phone</label><div class="phone-wrap"><select name="cc"><option>US +1</option><option>UK +44</option></select><input id="p1" type="tel"></div></div>
      <div><label for="p2">Mobile phone</label><input id="p2"></div></form>`;
    const { fields } = await readForm(document);
    const phones = fields.filter((f) => f.meaning === 'phone');
    expect(phones.map((f) => !!f.hasCountryCode)).toEqual([true, false]);
  });
});

describe('radio options without a shared name (screenshot: "Are you legally authorized…" Yes / No)', () => {
  const Q = 'Are you legally authorized to work in the United States?';
  const shapes: Record<string, string> = {
    'no name at all': `<div class="q"><div class="label">${Q} <span class="req">*</span></div>
      <div class="opts"><label class="opt"><input type="radio" value="yes"><span>Yes</span></label><label class="opt"><input type="radio" value="no"><span>No</span></label></div></div>`,
    'a different name per option (React)': `<div class="q"><p>${Q}*</p>
      <div><div class="opt"><input type="radio" id="r1" name="auth_r1"><label for="r1">Yes</label></div><div class="opt"><input type="radio" id="r2" name="auth_r2"><label for="r2">No</label></div></div></div>`,
    'custom role=radio, question text outside the wrapper': `<div class="row"><h4>${Q} *</h4></div>
      <div class="row"><div><div role="radio" aria-checked="false" tabindex="0">Yes</div><div role="radio" aria-checked="false" tabindex="0">No</div></div></div>`
  };
  for (const [name, html] of Object.entries(shapes)) {
    it(name, async () => {
      document.body.innerHTML = `<form><div><label for="fn">First name</label><input id="fn"></div>${html}
        <div><label for="em">Email</label><input id="em" type="email"></div></form>`;
      const { fields, refs } = await readForm(document);
      const choice = fields.filter((f) => f.kind === 'single_choice');
      expect(choice).toHaveLength(1);
      expect(choice[0]).toMatchObject({ label: Q, required: true });
      expect(choice[0]!.options!.map((o) => o.t)).toEqual(['Yes', 'No']);
      expect(fields.map((f) => f.label)).toEqual(['First name', Q, 'Email']);
      const ref = refs.get(choice[0]!.id)!;
      if (ref.members[0] instanceof HTMLInputElement) {
        expect((await fillField(ref, { id: ref.field.id, pick: ['o1'] })).status).toBe('filled');
        expect((ref.members[0] as HTMLInputElement).checked).toBe(true);
      }
    });
  }

  it('two questions next to each other stay two questions', async () => {
    document.body.innerHTML = `<form>
      <div class="q"><div>${Q}</div><div><label><input type="radio">Yes</label><label><input type="radio">No</label></div></div>
      <div class="q"><div>Will you require sponsorship?</div><div><label><input type="radio">Yes</label><label><input type="radio">No</label></div></div></form>`;
    const { fields } = await readForm(document);
    expect(fields.map((f) => [f.label, f.options?.length])).toEqual([
      [Q, 2],
      ['Will you require sponsorship?', 2]
    ]);
  });

  it('unnamed checkboxes under one question become one multi-choice; two consent boxes stay separate', async () => {
    document.body.innerHTML = `<form>
      <div class="q"><div>Which tools do you use?</div><div><label><input type="checkbox">Excel</label><label><input type="checkbox">Power BI</label></div></div>
      <div><label><input type="checkbox">I agree to the privacy policy</label></div>
      <div><label><input type="checkbox">Send me job alerts</label></div></form>`;
    const { fields } = await readForm(document);
    expect(fields.map((f) => [f.label, f.kind])).toEqual([
      ['Which tools do you use?', 'multi_choice'],
      ['I agree to the privacy policy', 'checkbox'],
      ['Send me job alerts', 'checkbox']
    ]);
  });
});

describe('custom "Please select" dropdowns without ARIA (Gem: Gender / Race)', () => {
  /** Gem-like box: a div with "Please select" + arrow; the menu is plain divs added to <body>. */
  function gemSelect(box: HTMLElement, options: string[]) {
    box.addEventListener('click', () => {
      if (document.getElementById('gem-menu')) return;
      const menu = document.createElement('div');
      menu.id = 'gem-menu';
      menu.className = 'sc-menu-portal';
      for (const o of options) {
        const d = document.createElement('div');
        d.className = 'sc-item';
        d.textContent = o;
        d.addEventListener('click', () => {
          box.querySelector('span')!.textContent = o;
          menu.remove();
        });
        menu.appendChild(d);
      }
      document.body.appendChild(menu);
    });
    box.addEventListener('keydown', (e) => (e as KeyboardEvent).key === 'Escape' && document.getElementById('gem-menu')?.remove());
  }

  it('Gender and Race are read with their labels and all options; Expand buttons are not fields; filling works', async () => {
    document.body.innerHTML = `<form>
      <div class="q"><div class="label">Will you now or in the future require sponsorship?<span>*</span></div>
        <div><label><input type="radio">Yes</label><label><input type="radio">No</label></div></div>
      <h3>Voluntary Self-Identification</h3>
      <p>To comply with government reporting requirements, we invite candidates to participate.</p>
      <div class="field"><div class="lbl">Gender</div><div class="sc-abc12" tabindex="0" id="g"><span>Please select</span><svg></svg></div></div>
      <div class="field"><div class="lbl">Race</div><div class="sc-abc12" tabindex="0" id="r"><span>Please select</span><svg></svg></div></div>
      <div class="desc"><span>Race and ethnicity descriptions</span><button type="button" aria-expanded="false">Expand <svg></svg></button></div>
    </form>`;
    gemSelect(document.getElementById('g')!, ['Male', 'Female', 'Decline to self identify']);
    gemSelect(document.getElementById('r')!, ['Asian', 'White', 'Decline to self identify']);
    const { fields, refs } = await readForm(document);
    expect(fields.map((f) => f.label)).toEqual(['Will you now or in the future require sponsorship?', 'Gender', 'Race']);
    const gender = fields.find((f) => f.label === 'Gender')!;
    expect(gender.kind).toBe('single_choice');
    expect(gender.options!.map((o) => o.t)).toEqual(['Male', 'Female', 'Decline to self identify']);
    expect(gender.section).toBe('Voluntary Self-Identification');
    expect(fields.find((f) => f.label === 'Race')!.options!.map((o) => o.t)).toEqual(['Asian', 'White', 'Decline to self identify']);
    expect(document.getElementById('gem-menu')).toBeNull();
    const r = await fillField(refs.get(gender.id)!, { id: gender.id, pick: ['o1'] });
    expect(r.status).toBe('filled');
    expect(document.querySelector('#g span')!.textContent).toBe('Male');
    // after filling, a re-read shows the value as current
    const again = await readForm(document, { harvest: false });
    expect(again.fields.find((f) => f.label === 'Gender')!.current).toBe('Male');
  });

  it('a hidden real <select> behind a custom box: one field, options from the select, filled through it if the box fails', async () => {
    document.body.innerHTML = `<form><div class="field"><label for="v">Veteran status</label>
      <select id="v" style="display:none"><option value="">Please select</option><option value="1">I am not a protected veteran</option><option value="2">I identify as a protected veteran</option></select>
      <div class="custom-select" tabindex="0"><span>Please select</span><svg></svg></div></div></form>`;
    const { fields, refs } = await readForm(document);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ label: 'Veteran status', kind: 'single_choice' });
    expect(fields[0]!.options!.map((o) => o.t)).toEqual(['I am not a protected veteran', 'I identify as a protected veteran']);
    const r = await fillField(refs.get('f1')!, { id: 'f1', pick: ['o1'] });
    expect(r.status).toBe('filled');
    expect((document.getElementById('v') as HTMLSelectElement).value).toBe('1');
  });
});

describe('Workday dropdown buttons all say "Select One Required"', () => {
  it('each gets its own question text, is required, and has its own identity', () => {
    const q = (text: string) => `<div data-automation-id="formField"><label>${text}<abbr>*</abbr></label>
      <div><div><button type="button" aria-haspopup="listbox" aria-label="Select One Required">Select One</button></div></div></div>`;
    document.body.innerHTML = `<form>
      ${q('This position may require travel. Are you willing and able to travel for work?')}
      ${q('Will you require employer sponsorship at any point?')}
      ${q('Are you currently listed on any federal sanctions list?')}</form>`;
    const fields = readFormSync(document).map((r) => r.field);
    expect(fields.map((f) => f.label)).toEqual([
      'This position may require travel. Are you willing and able to travel for work?',
      'Will you require employer sponsorship at any point?',
      'Are you currently listed on any federal sanctions list?'
    ]);
    expect(fields.every((f) => f.required)).toBe(true);
    expect(new Set(fields.map((f) => f.sig)).size).toBe(3);
  });
});

describe('uploads that the site takes over (Workday clears the input after reading it)', () => {
  it('counts as attached when the box shows the file name; a second run sees it is already there', async () => {
    const { attachVerified } = await import('../src/autofill/filler');
    document.body.innerHTML = `<form><div data-automation-id="file-upload-drop-zone"><p>Upload either DOC, DOCX, HTML, PDF, or TXT file types (5MB max)</p>
      <input type="file" id="f"><ul id="list"></ul></div></form>`;
    const input = document.getElementById('f') as HTMLInputElement;
    input.addEventListener('change', () => {
      const name = input.files?.[0]?.name;
      document.getElementById('list')!.innerHTML = `<li>${name}</li><li>Successfully Uploaded</li>`;
      input.value = ''; // the site keeps the file itself
    });
    const file = new File(['x'], 'Jane Doe Resume.pdf', { type: 'application/pdf' });
    expect(await attachVerified(input, file)).toEqual({ attached: true });
    expect(await attachVerified(input, file)).toEqual({ attached: true, already: true });
  });
});

describe('search-as-you-type location (Greenhouse "Location (City)")', () => {
  it('waits for real suggestions (not "Loading…") and picks the first one when none matches exactly', async () => {
    document.body.innerHTML = `<form><div class="field"><label for="loc">Location (City) *</label>
      <input id="loc" role="combobox" aria-autocomplete="list" aria-controls="loc-list"><div id="loc-list" role="listbox"></div></div></form>`;
    const input = document.getElementById('loc') as HTMLInputElement;
    const list = document.getElementById('loc-list')!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      list.innerHTML = '<div role="option">Loading...</div>';
      const q = input.value.split(',')[0]!.trim().toLowerCase();
      timer = setTimeout(() => {
        // the search knows "Longwood" but not "Longwood, FL, USA"
        const all = ['Longwood, Florida, United States', 'Longwood, Missouri, United States'];
        const hits = all.filter((c) => c.toLowerCase().startsWith(input.value.toLowerCase()) || (input.value.toLowerCase() === q && c.toLowerCase().startsWith(q)));
        list.innerHTML = hits.map((h) => `<div role="option">${h}</div>`).join('') || '<div role="option">No results</div>';
        list.querySelectorAll('[role="option"]').forEach((o) =>
          o.addEventListener('click', () => {
            input.value = o.textContent!;
            list.innerHTML = '';
          })
        );
      }, 300);
    });
    const { refs } = await readForm(document);
    const ref = [...refs.values()].find((r) => r.field.label === 'Location (City)')!;
    expect(ref.field.kind).toBe('search_choice');
    const r = await fillField(ref, { id: ref.field.id, text: 'Longwood, FL, USA' });
    expect(r.status).toBe('filled');
    expect(input.value).toBe('Longwood, Florida, United States');
  }, 20000);
});

describe('Workday date (MM / DD / YYYY boxes that only listen to the keyboard)', () => {
  it('is one "Date" field and is typed key by key', async () => {
    const box = (part: string, ph: string) =>
      `<input type="text" role="spinbutton" data-automation-id="dateSection${part}-input" aria-label="${part}" placeholder="${ph}">`;
    document.body.innerHTML = `<form><div data-automation-id="formField-dateSignedOn"><label>Date<abbr>*</abbr></label>
      <div data-automation-id="dateInputWrapper">${box('Month', 'MM')}<span>/</span>${box('Day', 'DD')}<span>/</span>${box('Year', 'YYYY')}</div></div></form>`;
    // like Workday: keys go into its own state; a value set by script alone is not taken
    const state: Record<string, string> = {};
    document.querySelectorAll<HTMLInputElement>('input').forEach((i) =>
      i.addEventListener('keydown', (e) => {
        if (!/^\d$/.test(e.key)) return;
        e.preventDefault();
        state[i.getAttribute('aria-label')!] = (state[i.getAttribute('aria-label')!] ?? '') + e.key;
        i.value = state[i.getAttribute('aria-label')!]!;
      })
    );
    const fields = readFormSync(document);
    expect(fields).toHaveLength(1);
    expect(fields[0]!.field).toMatchObject({ label: 'Date', kind: 'date', required: true, hint: 'MM/DD/YYYY' });
    const r = await fillField(fields[0]!, { id: 'f1', text: '2026-11-19' });
    expect(r.status).toBe('filled');
    expect(state).toEqual({ Month: '11', Day: '19', Year: '2026' });
  });
});

describe('V5-20 "nothing chosen yet" and required clues (#6, #1, #12)', () => {
  it('JazzHR: "-- No answer --" is not an answer and not an option; the <i class="asterisk"> star makes it required', () => {
    document.body.innerHTML = `
      <div class="form-group"><label for="q1" class="control-label">Are you legally authorized to work in the US?<i class="asterisk">*</i></label>
        <select id="q1" class="form-control"><option value="resumator_no_selection">-- No answer --</option><option value="Yes">Yes</option><option value="No">No</option></select></div>
      <div class="form-group"><label for="q2">Highest Education Completed?</label><span class="required">*</span>
        <div class="help">Please indicate your highest level of education attained:</div>
        <select id="q2"><option value="">Select One</option><option>Bachelor's</option><option>Master's</option></select></div>`;
    const fields = readFormSync(document).map((r) => r.field);
    const q1 = byLabel(fields, 'Are you legally authorized to work in the US?')!;
    expect(q1).toMatchObject({ required: true, current: '' });
    expect(q1.options!.map((o) => o.t)).toEqual(['Yes', 'No']);
    const q2 = fields.find((f) => f.label.startsWith('Highest Education Completed'))!;
    expect(q2).toMatchObject({ required: true, current: '' });
    expect(q2.options!.map((o) => o.t)).toEqual(["Bachelor's", "Master's"]);
  });

  it('a custom dropdown showing its placeholder element is empty; picked chips of a multi-select are read back', () => {
    document.body.innerHTML = `
      <div><label id="l1">Years of experience *</label>
        <div class="select__control"><div class="select__placeholder">Choose…</div><input role="combobox" aria-labelledby="l1" value=""></div></div>
      <div><label id="l2">Tools you use *</label>
        <div class="select__control"><div class="select__multi-value"><div class="select__multi-value__label">React</div><div class="select__multi-value__remove">×</div></div>
          <div class="select__multi-value"><div class="select__multi-value__label">Node</div></div><input role="combobox" aria-labelledby="l2" value=""></div></div>`;
    const fields = readFormSync(document).map((r) => r.field);
    expect(byLabel(fields, 'Years of experience')!.current).toBe('');
    expect(byLabel(fields, 'Tools you use')!.current).toBe('React; Node');
  });

  it('forms that mark only the optional questions: the others are required; a State dropdown gets the "state" meaning', () => {
    document.body.innerHTML = `
      <label for="a">First name</label><input id="a">
      <label for="b">Middle name (optional)</label><input id="b">
      <label for="c">State</label><select id="c"><option value="">Select…</option><option>FL - Florida</option><option>GA - Georgia</option></select>`;
    const fields = readFormSync(document).map((r) => r.field);
    expect(byLabel(fields, 'First name')!.required).toBe(true);
    expect(byLabel(fields, 'Middle name')).toMatchObject({ required: false, optional: true });
    expect(byLabel(fields, 'State')).toMatchObject({ required: true, meaning: 'state', current: '' });
  });

  it('a box whose value is its own hint text is empty', () => {
    document.body.innerHTML = `<label for="p">Phone</label><input id="p" placeholder="(555) 555-5555" value="(555) 555-5555">`;
    expect(readFormSync(document)[0]!.field.current).toBe('');
  });
});

describe('V5-32 the site flags a field; upload boxes carry what is around them', () => {
  it('aria-invalid or an error message next to the field = invalid', () => {
    document.body.innerHTML = `
      <div class="q"><label for="a">LinkedIn</label><input id="a"><div class="field-error">This field is required</div></div>
      <div class="q"><label for="b">Website</label><input id="b" aria-invalid="true"></div>
      <div class="q"><label for="c">GitHub</label><input id="c"></div>`;
    const fields = readFormSync(document).map((r) => r.field);
    expect(byLabel(fields, 'LinkedIn')!.invalid).toBe(true);
    expect(byLabel(fields, 'Website')!.invalid).toBe(true);
    expect(byLabel(fields, 'GitHub')!.invalid).toBeUndefined();
  });
  it('an upload box gets its name and the text around it as its hint', () => {
    document.body.innerHTML = `<div class="field"><label>Cover Letter</label><div><button>Attach</button><input type="file" name="cover_letter" style="display:none"></div></div>`;
    const f = readFormSync(document).map((r) => r.field).find((x) => x.kind === 'file')!;
    expect(f.hint).toMatch(/cover_letter/);
    expect(f.hint).toMatch(/Cover Letter/);
  });
});
