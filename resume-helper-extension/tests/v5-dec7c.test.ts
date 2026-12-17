// @vitest-environment happy-dom
/**
 * V5-124: Greenhouse Latitude AI run (2026-12-07). After an upload / answer Greenhouse drew its Education block again
 * ("school0" became "school1"): the School answer was typed for real into "Location (City)" (the box that still had
 * the focus) again and again. And its slow upload (the name shows after 10 s and more) was called "did not work".
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { locateRef } from '../src/autofill/content';
import { attachVerified, fillField, focusedOn, pageShowsFile, type Trusted } from '../src/autofill/filler';
import { readForm } from '../src/autofill/reader';

beforeEach(() => {
  document.body.innerHTML = '';
});

const form = (schoolId: string) => `<form>
  <div class="field-wrapper"><label for="candidate-location">Location (City)</label><input id="candidate-location" type="text"></div>
  <div class="education"><div class="field-wrapper"><label for="${schoolId}">School</label><input id="${schoolId}" type="text"></div>
  <div class="field-wrapper"><label for="degree">Degree</label><input id="degree" type="text"></div></div></form>`;

describe('V5-124 a field the site drew again is found again, never typed into another box', () => {
  it('the id of a box that is off the page: the same field on a fresh read (by label); a shifted id: by its sig', async () => {
    document.body.innerHTML = form('school0');
    const scan = await readForm(document, { harvest: false });
    const school = [...scan.refs.values()].find((r) => r.field.label === 'School')!;
    const degree = [...scan.refs.values()].find((r) => r.field.label === 'Degree')!;
    // Greenhouse draws the Education block again
    document.querySelector('.education')!.outerHTML = form('school1').match(/<div class="education">[\s\S]*<\/div><\/div>/)![0];
    expect(school.el.isConnected).toBe(false);
    const hit = await locateRef({ id: school.field.id, text: 'Nanjing University', sig: school.field.sig, label: 'School' }, scan, new Set(), () => readForm(document, { harvest: false }));
    expect(hit?.el.id).toBe('school1');
    expect(hit?.field.id).toBe(school.field.id);
    // an id that now points at another field (the ids were given again): the field with this sig
    const loc = [...scan.refs.values()].find((r) => r.field.label === 'Location (City)')!;
    const r2 = await locateRef({ id: loc.field.id, text: 'Bachelor', sig: degree.field.sig, label: 'Degree' }, scan, new Set(), () => readForm(document, { harvest: false }));
    expect(r2?.el.id).toBe('degree');
  });

  it('a field that is gone for good: no box (never the one that has the focus)', async () => {
    document.body.innerHTML = form('school0');
    const scan = await readForm(document, { harvest: false });
    const school = [...scan.refs.values()].find((r) => r.field.label === 'School')!;
    document.querySelector('.education')!.remove();
    expect(await locateRef({ id: school.field.id, text: 'x', sig: school.field.sig, label: 'School' }, scan, new Set(), () => readForm(document, { harvest: false }))).toBeUndefined();
  });

  it('real typing only into the box that has the focus; a box off the page is not filled at all', async () => {
    document.body.innerHTML = form('school0');
    const scan = await readForm(document, { harvest: false });
    const school = [...scan.refs.values()].find((r) => r.field.label === 'School')!;
    const location = document.getElementById('candidate-location') as HTMLInputElement;
    location.focus();
    expect(focusedOn(location)).toBe(true);
    expect(focusedOn(school.el)).toBe(false);
    school.el.remove();
    expect(focusedOn(school.el)).toBe(false);
    const typed: string[] = [];
    const trusted: Trusted = {
      click: async () => true,
      insertText: async (_el, t) => (typed.push(t), true),
      keys: async (_el, t) => (typed.push(t), true)
    };
    const r = await fillField(school, { id: school.field.id, text: 'Nanjing University' }, trusted);
    expect(r.status).toBe('failed');
    expect(typed).toEqual([]);
    expect(location.value).toBe('');
  });
});

describe('V5-125 Workable keeps "Submit application" greyed out while the resume uploads', () => {
  const page = (uploading: boolean) => `<main><form><section><div data-role="dropzone"><div><section open="">
      ${uploading ? '<div aria-live="polite" aria-valuenow="90" aria-valuemin="0" aria-valuemax="100" role="progressbar" style="width: 90.1%;"></div>' : ''}
      <div data-id="filename"><span>Brian Carl Rogers </span><span>Resume.pdf</span></div>
      ${uploading ? '<div role="menu"><div role="group"><button aria-label="cancel uploading Brian Carl Rogers Resume.pdf" data-action="abort" type="button"></button></div></div>' : ''}
      </section></div><div><label role="button" for="rf">Replace file</label></div><input data-ui="resume" tabindex="-1" id="rf" type="file"></div></section>
      <label>Why us? <textarea name="q1">Because.</textarea></label>
      <div id="turnstile-container-1" hidden=""></div>
      <button data-ui="apply-button" type="submit" ${uploading ? 'disabled="" aria-disabled="true"' : ''}>Submit application</button></form></main>`;

  it('the upload counts as busy (its "cancel uploading" button / bar in the dropzone); the greyed Submit is seen', async () => {
    const { uploadsBusy } = await import('../src/autofill/page-kind');
    const { greyedButton, findNextButton } = await import('../src/autofill/content');
    document.body.innerHTML = page(true);
    expect(uploadsBusy(document)).toBe(true);
    expect(greyedButton(document)).toBe('Submit application');
    expect(findNextButton(document).submit).toBe(false);
    document.body.innerHTML = page(false);
    expect(uploadsBusy(document)).toBe(false);
    expect(greyedButton(document)).toBe('');
    expect(findNextButton(document).submit).toBe(true);
  });

  it('the step check waits for the greyed Submit and then says "Submit is here", never "no button"', async () => {
    const { nextStep } = await import('../src/autofill/content');
    document.body.innerHTML = page(true);
    setTimeout(() => (document.body.innerHTML = page(false)), 1500);
    const r = await nextStep(document, 10_000);
    expect(r).toMatchObject({ clicked: false, submit: true });
  });

  it('a Submit that never turns on: "greyed" with its words (busy), not "no button"', async () => {
    const { nextStep } = await import('../src/autofill/content');
    document.body.innerHTML = page(true);
    const r = await nextStep(document, 1200);
    expect(r).toMatchObject({ clicked: false, submit: false, busy: true, greyed: 'Submit application' });
  });
});

describe('V5-126 a made-up web address inside a written answer is taken out', () => {
  it('unknown addresses go, known ones stay, the sentence is tidied', async () => {
    const { dropUnknownLinks } = await import('../src/autofill/service');
    const ctx = { profile: { fields: { linkedin: 'https://www.linkedin.com/in/brian-rogers-dev' } }, resume: { json: { links: ['github.com/brogers-real'] } } };
    expect(dropUnknownLinks(ctx, 'Kiosk platform at Popshap: https://www.github.com/brian. I personally built the GUI.')).toBe('Kiosk platform at Popshap. I personally built the GUI.');
    expect(dropUnknownLinks(ctx, 'See https://github.com/brogers-real for the code.')).toBe('See https://github.com/brogers-real for the code.');
    expect(dropUnknownLinks(ctx, 'My profile: linkedin.com/in/brian-rogers-dev')).toBe('My profile: linkedin.com/in/brian-rogers-dev');
    expect(dropUnknownLinks(ctx, 'https://www.github.com/brian')).toBe('');
    expect(dropUnknownLinks(ctx, 'No links here, email me at brian@outlook.com.')).toBe('No links here, email me at brian@outlook.com.');
  });
});

describe('V5-124 a slow upload (Greenhouse on a slow connection)', () => {
  it('the site empties the box and shows the name after 11 s, in a box it drew again: attached, never a second copy', async () => {
    document.body.innerHTML = `<form><div class="field-wrapper" id="fw"><div role="group" aria-labelledby="upload-label-resume" class="file-upload">
      <div id="upload-label-resume" class="label upload-label">Resume/CV<span class="required">*</span></div>
      <div class="file-upload__wrapper"><button type="button">Attach</button><button type="button">Dropbox</button><input id="resume" type="file"></div></div></div></form>`;
    const input = document.getElementById('resume') as HTMLInputElement;
    let drops = 0;
    document.addEventListener('drop', () => drops++, true);
    input.addEventListener('change', () => {
      const name = input.files![0]!.name;
      input.value = ''; // the site keeps the file itself
      setTimeout(() => {
        document.getElementById('fw')!.innerHTML = `<div role="group" class="file-upload"><div class="label">Resume/CV</div><div class="file-upload__filename"><p>${name}</p><button aria-label="Remove file"></button></div></div>`;
      }, 11_000);
    });
    const r = await attachVerified(input, new File(['x'], 'Brian Carl Rogers Resume.pdf', { type: 'application/pdf' }));
    expect(r).toEqual({ attached: true });
    expect(drops).toBe(0);
    expect(pageShowsFile(document, 'Brian Carl Rogers Resume.pdf')).toBe(true);
  }, 30_000);
});
