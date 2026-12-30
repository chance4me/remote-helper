// @vitest-environment happy-dom
/**
 * V8-16 / V8-17 — SmartRecruiters' one-click form (PhillyTechCo, 2026-12-30) and BambooHR's State dropdown.
 *
 * The live run of "Senior Platform / Applied AI Engineer" (jobs.smartrecruiters.com/oneclick-ui/…) left two rows
 * in the report:
 *   City  → skipped · 'No suggestion for "Longwood, Florida, United States": the box was cleared; pick it yourself.'
 *           (the page was showing "Longwood, FL, US" the whole time — its suggestion list is drawn in a portal at
 *           the end of <body>, which the box's own look-around never reached)
 *   "Attached Brian Carl Rogers Resume.pdf → Fields marked with * are required."
 *           (that box is the round avatar at the top of the form, accept=".BMP,.GIF,…": the site answered
 *           "Unfortunately, this file format is not supported", and the resume never reached the real upload)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fillField, resetPageLearning } from '../src/autofill/filler';
import { readForm } from '../src/autofill/reader';
import { isPictureUpload, uploadPurpose } from '../src/autofill/rules';

/** The city box of SmartRecruiters' one-click form: its suggestions are drawn at the end of <body>. */
function cityBox(opts: { suggestions?: string[] } = {}) {
  const list = opts.suggestions ?? ['Longwood, FL, US', 'Longwood, Orlando, FL, US', 'Long Beach, CA, US'];
  document.body.innerHTML = `<form>
    <div class="form-row"><label for="city">City</label>
      <div class="input-wrap"><input id="city" name="city" type="text" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false"><span class="icon-search"></span></div>
    </div>
  </form>`;
  const input = document.getElementById('city') as HTMLInputElement;
  let menu: HTMLElement | null = null;
  const draw = () => {
    menu?.remove();
    menu = null;
    const q = input.value.trim().toLowerCase();
    if (q.length < 2) return;
    const hits = list.filter((p) => p.toLowerCase().startsWith(q.slice(0, 4)));
    if (!hits.length) return;
    // …in a portal, at the end of <body>, with no aria-controls and no role="listbox"
    menu = document.createElement('div');
    menu.className = 'sr-suggestions';
    menu.setAttribute('style', 'position:absolute;top:120px;left:20px');
    menu.innerHTML = hits.map((p) => `<div class="sr-suggestion">${p}</div>`).join('');
    for (const row of Array.from(menu.children)) {
      row.addEventListener('click', () => {
        input.value = row.textContent!;
        menu?.remove();
        menu = null;
      });
    }
    document.body.appendChild(menu);
  };
  input.addEventListener('input', draw);
  return input;
}

beforeEach(() => {
  resetPageLearning();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('V8-16 a city box whose suggestions are drawn in a portal', () => {
  it('picks "Longwood, FL, US" for the profile\'s "Longwood, Florida, United States"', async () => {
    cityBox();
    const { fields, refs } = await readForm(document);
    const city = fields.find((f) => /city/i.test(f.label))!;
    const r = await fillField(refs.get(city.id)!, { id: city.id, text: 'Longwood, Florida, United States' });
    expect(r.status).toBe('filled');
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('Longwood, FL, US');
  }, 30_000);

  it('a box whose search really finds nothing is still cleared and left for you', async () => {
    cityBox({ suggestions: [] });
    const { fields, refs } = await readForm(document);
    const city = fields.find((f) => /city/i.test(f.label))!;
    const r = await fillField(refs.get(city.id)!, { id: city.id, text: 'Longwood, Florida, United States' });
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/No suggestion for/);
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('');
  }, 30_000);
});

describe('V8-17 the resume never goes into a photo box', () => {
  const picture = {
    label: 'Fields marked with * are required.',
    hint: 'avatar-upload .BMP,.GIF,.JFIF,.JPEG,.JPG,.PNG,.TIF,.TIFF,.WEBP Choose a file or drop it here',
    section: ''
  };

  it("SmartRecruiters' avatar box is read as a photo box, not as the resume box", () => {
    expect(isPictureUpload(picture)).toBe(true);
    expect(uploadPurpose(picture)).toBe('other');
  });

  it('a real resume box that also takes pictures (rare) is still the resume box', () => {
    const f = { label: 'Resume', hint: 'accept .pdf,.doc,.docx,.png', section: '' };
    expect(isPictureUpload(f)).toBe(false);
    expect(uploadPurpose(f)).toBe('resume');
  });

  it('an upload with no name at all still gets the resume (unchanged)', () => {
    const f = { label: 'Choose a file or drop it here', hint: 'file-input .pdf,.doc,.docx', section: '' };
    expect(isPictureUpload(f)).toBe(false);
    expect(uploadPurpose(f)).toBe('unknown');
  });

  it('"Profile photo" / "Headshot" boxes are photo boxes by their words alone', () => {
    expect(isPictureUpload({ label: 'Profile photo', hint: '', section: '' })).toBe(true);
    expect(isPictureUpload({ label: 'Headshot (optional)', hint: '', section: '' })).toBe(true);
    expect(isPictureUpload({ label: 'Cover Letter', hint: 'accept .pdf,.docx', section: '' })).toBe(false);
  });
});
