// @vitest-environment happy-dom
/**
 * V8-38 — the application that stopped on a box nobody can name (SmartRecruiters' Achieve form, 2026-12-30:
 * `Needs you — Step 1: 1 required field(s) need you (✗): "(no label)"` while every box on the page was filled,
 * the resume was attached and the message was written). Two reasons, both fixed here:
 *
 *  - the step stopped on a required box we could not even name (its list was never read either: "DeepSeek answered
 *    with an option code but no options were read"). Telling the user `"(no label)" needs you` helps nobody, and
 *    the finished form stays unsent. Now the SITE decides: Next is pressed once and its own answer settles it —
 *    its error stops the step (and names the box), a step that goes on was fine. The user: "when we click the next
 *    button it should go in to next form exactly";
 *  - the Next button of that form is a design system's own tag (`<oc-button><spl-button>Next</spl-button>`), the
 *    same one as its Submit (V8-37), so the Next search now uses the same candidates as the Submit search.
 */
import { describe, expect, it } from 'vitest';
import { findNextButton } from '../src/autofill/content';
import { blindField } from '../src/autofill/service';

type F = Parameters<typeof blindField>[0];
const f = (x: Partial<F>): F => ({ label: 'Question', kind: 'native_text', ...x }) as F;

describe('V8-38 a box nobody can name does not stop the application', () => {
  it('a box with no name of its own is left to the site', () => {
    expect(blindField(f({ label: '(no label)' }))).toBe(true);
    expect(blindField(f({ label: '' }))).toBe(true);
    expect(blindField(f({ label: '*' }))).toBe(true);
  });

  it('a list whose options were never read is left to the site', () => {
    expect(blindField(f({ label: 'Country', kind: 'single_choice', options: [] }))).toBe(true);
    expect(blindField(f({ label: 'Country', kind: 'single_choice', options: [{ k: 'o1', t: 'United States' }] }))).toBe(false);
  });

  it('a box the SITE itself flagged always needs you (it really wants that one)', () => {
    expect(blindField(f({ label: '(no label)', invalid: true }))).toBe(false);
  });

  it('a normal question we simply could not answer still needs you', () => {
    expect(blindField(f({ label: 'Are you legally authorized to work in the United States?', kind: 'single_choice', options: [{ k: 'o1', t: 'Yes' }] }))).toBe(false);
    expect(blindField(f({ label: 'Desired salary' }))).toBe(false);
  });
});

describe('V8-38 the Next button of a design system', () => {
  function srStep(mode: 'open' | 'closed') {
    document.body.innerHTML = `<main><h2>Personal information</h2><input id="first" value="Brian">
      <footer><oc-button type="primary" data-test="footer-next"><spl-button type="primary"><span>Next</span></spl-button></oc-button></footer></main>`;
    const spl = document.querySelector('spl-button') as HTMLElement;
    const root = spl.attachShadow({ mode });
    root.innerHTML = '<button class="c-spl-button" type="button"><slot></slot></button>';
    return { spl, inner: (root.querySelector('button') as HTMLButtonElement) ?? null };
  }

  it('is found through an open shadow root (the real button is pressed)', () => {
    const { inner } = srStep('open');
    const n = findNextButton(document);
    expect(n.label).toBe('Next');
    expect(n.el).toBe(inner);
  });

  it('is found by its own tag when its button sits in a closed shadow root', () => {
    srStep('closed');
    const n = findNextButton(document);
    expect(n.label).toBe('Next');
    expect(n.el?.tagName.toLowerCase()).toBe('spl-button');
  });
});
