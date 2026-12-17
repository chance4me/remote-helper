/**
 * V5-116, V5-117: languages are English only; the log names the button a click pressed even when the page went
 * away ('Clicked "manual"' was "Autofill with Resume").
 */
import { describe, expect, it } from 'vitest';
import type { FormField } from 'resume-helper-shared';
import { isLanguageQuestion, languageAnswer, ruleAnswer } from '../src/autofill/rules';
import { actName } from '../src/bid/bid-runner';

const ctx = { profile: { name: 'Jane Doe', email: 'jane@example.com', fields: { ethnicity: 'Asian (Original China)', citizenship: 'US citizen' } }, coverLetter: null };
const field = (label: string, kind: FormField['kind'], options?: string[]): FormField =>
  ({ id: 'f1', label, kind, required: true, options: options?.map((t, i) => ({ k: `o${i + 1}`, t })) }) as FormField;

describe('V5-116 languages: English only (never Chinese)', () => {
  it('language questions are known; programming languages are not', () => {
    for (const l of ['Languages', 'What languages do you speak?', 'Language(s) spoken', 'Preferred language', 'Do you speak any other languages?', 'Are you bilingual?']) expect(isLanguageQuestion(l)).toBe(true);
    for (const l of ['Programming languages you know', 'Which coding language do you prefer?', 'Experience with large language models', 'Country']) expect(isLanguageQuestion(l)).toBe(false);
  });

  it('a list of languages: English, even for a profile of Chinese origin; several picks allowed: still only English', () => {
    const f = field('Languages', 'multi_choice', ['Chinese (Mandarin)', 'English and Chinese', 'English', 'Spanish']);
    expect(ruleAnswer(f, ctx)).toMatchObject({ status: 'ok', pick: ['o3'] });
    expect(languageAnswer(field('Language', 'single_choice', ['Mandarin', 'English (United States)', 'French']))).toEqual({ pick: ['o2'] });
  });

  it('"another language?" / "bilingual?" -> No; text boxes -> English', () => {
    expect(languageAnswer(field('Do you speak any other languages?', 'single_choice', ['Yes', 'No']))).toEqual({ pick: ['o2'] });
    expect(languageAnswer(field('Are you bilingual?', 'single_choice', ['Yes', 'No']))).toEqual({ pick: ['o2'] });
    expect(ruleAnswer(field('What languages do you speak fluently?', 'text'), ctx)).toMatchObject({ text: 'English' });
    expect(languageAnswer(field('Languages other than English', 'text'))).toEqual({ text: 'No, English only.' });
  });

  it('a proficiency list without "English" is left to DeepSeek (its rules say English, the highest level)', () => {
    expect(languageAnswer(field('Language proficiency', 'single_choice', ['Native', 'Fluent', 'Basic']))).toBeNull();
  });
});

describe('V5-117 the log names the button, not the inner action', () => {
  it('"manual" is "Autofill with Resume / Apply Manually" (the page check passes the real button text)', () => {
    expect(actName({ act: 'manual' })).toBe('Autofill with Resume / Apply Manually');
    expect(actName({ act: 'email-way' })).toBe('Sign in with email');
  });
});
