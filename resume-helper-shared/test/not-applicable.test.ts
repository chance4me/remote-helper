/**
 * V5-128: a text question that says what to write when it does not apply (Virta Health on Ashby, 2026-12-07:
 * "If you have no familial relationships please write 'n/a'."). DeepSeek's "n/a" was thrown away as "not sure" and
 * the required box stayed empty.
 */
import { describe, expect, it } from 'vitest';
import { checkAnswers, notApplicableWord, type FormField } from '../src';

const VIRTA =
  "If you have a familial relationship to a current Virta employee, please provide their name, your relationship to them, and any additional details you believe are relevant. If you have no familial relationships please write 'n/a'.";

describe('V5-128 the words a question asks for when it does not apply', () => {
  it('reads them as the question writes them', () => {
    expect(notApplicableWord(VIRTA)).toBe('n/a');
    expect(notApplicableWord('Were you referred by a current employee? If so, give their name. If not, please enter N/A.')).toBe('N/A');
    expect(notApplicableWord('Referrer name (N/A if none)')).toBe('N/A');
    expect(notApplicableWord('List any non-compete agreements. If none, type “None”.')).toBe('None');
    expect(notApplicableWord('Please list relatives working here; otherwise write NA')).toBe('NA');
    expect(notApplicableWord('If this does not apply to you, write "Not applicable".')).toBe('Not applicable');
  });

  it('no such words: null (never a guess)', () => {
    expect(notApplicableWord('Why do you want to work at Virta?')).toBeNull();
    expect(notApplicableWord('Please write a short summary of your experience with Kubernetes.')).toBeNull();
    expect(notApplicableWord('Do you have any relatives at Virta?')).toBeNull();
    expect(notApplicableWord('Name of your current manager')).toBeNull();
  });

  it('DeepSeek answers "n/a", "None", "No" or null: the question\'s own words; a real answer stays', () => {
    const f: FormField = { id: 'f1', kind: 'textarea', label: VIRTA, required: true } as FormField;
    for (const v of ['n/a', 'N/A', 'None', 'No', null, 'not applicable.']) {
      expect(checkAnswers([f], { f1: v })[0]).toMatchObject({ status: 'ok', text: 'n/a' });
    }
    expect(checkAnswers([f], { f1: 'Jane Doe, my sister, works in Sales.' })[0]).toMatchObject({ status: 'ok', text: 'Jane Doe, my sister, works in Sales.' });
    // a question that does not say: "n/a" is still no answer
    const g: FormField = { id: 'f2', kind: 'text', label: 'Why Virta?', required: true } as FormField;
    expect(checkAnswers([g], { f2: 'n/a' })[0]!.status).toBe('none');
  });
});
