/**
 * V5-136: Workday (ServiceTitan, 2026-12-07) stopped at "Step 2: 1 required field(s) need you (✗)" while every
 * required box on the page showed a value (the panel said 0 need you). The step check counted a required box with no
 * answer of ours even when the page showed a value in it (filled by Workday from the resume, or drawn again). Now the
 * page is read again and only boxes that are EMPTY or flagged by the site count; the message names them. An optional
 * box left empty on purpose (Phone Extension) gets no red outline.
 *
 * V5-137: same page: DeepSeek ticked "I have a preferred name" (a second, required name block opened) and Address
 * Line 2 got "Columbia, MD" from the answer memory (the address is in Longwood, FL). Now the box is ticked only when
 * the profile has its own preferred name, and Address Line 2 comes only from the profile.
 */
import { describe, expect, it } from 'vitest';
import { detectMeaning, type FormField } from 'resume-helper-shared';
import { isPreferredNameBox, ruleAnswer, type RuleContext } from '../src/autofill/rules';
import { needYouNow, openRequired } from '../src/autofill/service';

type F = Parameters<typeof needYouNow>[0][number] & { label: string };
const f = (sig: string, patch: Partial<F> = {}): F => ({ frameId: 0, sig, label: sig, kind: 'text', required: true, ...patch });
const key = (x: F) => `${x.frameId}|${x.sig}`;

describe('V5-136 a required box that shows a value does not need you', () => {
  const fields = [
    f('Country Phone Code', { kind: 'single_choice', current: '' }), // no answer of ours, Workday filled it
    f('How Did You Hear About Us?', { kind: 'single_choice' }),
    f('Phone Number', { answer: { id: 'a', status: 'ok', text: '3025369348', source: 'profile' }, fill: { id: 'f16', status: 'filled' } }),
    f('Gone', { answer: { id: 'b', status: 'none', reason: '' } }),
    f('Phone Extension', { required: false, answer: { id: 'c', status: 'none', reason: '', optional: true } }),
    f('Visa', { answer: { id: 'd', status: 'ok', text: 'No', source: 'ai' }, fill: { id: 'f9', status: 'failed' } })
  ];
  const step = new Set(fields.map(key));

  it('the old count would have stopped the step', () => {
    expect(openRequired(fields, step).map((x) => x.label)).toEqual(['Country Phone Code', 'How Did You Hear About Us?', 'Gone', 'Visa']);
  });

  it('read again: only empty or flagged boxes on the page count', () => {
    const now = [
      { frameId: 0, sig: 'Country Phone Code', current: 'United States of America (+1)' },
      { frameId: 0, sig: 'How Did You Hear About Us?', current: 'Indeed' },
      { frameId: 0, sig: 'Phone Number', current: '3025369348' },
      { frameId: 0, sig: 'Phone Extension', current: '' },
      { frameId: 0, sig: 'Visa', current: '' }
    ];
    const need = needYouNow(fields, step, now);
    expect(need.map((x) => x.label)).toEqual(['Visa']);
    // the panel entry keeps what the page shows now
    expect(fields[0]!.current).toBe('United States of America (+1)');
  });

  it('a value the site flags as wrong still needs you', () => {
    const one = [f('Start date', { kind: 'date' })];
    expect(needYouNow(one, new Set(one.map(key)), [{ frameId: 0, sig: 'Start date', current: '12/07/2026', invalid: true }]).length).toBe(1);
  });

  it('every box filled: nothing needs you (ServiceTitan)', () => {
    const now = fields.map((x) => ({ frameId: 0, sig: x.sig, current: 'something' }));
    expect(needYouNow(fields, step, now)).toEqual([]);
  });
});

const ctx = (fields: Record<string, string>): RuleContext => ({ profile: { name: 'Brian Carl Rogers', email: 'b@outlook.com', fields: { firstName: 'Brian', city: 'Longwood', state: 'FL', ...fields } }, coverLetter: null });
const field = (patch: Partial<FormField>): FormField => ({ id: 'f1', kind: 'text', label: 'x', required: false, ...patch });

describe('V5-137 preferred name box and Address Line 2', () => {
  it('"I have a preferred name" is left unticked without a preferred name of its own', () => {
    const box = field({ kind: 'checkbox', label: 'I have a preferred name' });
    expect(ruleAnswer(box, ctx({}))).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(box, ctx({ preferredName: 'Brian' }))).toMatchObject({ status: 'none', optional: true });
    // a real preferred name: not decided here (ticked by the usual answer)
    expect(ruleAnswer(box, ctx({ preferredName: 'BJ' }))).toBeNull();
    expect(isPreferredNameBox('Do you go by a different name?')).toBe(true);
    expect(isPreferredNameBox('First Name')).toBe(false);
  });

  it('Address Line 2: only the profile\'s own', () => {
    const a2 = field({ label: 'Address Line 2', meaning: detectMeaning('Address Line 2') ?? undefined });
    expect(a2.meaning).toBe('address2');
    expect(ruleAnswer(a2, ctx({}))).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(a2, ctx({ address2: 'Apt 4' }))).toMatchObject({ status: 'ok', text: 'Apt 4' });
  });
});
