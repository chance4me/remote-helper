// @vitest-environment happy-dom
/**
 * V8-31 — Dayforce's application form is built with Ant Design (ant-select), 2026-12-30. Its list boxes have no
 * <select> and no text; the control is an INPUT OF TYPE "search" lying invisible over the box:
 *   <div class="ant-select ant-select-single ant-select-show-arrow">
 *     <div class="ant-select-selector"><span class="ant-select-selection-search">
 *       <input id="…_preferredContactMethod" role="combobox" aria-expanded="false" aria-haspopup="listbox"
 *              aria-owns="…_list" aria-controls="…_list" aria-required="true" readonly type="search"
 *              style="opacity: 0;">
 * "search" was on the list of input types that are never a question (a site's search box), so all three required
 * lists — "Preferred Contact Method", "How did you hear about this job?" and the education "State/Province" —
 * were never read at all: the report said "21 filled ✓, 0 need you" while the site refused the step. An input of
 * type search that IS a combobox is now a question, visible through the box it lies in.
 */
import { describe, expect, it } from 'vitest';
import { readForm, readFormSync, comboDisplay } from '../src/autofill/reader';
import { fillField } from '../src/autofill/filler';

/** One Ant Design form item, exactly as the page builds it (the error line included). */
function item(id: string, label: string, opts: { readonly?: boolean; value?: string; error?: string } = {}) {
  return `<div class="ant-row ant-form-item">
    <div class="ant-col ant-form-item-label"><label for="${id}" class="ant-form-item-required" title="${label}">${label}</label></div>
    <div class="ant-col ant-form-item-control"><div class="ant-form-item-control-input"><div class="ant-form-item-control-input-content">
      <div class="ant-select ant-select-outlined ant-select-in-form-item ant-select-single ant-select-show-arrow${opts.error ? ' ant-select-status-error' : ''}" test-id="${id}-dropdown"${opts.error ? ` aria-invalid="true"` : ''}>
        <div class="ant-select-selector"><span class="ant-select-selection-wrap"><span class="ant-select-selection-search">
          <input id="${id}" autocomplete="off" class="ant-select-selection-search-input" role="combobox" aria-expanded="false"
            aria-haspopup="listbox" aria-owns="${id}_list" aria-autocomplete="list" aria-controls="${id}_list" aria-required="true"
            ${opts.readonly === false ? '' : 'readonly=""'} unselectable="on" type="search" value="" style="opacity: 0;"></span>
          ${opts.value ? `<span class="ant-select-selection-item" title="${opts.value}">${opts.value}</span>` : '<span class="ant-select-selection-placeholder"></span>'}
        </span></div>
        <span class="ant-select-arrow" aria-hidden="true"><span role="img" aria-label="down" class="anticon anticon-down ant-select-suffix"><svg viewBox="64 64 896 896"></svg></span></span>
      </div></div></div>
      ${opts.error ? `<div class="ant-form-item-additional"><div id="${id}_help" class="ant-form-item-explain" role="alert"><div class="ant-form-item-explain-error">${opts.error}</div></div></div>` : ''}
    </div>
  </div>`;
}

/** The list Ant draws in a portal at the end of <body> when the box is clicked, and what a click on a row does. */
function antBehaviour(id: string, options: string[]) {
  const input = document.getElementById(id) as HTMLInputElement;
  const box = input.closest('.ant-select') as HTMLElement;
  const open = () => {
    if (document.getElementById(`${id}_wrap`)) return;
    const pop = document.createElement('div');
    pop.id = `${id}_wrap`;
    pop.className = 'ant-select-dropdown';
    pop.innerHTML = `<div role="listbox" id="${id}_list">${options
      .map((t, i) => `<div class="ant-select-item ant-select-item-option" role="option" aria-selected="false" title="${t}" data-i="${i}"><div class="ant-select-item-option-content">${t}</div></div>`)
      .join('')}</div>`;
    document.body.appendChild(pop);
    input.setAttribute('aria-expanded', 'true');
    for (const row of pop.querySelectorAll('.ant-select-item-option')) {
      row.addEventListener('click', () => {
        const wrap = box.querySelector('.ant-select-selection-wrap')!;
        wrap.querySelector('.ant-select-selection-item, .ant-select-selection-placeholder')?.remove();
        const span = document.createElement('span');
        span.className = 'ant-select-selection-item';
        span.title = row.getAttribute('title') ?? '';
        span.textContent = row.getAttribute('title');
        wrap.appendChild(span);
        pop.remove();
        input.setAttribute('aria-expanded', 'false');
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
  };
  for (const el of [box, input]) el.addEventListener('mousedown', open), el.addEventListener('click', open);
  input.addEventListener('focus', open);
}

describe('V8-31 an Ant Design list box is a question', () => {
  it('reads all three of the lists that stayed empty', () => {
    document.body.innerHTML = `<form>
      ${item('jobPostingApplication_personalInfo_preferredContactMethod', 'Preferred Contact Method', { error: "'Preferred Contact Method' is required." })}
      ${item('jobPostingApplication_personalInfo_candidateSource', 'How did you hear about this job?', { error: "'How did you hear about this job?' is required." })}
      ${item('jobPostingApplication_educationHistory_0_stateCode', 'State/Province', { readonly: false, error: "'State/Province' is required." })}
    </form>`;
    const read = readFormSync(document);
    expect(read.map((r) => r.field.label)).toEqual(['Preferred Contact Method', 'How did you hear about this job?', 'State/Province']);
    expect(read.every((r) => r.field.required)).toBe(true);
    // the site's red line is not part of the question
    expect(read[0]!.field.label).not.toMatch(/required/);
  });

  it('shows the value the site already put in the box', () => {
    document.body.innerHTML = `<form>${item('jobPostingApplication_personalInfo_country', 'Country', { value: 'United States of America' })}</form>`;
    const read = readFormSync(document);
    expect(read).toHaveLength(1);
    expect(comboDisplay(read[0]!.el)).toBe('United States of America');
    expect(read[0]!.field.current).toBe('United States of America');
  });

  it('opens the list, reads its options and chooses one', async () => {
    const id = 'jobPostingApplication_personalInfo_preferredContactMethod';
    document.body.innerHTML = `<form>${item(id, 'Preferred Contact Method', { error: "'Preferred Contact Method' is required." })}</form>`;
    antBehaviour(id, ['Email', 'Mobile Phone', 'Home Phone']);
    const { fields, refs } = await readForm(document);
    const f = fields.find((x) => x.label === 'Preferred Contact Method')!;
    expect(f.options?.map((o) => o.t)).toEqual(['Email', 'Mobile Phone', 'Home Phone']);
    const email = f.options!.find((o) => o.t === 'Email')!.k;
    const out = await fillField(refs.get(f.id)!, { id: f.id, pick: [email] });
    expect(out.status).toBe('filled');
    expect(document.querySelector('.ant-select-selection-item')?.textContent).toBe('Email');
  });

  it('a real site search box is still no question', () => {
    document.body.innerHTML = `<form role="search"><input type="search" name="q" placeholder="Search jobs"></form>`;
    expect(readFormSync(document)).toHaveLength(0);
  });
});
