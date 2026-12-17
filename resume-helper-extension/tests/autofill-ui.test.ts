// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { readForm, refForElement } from '../src/autofill/reader';
import { Tooltip } from '../src/autofill/tooltip';

vi.mock('../src/common/api', () => ({ apiCall: vi.fn() }));
vi.mock('../src/common/settings', () => ({ getSettings: vi.fn() }));

const flush = () => new Promise((r) => setTimeout(r, 30));

describe('V3-40 tooltip (hybrid autofill)', () => {
  it('contact field: chip + Insert fills the profile value; question: Generate -> editable answer -> Insert + learn', async () => {
    document.body.innerHTML = `<form>
      <div><label for="ln">Last Name *</label><input id="ln"></div>
      <div><label for="comp">What are your compensation expectations? *</label><input id="comp"></div></form>`;
    const scan = await readForm(document);
    const learn = vi.fn();
    const generate = vi.fn(async () => ({ id: 'f2', status: 'ok' as const, text: '$120,000 - $140,000', source: 'ai' as const }));
    const tip = new Tooltip(document, {
      refFor: async (el) => refForElement(scan, el) ?? null,
      profile: async () => ({ name: 'Alice Alsworth', email: 'a@x.com', fields: { lastName: 'Alsworth' } }),
      generate,
      learn
    });
    const shadow = () => document.querySelector('[data-rh-ui]')!.shadowRoot!;

    document.getElementById('ln')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flush();
    expect(shadow().querySelector('.chip')!.textContent).toBe('LAST NAME');
    expect(shadow().querySelector('.req')!.textContent).toBe('Required');
    expect((shadow().querySelector('input') as HTMLInputElement).value).toBe('Alsworth');
    (Array.from(shadow().querySelectorAll('button')).find((b) => b.textContent!.includes('Insert')) as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 150));
    expect((document.getElementById('ln') as HTMLInputElement).value).toBe('Alsworth');
    expect(learn).not.toHaveBeenCalled(); // profile values are not "learned"

    document.getElementById('comp')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flush();
    expect(shadow().querySelector('.chip')!.textContent).toBe('OPEN QUESTION');
    (Array.from(shadow().querySelectorAll('button')).find((b) => b.textContent!.includes('Generate')) as HTMLButtonElement).click();
    await flush();
    expect(generate).toHaveBeenCalled();
    const answer = shadow().querySelector('.answer textarea') as HTMLTextAreaElement;
    expect(answer.value).toBe('$120,000 - $140,000');
    answer.value = '$130,000';
    (Array.from(shadow().querySelectorAll('.answer button')).find((b) => b.textContent!.includes('Insert')) as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 150));
    expect((document.getElementById('comp') as HTMLInputElement).value).toBe('$130,000');
    expect(learn).toHaveBeenCalledWith(expect.anything(), '$130,000');
    tip.destroy();
  });
});

describe('recipes merge', () => {
  it('newest wins per element; ignore list has no duplicates', async () => {
    const { mergeRecipe } = await import('../src/autofill/service');
    const a = { add: [{ sig: 's1', label: 'Old' }], fix: [], ignore: ['x'], macros: [] };
    const b = { add: [{ sig: 's1', label: 'New' }, { sig: 's2', label: 'Two' }], fix: [], ignore: ['x', 'y'], macros: [] };
    expect(mergeRecipe(a, b)).toEqual({ add: [{ sig: 's1', label: 'New' }, { sig: 's2', label: 'Two' }], fix: [], ignore: ['x', 'y'], macros: [] });
    expect(mergeRecipe(undefined, b).add).toHaveLength(2);
  });
});
