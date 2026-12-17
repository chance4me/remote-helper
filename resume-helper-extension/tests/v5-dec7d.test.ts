// @vitest-environment happy-dom
/**
 * V5-127: Workday "School or University" and "Type to Add Skills" (CrowdStrike / Cerence, 2026-12-07). The list shows
 * "No Items." until a search runs (Enter): that line was read as the only option, DeepSeek "picked" it, and the
 * required field stayed empty. Now: searched with Enter; the option like the answer, else (required) the FIRST one.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField, promptQueries, resetPageLearning } from '../src/autofill/filler';
import { readForm, type FieldRef } from '../src/autofill/reader';

beforeEach(() => {
  document.body.innerHTML = '';
  resetPageLearning();
});

/** Like Workday's search prompt: no <form>, "No Items." until Enter, results that contain the words, pills when clicked. */
function workdayPrompt(label: string, id: string, catalog: string[], required = true): { input: HTMLInputElement; enters: () => number } {
  document.body.innerHTML = `<div data-automation-id="formField-${id}"><label for="${id}"><span>${label}${required ? '<abbr aria-hidden="true">*</abbr>' : ''}</span></label>
    <div data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect"><div data-automation-id="multiselectInputContainer">
      <div class="pills"></div><div data-automation-id="monikerSearchBox">
      <input enterkeyhint="search" placeholder="Search" ${required ? 'aria-required="true"' : ''} data-uxi-widget-type="selectinput" data-automation-id="searchBox" id="${id}" value="">
      </div></div></div></div>`;
  const input = document.getElementById(id) as HTMLInputElement;
  const pills = document.querySelector('.pills')!;
  let popup: HTMLElement | null = null;
  let enters = 0;
  const close = () => {
    popup?.remove();
    popup = null;
  };
  const show = (items: string[]) => {
    close();
    popup = document.createElement('div');
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    for (const t of items.length ? items : ['No Items.']) {
      const item = document.createElement('div');
      item.setAttribute('role', 'option');
      item.innerHTML = `<div data-automation-id="promptOption" data-automation-label="${t}">${t}</div>`;
      if (items.length)
        item.firstElementChild!.addEventListener('click', () => {
          if (!pills.querySelector('ul')) pills.innerHTML = '<ul role="listbox" data-automation-id="selectedItemList"></ul>';
          pills.querySelector('ul')!.insertAdjacentHTML('beforeend', `<li><div data-automation-id="selectedItem" role="option">${t}</div></li>`);
          input.value = '';
          close();
        });
      list.appendChild(item);
    }
    popup.appendChild(list);
    document.body.appendChild(popup);
  };
  input.addEventListener('mousedown', () => show([]));
  input.addEventListener('keydown', (e) => {
    const k = (e as KeyboardEvent).key;
    if (k === 'Escape') close();
    if (k === 'Enter') {
      enters++;
      const q = input.value.trim().toLowerCase();
      setTimeout(() => show(q ? catalog.filter((c) => c.toLowerCase().includes(q)) : []), 300);
    }
  });
  return { input, enters: () => enters };
}

async function ref(label: string): Promise<FieldRef> {
  const scan = await readForm(document);
  return [...scan.refs.values()].find((r) => r.field.label === label)!;
}

const pills = () => [...document.querySelectorAll('[data-automation-id="selectedItem"]')].map((p) => p.textContent);
const SCHOOLS = ['Harvard University', 'Stanford University', 'Nanjing Normal University', 'Peking University'];

describe('V5-127 Workday search prompts (School or University, Skills)', () => {
  it('"No Items." is not an option: the box counts as a search box (DeepSeek types an answer, never "o1")', async () => {
    workdayPrompt('School or University', 'education-46--school', SCHOOLS);
    const r = await ref('School or University');
    expect(r.field.kind).toBe('search_choice');
    expect(r.field.options ?? []).toEqual([]);
  });

  it('the exact school is in the list: searched with Enter and picked', async () => {
    const wd = workdayPrompt('School or University', 'education-46--school', SCHOOLS);
    const r = await ref('School or University');
    const res = await fillField(r, { id: r.field.id, text: 'Stanford University' });
    expect(res.status).toBe('filled');
    expect(pills()).toEqual(['Stanford University']);
    expect(wd.enters()).toBeGreaterThan(0);
  }, 30_000);

  it('a required school that is not in the list: the FIRST option of the search (never left empty)', async () => {
    workdayPrompt('School or University', 'education-46--school', SCHOOLS);
    const r = await ref('School or University');
    const res = await fillField(r, { id: r.field.id, text: 'Zhejiang Sci-Tech Institute' });
    expect(res.status).toBe('check');
    expect(pills()).toEqual(['Harvard University']);
    expect(res.reason).toMatch(/first option "Harvard University"/);
  }, 60_000);

  it('an optional school that is not in the list: left empty, the typed text taken out', async () => {
    const wd = workdayPrompt('School or University', 'education-46--school', SCHOOLS, false);
    const r = await ref('School or University');
    const res = await fillField(r, { id: r.field.id, text: 'Zhejiang Sci-Tech Institute' });
    expect(res.status).toBe('skipped');
    expect(pills()).toEqual([]);
    expect(wd.input.value).toBe('');
  }, 60_000);

  it('required Skills: every skill of the answer that is in the list; none of them: the first option of a broad search', async () => {
    const skills = ['Kubernetes', 'Python (Programming Language)', 'Software Engineering', 'Software Testing'];
    workdayPrompt('Type to Add Skills', 'skills--skills', skills);
    let r = await ref('Type to Add Skills');
    let res = await fillField(r, { id: r.field.id, text: 'Kubernetes, Python' });
    expect(res.status).toBe('filled'); // "Python" is the site's "Python (Programming Language)"
    expect(pills()).toEqual(['Kubernetes', 'Python (Programming Language)']);

    workdayPrompt('Type to Add Skills', 'skills--skills', skills);
    r = await ref('Type to Add Skills');
    res = await fillField(r, { id: r.field.id, text: 'Rust' });
    expect(pills()).toEqual(['Software Engineering']);
    expect(res.status).toBe('check');
  }, 90_000);

  it('search words: the answer first, broad words only for a required field', () => {
    expect(promptQueries('Nanjing University', 'School or University', true)).toEqual(['Nanjing University', 'Nanjing', 'Nanji', 'University', 'College']);
    expect(promptQueries('Nanjing University', 'School or University', false)).toEqual(['Nanjing University', 'Nanjing', 'Nanji']);
    expect(promptQueries('', 'Type to Add Skills', true)).toEqual(['Software', 'Engineering', 'Communication']);
  });
});
