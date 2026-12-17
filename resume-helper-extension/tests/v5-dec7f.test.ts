// @vitest-environment happy-dom
/**
 * V5-130: Greenhouse security code (Sayari, 2026-12-07). Only the first of its 8 one-character boxes is labelled
 * "Security code": the whole code went into that box, Greenhouse said "Incorrect security code", that error was taken
 * for a form error, the form was filled again (DeepSeek asked about the code boxes) and Submit pressed again.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { codeInputs, pageAct, submitState } from '../src/autofill/page-kind';
import { readForm } from '../src/autofill/reader';

beforeEach(() => {
  document.body.innerHTML = '';
});

/** Like the real Greenhouse form after Submit (snapshot 2026-12-07). */
function greenhouse(opts: { values?: string[]; error?: boolean } = {}) {
  const v = opts.values ?? [];
  const boxes = Array.from({ length: 8 }, (_, i) => `<input id="security-input-${i}" type="text" ${opts.error ? 'aria-invalid="true"' : ''} aria-required="true" maxlength="1" value="${v[i] ?? ''}">`).join('');
  document.body.innerHTML = `<main><form><div><label for="first_name">First Name</label><input id="first_name" value="Brian"></div>
    <div><fieldset id="email-verification"><legend>A verification code was sent to brian@outlook.com. To submit your application, enter the 8-character code to confirm you're a human.</legend>
    <label id="email-verification-label" for="security-input-0" class="label">Security code</label><div class="email-verification__wrapper">${boxes}</div></fieldset>
    ${opts.error ? '<p id="email-verification-error" class="helper-text helper-text--error" aria-live="polite">Incorrect security code</p>' : ''}</div>
    <div class="application--submit"><button type="submit" class="btn btn--pill">Submit application</button></div></form></main>`;
}

describe('V5-130 Greenhouse security code boxes', () => {
  it('the 8 boxes are ONE code of 8 characters (not one box for the whole code)', () => {
    greenhouse();
    expect(codeInputs(document).map((b) => b.id)).toEqual(Array.from({ length: 8 }, (_, i) => `security-input-${i}`));
    expect(submitState(document)).toMatchObject({ kind: 'code', codeLength: 8 });
  });

  it('the code is typed one character per box', async () => {
    greenhouse();
    const r = await pageAct(document, { act: 'code', code: '69240121', submit: true });
    expect(r.done).toBe(true);
    expect(codeInputs(document).map((b) => b.value).join('')).toBe('69240121');
  });

  it('"Incorrect security code": a refused code (never a form error that fills the form and presses Submit again)', () => {
    greenhouse({ values: ['4', '8', '3', '0', '2', '0', '7', '4'], error: true });
    expect(submitState(document)).toMatchObject({ kind: 'code', refused: true, text: 'Incorrect security code', codeLength: 8 });
  });

  it('the code boxes are never form questions (DeepSeek is not asked about them)', async () => {
    greenhouse();
    const scan = await readForm(document, { harvest: false });
    expect([...scan.refs.values()].map((r) => r.field.label)).toEqual(['First Name']);
  });
});
