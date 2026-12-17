import { describe, expect, it } from 'vitest';
import {
  answerFromMemory,
  buildApplyContext,
  buildQuestionMessage,
  checkAnswers,
  cleanLabel,
  detectMeaning,
  extractJsonObject,
  findMemory,
  isJobSpecific,
  matchOption,
  profileValue,
  questionKey,
  recipeKeys,
  type FormField
} from '../src/autofill';

const gender: FormField = {
  id: 'f1',
  kind: 'single_choice',
  label: 'Gender',
  required: true,
  options: [
    { k: 'o1', t: 'Male' },
    { k: 'o2', t: 'Female' },
    { k: 'o3', t: 'Decline to self-identify' }
  ]
};

describe('V3-33 matchOption: free text -> the site option', () => {
  it('Man -> Male, Woman -> Female, decline phrases', () => {
    expect(matchOption('Man', gender.options!)).toBe('o1');
    expect(matchOption('woman', gender.options!)).toBe('o2');
    expect(matchOption('Prefer not to say', gender.options!)).toBe('o3');
  });
  it('Yes -> "Yes, I am authorized…"; unclear -> null', () => {
    const opts = [
      { k: 'o1', t: 'Yes, I am authorized to work in the US' },
      { k: 'o2', t: 'No, I am not authorized' }
    ];
    expect(matchOption('Yes', opts)).toBe('o1');
    expect(matchOption('No', opts)).toBe('o2');
    expect(matchOption('Maybe later', opts)).toBeNull();
  });
  it('countries', () => {
    const opts = [
      { k: 'o1', t: 'Canada' },
      { k: 'o2', t: 'United States of America' }
    ];
    expect(matchOption('USA', opts)).toBe('o2');
    expect(matchOption('United States', opts)).toBe('o2');
  });
});

describe('V3-32 checkAnswers', () => {
  const fields: FormField[] = [
    gender,
    { id: 'f2', kind: 'text', label: 'Why do you want this job?', required: false },
    { id: 'f3', kind: 'checkbox', label: 'I agree to the privacy policy', required: true },
    { id: 'f4', kind: 'multi_choice', label: 'Skills', required: false, options: [{ k: 'o1', t: 'Excel' }, { k: 'o2', t: 'Power BI' }, { k: 'o3', t: 'SQL' }] },
    { id: 'f5', kind: 'single_choice', label: 'Sponsorship?', required: true, options: [{ k: 'o1', t: 'Yes' }, { k: 'o2', t: 'No' }] },
    { id: 'f6', kind: 'text', label: 'Salary', required: true }
  ];
  it('keys, text, checkbox, multi; text for a choice is matched; invalid key rejected; None', () => {
    const r = checkAnswers(fields, { f1: 'Man', f2: 'Because…', f3: 'on', f4: ['o2', 'o3'], f5: 'o9', f6: 'None' });
    const by = Object.fromEntries(r.map((a) => [a.id, a]));
    expect(by.f1).toMatchObject({ status: 'ok', pick: ['o1'] });
    expect(by.f2).toMatchObject({ status: 'ok', text: 'Because…' });
    expect(by.f3).toMatchObject({ status: 'ok', pick: ['on'] });
    expect(by.f4).toMatchObject({ status: 'ok', pick: ['o2', 'o3'] });
    expect(by.f5.status).toBe('invalid');
    expect(by.f6.status).toBe('none');
  });
  it('accepts {"pick": [...]} objects and ignores missing ids', () => {
    const r = checkAnswers([gender], { f1: { pick: ['o2'] } });
    expect(r[0]).toMatchObject({ status: 'ok', pick: ['o2'] });
    expect(checkAnswers([gender], {})[0]!.status).toBe('none');
  });
});

describe('extractJsonObject', () => {
  it('reads fenced / chatty answers and nested braces in strings', () => {
    expect(extractJsonObject('Sure!\n```json\n{"f1":"o1","f2":"a {b} c"}\n```')).toEqual({ f1: 'o1', f2: 'a {b} c' });
    expect(extractJsonObject('no json')).toBeNull();
  });
});

describe('V3-30 detectMeaning + profileValue', () => {
  const profile = { name: 'Jane Q Doe', email: 'jane@example.com', fields: { phone: '555-0100', city: 'Austin' } };
  it('contact fields by label / autocomplete / type', () => {
    expect(detectMeaning('First Name *')).toBe('firstName');
    expect(detectMeaning('Last Name')).toBe('lastName');
    expect(detectMeaning('Email address')).toBe('email');
    expect(detectMeaning('anything', { autocomplete: 'family-name' })).toBe('lastName');
    expect(detectMeaning('Phone', { type: 'tel' })).toBe('phone');
    expect(detectMeaning('LinkedIn Profile')).toBe('linkedin');
    expect(detectMeaning('Company name')).toBeNull();
    expect(detectMeaning('What are your compensation expectations?')).toBeNull();
    expect(detectMeaning('Emergency contact phone')).toBeNull();
  });
  it('values from the profile, with name fallbacks', () => {
    expect(profileValue('firstName', profile)).toBe('Jane');
    expect(profileValue('lastName', profile)).toBe('Doe');
    expect(profileValue('email', profile)).toBe('jane@example.com');
    expect(profileValue('city', profile)).toBe('Austin');
  });
});

describe('V3-31 answer memory', () => {
  const memory = [
    { questionKey: questionKey('Are you legally authorized to work in the United States?'), question: 'q', kind: 'single_choice' as const, answer: 'Yes' },
    { questionKey: questionKey('Gender'), question: 'Gender', kind: 'single_choice' as const, answer: 'Male' }
  ];
  it('same and similar wording match; job-specific never reused', () => {
    expect(findMemory('Are you legally authorized to work in the United States? *', memory)?.answer).toBe('Yes');
    expect(findMemory('Are you authorized to work in the United States?', memory)?.answer).toBe('Yes');
    expect(findMemory('Why do you want to work at Acme?', memory, 'Acme')).toBeNull();
    expect(isJobSpecific('Why are you interested in this role?')).toBe(true);
    expect(isJobSpecific('Do you need visa sponsorship?')).toBe(false);
  });
  it('saved option text is re-matched to the new page options', () => {
    const f: FormField = { ...gender, options: [{ k: 'o1', t: 'Female' }, { k: 'o2', t: 'Male' }] };
    expect(answerFromMemory(f, memory[1]!)).toMatchObject({ status: 'ok', pick: ['o2'], source: 'memory' });
  });
});

describe('V3-20 messages', () => {
  it('context has job, company, applicant, resume, rules; no "undefined"', () => {
    const text = buildApplyContext({
      job: { title: 'Analyst', company: 'Acme', description: 'Do things', salaryText: '$100K' },
      company: { foundedYear: 2015, sizeRaw: '51-200' },
      profile: { name: 'Jane Doe', email: 'j@x.com', fields: { gender: 'Woman', autofillNotes: 'Prefers remote' } },
      resume: { summary: 'S' }
    });
    for (const part of ['Title: Analyst', 'Company: Acme', 'Founded: 2015', 'Employees: 51-200', 'gender: Woman', 'Prefers remote', '"summary":"S"', 'RULES', 'ANSWER EVERY OTHER QUESTION', 'Never make up a link']) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('undefined');
  });
  it('question message lists options as key -> text', () => {
    const m = buildQuestionMessage([gender]);
    expect(m).toContain('"options":{"o1":"Male","o2":"Female","o3":"Decline to self-identify"}');
  });
});

describe('labels + recipe keys', () => {
  it('cleanLabel', () => {
    expect(cleanLabel('  Last Name *')).toBe('Last Name');
    expect(cleanLabel('Phone (optional)')).toBe('Phone');
  });
  it('recipe keys: host first, then platform', () => {
    expect(recipeKeys('https://boards.greenhouse.io/acme/jobs/1')).toEqual(['host:boards.greenhouse.io', 'platform:greenhouse']);
    expect(recipeKeys('https://www.acme.com/careers')).toEqual(['host:acme.com']);
  });
});

import { isCountryCodeLabel, nationalPhone } from '../src/autofill';
describe('phone without the country code', () => {
  it('strips +1 / other codes and formats US numbers', () => {
    expect(nationalPhone('+1 323-375-4386')).toBe('(323) 375-4386');
    expect(nationalPhone('+13233754386')).toBe('(323) 375-4386');
    expect(nationalPhone('323.375.4386')).toBe('(323) 375-4386');
    expect(nationalPhone('+44 7700 900123')).toBe('7700 900123');
    expect(isCountryCodeLabel('Country Code')).toBe(true);
    expect(isCountryCodeLabel('Phone country code *')).toBe(true);
    expect(isCountryCodeLabel('Country')).toBe(false);
  });
});

describe('link questions', () => {
  it('LinkedIn / GitHub / website / portfolio are links; other text questions are not', async () => {
    const { isLinkQuestion } = await import('../src/autofill');
    expect(isLinkQuestion({ label: 'LinkedIn Profile', kind: 'text' })).toBe(true);
    expect(isLinkQuestion({ label: 'GitHub URL', kind: 'url' })).toBe(true);
    expect(isLinkQuestion({ label: 'Website / portfolio', kind: 'text' })).toBe(true);
    expect(isLinkQuestion({ label: 'Why do you want to work here?', kind: 'textarea' })).toBe(false);
    expect(isLinkQuestion({ label: 'City', kind: 'text' })).toBe(false);
  });
});

describe('V41-03 every link / URL question counts as a link (Lever LINKS, Rippling)', () => {
  it('Twitter, Other website, LinkedIn Link, Website link, url fields; not "How did you hear about us"', async () => {
    const { isLinkQuestion } = await import('../src/autofill');
    for (const label of ['Twitter URL', 'Other website', 'LinkedIn Link', 'Website link', 'Portfolio URL', 'Personal blog']) expect(isLinkQuestion({ label, kind: 'text' })).toBe(true);
    expect(isLinkQuestion({ label: 'Anything', kind: 'url' })).toBe(true);
    expect(isLinkQuestion({ label: 'How did you hear about this job? (link to the posting)', kind: 'text' })).toBe(false);
    expect(isLinkQuestion({ label: 'Current company', kind: 'text' })).toBe(false);
  });
});
