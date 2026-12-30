// @vitest-environment happy-dom
/**
 * V8-39 — a question drawn INSIDE a shadow root (SmartRecruiters' `<spl-input>`; the user sent its markup,
 * 2026-12-30: "in above website this kinda of component didn't recognized"). The real control is
 * `<input role="combobox" aria-required="true" aria-controls="menu-question_…">` inside the component's shadow
 * root, while the question's words stay outside it, in the page:
 *
 *   <div class="question"><label>Which best describes you? *</label>
 *     <spl-input> #shadow-root <div class="c-spl-input-grid">…<input role="combobox">…</div> </spl-input></div>
 *
 * Every walk that looks for a question's words (its container, the text above it, its <label>) stopped at the
 * shadow boundary, so the field was read as "(no label)" and its list was never found either (its menu id is
 * resolved inside the component's own tree, where `document.getElementById` never looks). The whole Achieve
 * application then stopped on `1 required field(s) need you (✗): "(no label)"`.
 *
 * Now the walk carries on into the page at the top of a shadow root, a <label> that belongs to the custom element
 * counts as the control's label, the custom element's own `label` / `aria-label` is the last fallback, and a list
 * named by `aria-controls` is looked for in the control's own tree first.
 */
import { describe, expect, it } from 'vitest';
import { findOpenList, readFormSync } from '../src/autofill/reader';

/** The component the user sent, with its question block around it. */
function splQuestion(opts: { label?: string; hostLabel?: string } = {}) {
  document.body.innerHTML = `<form>
    <div class="c-form-field question">
      ${opts.label ? `<label class="c-spl-label" id="lbl-1">${opts.label}</label>` : ''}
      <spl-input${opts.hostLabel ? ` label="${opts.hostLabel}"` : ''}></spl-input>
    </div>
    <div class="c-form-field"><label for="other">Message to the Hiring Team</label><textarea id="other"></textarea></div>
  </form>`;
  const host = document.querySelector('spl-input') as HTMLElement;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<div class="c-spl-input-grid">
      <div class="c-spl-input-slot c-spl-input-slot-hidden"><slot name="before"></slot></div>
      <div class="c-spl-input-wrapper">
        <slot name="inner-prefix"></slot>
        <input autocomplete="off" class="c-spl-input c-spl-input--error" id="question_a536b1ec" type="text"
               aria-controls="menu-question_a536b1ec" aria-autocomplete="list" aria-invalid="true" aria-required="true"
               aria-expanded="true" aria-haspopup="listbox" role="combobox">
        <slot name="inner-suffix"></slot>
      </div>
      <div class="c-spl-input-slot"><slot name="after"></slot></div>
    </div>
    <div id="menu-question_a536b1ec" role="listbox">
      <div role="option">Less than 1 year</div><div role="option">1 to 3 years</div><div role="option">More than 3 years</div>
    </div>`;
  return { host, input: root.querySelector('input') as HTMLInputElement, root };
}

describe('V8-39 a question inside a design system component', () => {
  it('is read with the words that stand next to it in the page, not as "(no label)"', () => {
    splQuestion({ label: 'How many years of Linux administration do you have? *' });
    const fields = readFormSync(document).map((r) => r.field);
    const q = fields.find((f) => f.kind === 'single_choice' || f.label.includes('Linux'));
    expect(q).toBeTruthy();
    expect(q!.label).toContain('How many years of Linux administration do you have?');
    expect(q!.label).not.toBe('(no label)');
    expect(q!.required).toBe(true);
  });

  it('falls back to the component\u2019s own label when the page says nothing', () => {
    splQuestion({ hostLabel: 'Which best describes you?' });
    const q = readFormSync(document)
      .map((r) => r.field)
      .find((f) => f.label !== 'Message to the Hiring Team');
    expect(q?.label).toBe('Which best describes you?');
  });

  it('keeps the neighbouring question apart (one component is one question)', () => {
    splQuestion({ label: 'How many years of Linux administration do you have? *' });
    const labels = readFormSync(document).map((r) => r.field.label);
    expect(labels).toContain('Message to the Hiring Team');
    expect(labels.some((l) => l.includes('Linux') && l.includes('Message'))) .toBe(false);
  });

  it('the component\u2019s own menu is found by the id its box names (it lives in the same shadow root)', () => {
    const { input, root } = splQuestion({ label: 'Years of experience *' });
    const menu = root.getElementById('menu-question_a536b1ec');
    expect(menu).toBeTruthy();
    expect(document.getElementById('menu-question_a536b1ec')).toBe(null); // the page cannot see it
    const ref = readFormSync(document).find((r) => r.el === input);
    expect(ref).toBeTruthy();
    const list = findOpenList(ref!);
    expect(list).toBe(menu);
    expect(Array.from(list!.querySelectorAll('[role="option"]')).map((o) => o.textContent)).toEqual(['Less than 1 year', '1 to 3 years', 'More than 3 years']);
  });
});
