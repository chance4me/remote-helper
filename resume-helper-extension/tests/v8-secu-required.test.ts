// @vitest-environment happy-dom
/**
 * V8-9 "there are always empty fields that are necessary fields" — SECU on Workday
 * (ncsecu.wd1.myworkdayjobs.com … Senior-Cyber-Security-Incident-Response-Analyst_JR-17127, 2026-12-29).
 *
 * The stored log of three runs of that one job, from the extension's own storage:
 *   run 1  Step 5: 1 required field(s) need you (✗): "Are you authorized to work in the United States? (SECU will "
 *   run 2  Step 3: 1 required field(s) need you (✗): "Have you ever been refused or denied bond coverage?"
 *   run 3  Step 3: 1 required field(s) need you (✗): "Are you willing to relocate? Employees must be based in one "
 * Each run filled 13-27 boxes and then stopped on ONE Yes / No box: the step asked DeepSeek
 * ("13 for DeepSeek"), its reply left that id out ("1 empty field(s) to answer" in round 2), the
 * re-ask read an answer that did not hold the id either ("Read the latest DeepSeek answer directly"),
 * and the box stayed empty.
 *
 * Fixes under test:
 *  1. the profile answers more of these questions by rule (relocate, clearance, conflict of interest,
 *     non-compete, policies, SMS) — `preferenceOption`, used by `choiceFromProfile`;
 *  2. LAST RESORT: a required Yes / No box nothing else could answer is answered from the question itself
 *     (`safeYesNo`), so one box never stops a whole application. It is marked "check ✎", not "filled ✓".
 */
import { describe, expect, it } from 'vitest';
import { hiringStatesAnswer, preferenceOption, safeYesNo, statesNamed, type FieldOption } from 'resume-helper-shared';
import { choiceFromProfile } from '../src/autofill/rules';
import { readForm, readFormSync } from '../src/autofill/reader';
import { fillField } from '../src/autofill/filler';
import { needYouNow, openRequired } from '../src/autofill/service';
import { finalCount } from '../src/autofill/final-check';
import type { PanelField } from '../src/autofill/protocol';

const YES_NO: FieldOption[] = [
  { k: 'o1', t: 'Yes' },
  { k: 'o2', t: 'No' }
];

describe('V8-9 the profile answers more Yes / No questions by rule', () => {
  it('"Are you willing to relocate?" comes from the profile, long explanation and all', () => {
    const label = 'Are you willing to relocate? Employees must be based in one of the following states: NC, SC, VA, GA, TN';
    expect(preferenceOption(label, YES_NO, { willingToRelocate: 'Yes' })).toBe('o1');
    expect(preferenceOption(label, YES_NO, { willingToRelocate: 'No' })).toBe('o2');
    // nothing in the profile: not this rule's answer (the last resort has the final word)
    expect(preferenceOption(label, YES_NO, {})).toBeNull();
  });

  it('a security clearance: a level means Yes, "None" means No', () => {
    const l = 'Do you currently hold an active security clearance?';
    expect(preferenceOption(l, YES_NO, { securityClearance: 'TS/SCI' })).toBe('o1');
    expect(preferenceOption(l, YES_NO, { securityClearance: 'None' })).toBe('o2');
    expect(preferenceOption(l, YES_NO, {})).toBeNull();
  });

  it('conflict of interest, non-compete, policies and text messages', () => {
    expect(preferenceOption('Do you have a conflict of interest with SECU?', YES_NO, { conflictOfInterest: 'No' })).toBe('o2');
    expect(preferenceOption('Are you subject to a non-compete agreement?', YES_NO, { postEmploymentRestrictions: 'Yes' })).toBe('o1');
    expect(preferenceOption('Do you agree to our privacy policy?', YES_NO, { agreeToPolicies: 'Yes' })).toBe('o1');
    expect(preferenceOption('May we send you text messages about your application?', YES_NO, { smsOptIn: 'No' })).toBe('o2');
  });

  it('choiceFromProfile uses the rule (what the fill pipeline calls)', () => {
    const f = { label: 'Are you willing to relocate for this position?', options: YES_NO, meaning: null };
    expect(choiceFromProfile(f, { willingToRelocate: 'Yes' })).toBe('o1');
    expect(choiceFromProfile(f, {})).toBeNull();
  });
});

describe('V8-9 last resort: a required Yes / No box is never left empty', () => {
  it('"Have you ever been refused or denied bond coverage?" is answered No', () => {
    expect(safeYesNo('Have you ever been refused or denied bond coverage?', YES_NO)).toEqual({ key: 'o2', yes: false });
  });

  it('willingness and consent are answered Yes', () => {
    for (const l of [
      'Are you willing to relocate? Employees must be based in one of the following states: NC, SC, VA',
      'Are you willing to submit to a background check?',
      'I certify that the information given in this application is true and complete.',
      'Do you agree to the terms of this privacy notice?',
      'Are you able to perform the essential functions of this job?',
      'Are you willing to work weekends and holidays as needed?'
    ]) {
      expect(safeYesNo(l, YES_NO), l).toEqual({ key: 'o1', yes: true });
    }
  });

  it('a clean record answers No: convictions, terminations, relatives, sponsorship, having worked here before', () => {
    for (const l of [
      'Have you ever been convicted of a felony?',
      'Have you ever been terminated or asked to resign from a position?',
      'Are you related to anyone currently employed by SECU?',
      'Do you require sponsorship to work in the United States?',
      'Do you require an accommodation to complete this application?',
      'Have you previously worked for this employer?'
    ]) {
      expect(safeYesNo(l, YES_NO), l).toEqual({ key: 'o2', yes: false });
    }
  });

  it('answers that fit the site wording ("No, I am not" / "Yes - I consent")', () => {
    const opts: FieldOption[] = [
      { k: 'a', t: 'Yes - I consent' },
      { k: 'b', t: 'No, I am not' }
    ];
    expect(safeYesNo('Do you consent to a background check?', opts)?.key).toBe('a');
    expect(safeYesNo('Have you ever been denied a bond?', opts)?.key).toBe('b');
  });

  it('never guesses what is not a Yes / No pair, nor a question it cannot stand behind', () => {
    const three: FieldOption[] = [
      { k: 'a', t: 'Yes' },
      { k: 'b', t: 'No' },
      { k: 'c', t: 'Maybe' },
      { k: 'd', t: 'Prefer not to say' }
    ];
    expect(safeYesNo('Have you ever been convicted of a felony?', three)).toBeNull();
    expect(safeYesNo('Which department did you apply to?', [{ k: 'a', t: 'IT' }, { k: 'b', t: 'Finance' }])).toBeNull();
    expect(safeYesNo('How many years of Python do you have?', YES_NO)).toBeNull();
    expect(safeYesNo('Gender', YES_NO)).toBeNull();
  });
});

describe('V8-9 the three boxes that stopped SECU are all answered now', () => {
  /** The step's required boxes with no usable answer, as the step gate sees them. */
  const open = (labels: string[]) =>
    openRequired(
      labels.map((label, i) => ({
        frameId: 0,
        sig: `s${i}`,
        label,
        required: true,
        kind: 'single_choice' as const,
        options: YES_NO,
        answer: { id: `f${i}`, status: 'none' as const, reason: 'DeepSeek was not sure.' }
      })),
      new Set(labels.map((_, i) => `0|s${i}`))
    );

  it('each one gets an answer instead of "need you"', () => {
    const labels = [
      'Are you authorized to work in the United States? (SECU will not sponsor applicants for work visas)',
      'Have you ever been refused or denied bond coverage?',
      'Are you willing to relocate? Employees must be based in one of the following states: NC, SC, VA'
    ];
    const still = open(labels);
    expect(still).toHaveLength(3);
    const picks = still.map((f) => safeYesNo(f.label, f.options!));
    expect(picks.every((p) => !!p)).toBe(true);
    expect(picks.map((p) => p!.yes)).toEqual([true, false, true]);
  });
});

describe('V8-9 the chosen answer really lands on a Workday Yes / No box', () => {
  it('a radio group takes the last-resort pick and reads back', async () => {
    document.body.innerHTML = `<div data-automation-id="formField-bond">
      <fieldset><legend>Have you ever been refused or denied bond coverage? <abbr title="required">*</abbr></legend>
        <label><input type="radio" name="bond" value="y"> Yes</label>
        <label><input type="radio" name="bond" value="n"> No</label>
      </fieldset></div>`;
    const { refs } = await readForm(document);
    const ref = [...refs.values()][0]!;
    expect(ref.field.required).toBe(true);
    const safe = safeYesNo(ref.field.label, ref.field.options ?? []);
    expect(safe?.yes).toBe(false);
    const r = await fillField(ref, { id: ref.field.id, pick: [safe!.key] });
    expect(r.status).toBe('filled');
    expect(readFormSync(document)[0]!.field.current).toBe('No');
  });
});

/**
 * V8-10 Sourcewell on Workday (sourcewell.wd1.myworkdayjobs.com, Principal Information Security Engineer,
 * 2026-12-29): "Sourcewell is not hiring in the following states: California Colorado … Please answer "No" if:
 * You live in a state where Sourcewell is not hiring, and You are not willing to relocate…" was left to DeepSeek
 * and came back "Could not choose the option." with the box still showing "Select One" — although the profile
 * says Florida, which is not on the list. The question is answered from the profile now.
 */
const SOURCEWELL =
  'Sourcewell is not hiring in the following states: California Colorado Connecticut Illinois Maine Massachusetts ' +
  'New Jersey New York Oregon Rhode Island Vermont Washington Please answer "No" if: You live in a state where ' +
  'Sourcewell is not hiring, and You are not willing to relocate. By answering "No," your application may ' +
  'automatically be disqualified. Please answer "Yes" if: You live in a state where Sourcewell is hiring (any state ' +
  'not listed above), or You are willing to relocate.';

describe('V8-10 "we are not hiring in these states" is answered from the profile', () => {
  it('reads the states out of the question', () => {
    expect(statesNamed(SOURCEWELL)).toEqual(['CA', 'CO', 'CT', 'IL', 'ME', 'MA', 'NJ', 'NY', 'OR', 'RI', 'VT', 'WA']);
    // codes written as codes count too; an ordinary word never does
    expect(statesNamed('Employees must be based in one of: NC, SC, VA, GA')).toEqual(['NC', 'SC', 'VA', 'GA']);
    expect(statesNamed('We hire in or around Boston')).toEqual([]);
  });

  it('Florida is not on the list: Yes', () => {
    expect(hiringStatesAnswer(SOURCEWELL, { state: 'FL' })).toBe(true);
    expect(hiringStatesAnswer(SOURCEWELL, { location: 'Longwood, FL' })).toBe(true);
    expect(hiringStatesAnswer(SOURCEWELL, { location: 'Longwood, Florida, United States' })).toBe(true);
  });

  it('a state ON the list: only Yes when the profile is willing to relocate', () => {
    expect(hiringStatesAnswer(SOURCEWELL, { state: 'California' })).toBe(false);
    expect(hiringStatesAnswer(SOURCEWELL, { state: 'CA', willingToRelocate: 'No' })).toBe(false);
    expect(hiringStatesAnswer(SOURCEWELL, { state: 'CA', willingToRelocate: 'Yes' })).toBe(true);
  });

  it('a list of the states the employer DOES hire in is read the other way round', () => {
    const only = 'We can only hire in the following states: North Carolina, South Carolina, Virginia, Georgia.';
    expect(hiringStatesAnswer(only, { state: 'NC' })).toBe(true);
    expect(hiringStatesAnswer(only, { state: 'FL' })).toBe(false);
    expect(hiringStatesAnswer(only, { state: 'FL', willingToRelocate: 'Yes' })).toBe(true);
    const based = 'Are you willing to relocate? Employees must be based in one of the following states: NC, SC, VA, GA';
    expect(hiringStatesAnswer(based, { state: 'NC' })).toBe(true);
  });

  it('not that kind of question, or nothing in the profile: no answer from this rule', () => {
    expect(hiringStatesAnswer('Which state do you live in?', { state: 'FL' })).toBeNull();
    expect(hiringStatesAnswer('Are you willing to relocate?', { state: 'FL' })).toBeNull();
    expect(hiringStatesAnswer(SOURCEWELL, {})).toBeNull();
    expect(hiringStatesAnswer(SOURCEWELL, { state: 'Ontario' })).toBeNull();
  });

  it('the whole way: the fill pipeline picks "Yes" for a Florida profile', () => {
    expect(preferenceOption(SOURCEWELL, YES_NO, { state: 'FL' })).toBe('o1');
    expect(choiceFromProfile({ label: SOURCEWELL, options: YES_NO, meaning: null }, { state: 'FL' })).toBe('o1');
    expect(choiceFromProfile({ label: SOURCEWELL, options: YES_NO, meaning: null }, { state: 'CA' })).toBe('o2');
    // and the last resort no longer walks away from a question this long
    expect(safeYesNo(SOURCEWELL, YES_NO)?.yes).toBe(true);
  });

  it('a required box whose fill FAILED is still open work for the step (the retry pass sees it)', () => {
    const f = {
      frameId: 0,
      sig: 's1',
      label: SOURCEWELL,
      required: true,
      kind: 'single_choice' as const,
      options: YES_NO,
      answer: { id: 'f1', status: 'ok' as const, pick: ['o1'], source: 'profile' as const },
      fill: { id: 'f1', status: 'failed' as const, reason: 'Could not choose the option.', value: 'Select One | Select One' }
    };
    expect(openRequired([f], new Set(['0|s1'])).map((x) => x.label)).toEqual([SOURCEWELL]);
  });
});

/**
 * V8-11 "no empty form but the check said one empty field" (Sourcewell on Workday, 2026-12-30 01:25): step 1's
 * "Have you ever failed to be rehired, been asked to resign a position…" was answered, its fill failed, and when
 * it was filled again the box was GONE ("Field is gone (page changed).") — Workday had taken the question off the
 * page. The step went on without it (needYouNow ignores a box that is not on the page), the last page had "No
 * empty fields found", and the application was submitted — but the final count still said "1 need you".
 */
describe('V8-11 a box that left the page cannot need you', () => {
  const field = (over: Partial<PanelField> = {}): PanelField =>
    ({
      id: '0:f1',
      localId: 'f1',
      frameId: 0,
      sig: 's1',
      label: 'Have you ever failed to be rehired, been asked to resign a position, or been terminated?',
      required: true,
      kind: 'single_choice',
      options: YES_NO,
      answer: { id: '0:f1', status: 'ok', pick: ['o2'], source: 'profile' },
      fill: { id: 'f1', status: 'failed', reason: 'Field is gone (page changed).' },
      ...over
    }) as PanelField;

  it('a required box whose fill failed counts as "need you" — unless it left the page', () => {
    expect(finalCount([field()]).need).toBe(1);
    expect(finalCount([field({ gone: true, fill: { id: 'f1', status: 'skipped', reason: 'This box is not on the page any more (the site redrew or removed it).' } })])).toEqual({
      done: 0,
      check: 0,
      need: 0
    });
  });

  it('a box that IS on the page and shows a value does not need you either (as before)', () => {
    expect(finalCount([field({ current: 'No' })]).need).toBe(0);
  });

  it('the step gate leaves a box that is not on the page alone, and keeps the one that is empty', () => {
    const a = field();
    const b = field({ id: '0:f2', localId: 'f2', sig: 's2', label: 'Are you eligible to work in the United States?' });
    const need = needYouNow([a, b], new Set(['0|s1', '0|s2']), [{ frameId: 0, sig: 's2', current: '', invalid: false }]);
    expect(need.map((f) => f.sig)).toEqual(['s2']);
  });
});
