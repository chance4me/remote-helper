import { describe, expect, it } from 'vitest';
import {
  CA_PROVINCES,
  US_STATES,
  allowsMany,
  checkAnswers,
  isGpaQuestion,
  isLinkQuestion,
  isPhoneTypeQuestion,
  isPlaceholderOption,
  isPlaceholderText,
  isSalaryQuestion,
  isSecondaryPhone,
  matchOption,
  matchState,
  noDashes,
  phoneCountryCode,
  phoneDigits,
  profileSalary,
  salaryBound,
  salaryDigits,
  stateName,
  stateOf,
  type FieldOption,
  type FormField
} from '../src/index';

const opts = (texts: string[]): FieldOption[] => texts.map((t, i) => ({ k: `o${i + 1}`, t }));
const keyOf = (o: FieldOption[], text: string) => o.find((x) => x.t === text)!.k;

describe('V5-10 "nothing chosen yet" placeholders (#6)', () => {
  it('placeholder texts', () => {
    for (const t of ['-- No answer --', 'Select One', 'Please select', 'Select...', 'Select…', '-- Select --', 'Make a selection', 'Choose your answer', 'Select a state', 'Pick one', '—', '', 'Please Select One', 'Select an option', 'No selection']) {
      expect(isPlaceholderText(t), t).toBe(true);
    }
    for (const t of ['Yes', 'No', 'Florida', 'None', "Bachelor's degree", 'Select file', 'Choose File', 'Select date', '7+ years', 'I understand']) {
      expect(isPlaceholderText(t), t).toBe(false);
    }
  });
  it('placeholder <option>s (JazzHR "resumator_no_selection", empty values, "-- x --" first options)', () => {
    expect(isPlaceholderOption('-- No answer --', 'resumator_no_selection', 0)).toBe(true);
    expect(isPlaceholderOption('Choose…', '', 0)).toBe(true);
    expect(isPlaceholderOption('--', 'x', 0)).toBe(true);
    expect(isPlaceholderOption('--- Pick a degree ---', 'pick', 0)).toBe(true);
    expect(isPlaceholderOption('Yes', 'Yes', 1)).toBe(false);
    expect(isPlaceholderOption('United States', 'US', 0)).toBe(false);
    expect(isPlaceholderOption('No', null, 2)).toBe(false);
  });
});

describe('V5-11 states and provinces (#3)', () => {
  const states = Object.entries(US_STATES).map(([c, n]) => `${c} - ${n}`);
  it('codes, names and mixed forms are one state', () => {
    expect(stateOf('FL')).toEqual({ code: 'fl', name: 'florida' });
    expect(stateOf('Florida (FL)')).toEqual({ code: 'fl', name: 'florida' });
    expect(stateOf('US-FL')).toEqual({ code: 'fl', name: 'florida' });
    expect(stateOf('fl - florida')).toEqual({ code: 'fl', name: 'florida' });
    expect(stateName('on')).toBe('Ontario');
    expect(stateName('Washington DC')).toBe('District of Columbia');
    expect(stateOf('Longwood')).toBeNull();
    expect(Object.keys(CA_PROVINCES)).toHaveLength(13);
  });
  it('"FL" picks "FL - Florida", "Florida" or "FL" in whatever form the site uses', () => {
    const a = opts(states);
    expect(matchState('FL', a)).toBe(keyOf(a, 'FL - Florida'));
    expect(matchOption('Florida', a)).toBe(keyOf(a, 'FL - Florida'));
    const names = opts(Object.values(US_STATES));
    expect(matchOption('FL', names)).toBe(keyOf(names, 'Florida'));
    const codes = opts(Object.keys(US_STATES));
    expect(matchOption('Florida', codes)).toBe(keyOf(codes, 'FL'));
    const paren = opts(Object.entries(US_STATES).map(([c, n]) => `${n} (${c})`));
    expect(matchOption('FL', paren)).toBe(keyOf(paren, 'Florida (FL)'));
  });
  it('Virginia is not West Virginia; Kansas is not Arkansas; a non-state list is left alone', () => {
    const names = opts(Object.values(US_STATES));
    expect(matchOption('VA', names)).toBe(keyOf(names, 'Virginia'));
    expect(matchOption('WV', names)).toBe(keyOf(names, 'West Virginia'));
    expect(matchOption('KS', names)).toBe(keyOf(names, 'Kansas'));
    expect(matchOption('AR', names)).toBe(keyOf(names, 'Arkansas'));
    expect(matchState('OK', opts(['OK', 'Not OK']))).toBeNull();
  });
});

describe('V5-12 salary digits (#7)', () => {
  it('salary questions', () => {
    for (const l of ['Desired Salary', 'What are your salary expectations?', 'This is a W2 position. Be prepared to provide your salary requirements.*', 'Compensation expectations', 'Expected annual base salary (USD)', 'Salary']) {
      expect(isSalaryQuestion(l), l).toBe(true);
    }
    for (const l of ['Salary currency', 'Pay frequency', 'Are you comfortable with the salary range of the role?', 'Phone']) expect(isSalaryQuestion(l), l).toBe(false);
    expect(salaryBound('Minimum salary')).toBe('min');
    expect(salaryBound('Salary to')).toBe('max');
  });
  it('digits only: no $, commas, K or ranges', () => {
    expect(salaryDigits('$160K')).toBe('160000');
    expect(salaryDigits('160K')).toBe('160000');
    expect(salaryDigits('$170,000–$185,000')).toBe('170000');
    expect(salaryDigits('$170,000–$185,000', 'last')).toBe('185000');
    expect(salaryDigits('$150000')).toBe('150000');
    expect(salaryDigits('USD 120k-140k')).toBe('120000');
    expect(salaryDigits('$75/hr')).toBe('75');
    expect(salaryDigits('negotiable')).toBeNull();
    expect(profileSalary({ expectedSalary: '$150,000', salaryMin: '140000', salaryMax: '170000' })).toBe('150000');
    expect(profileSalary({ salaryMin: '140k', salaryMax: '170k' }, 'max')).toBe('170000');
    expect(profileSalary({})).toBeNull();
  });
});

describe('V5-13 phone numbers (#2)', () => {
  it('national number, digits only', () => {
    expect(phoneDigits('+1 (323) 375-4386')).toBe('3233754386');
    expect(phoneDigits('(323) 375-4386')).toBe('3233754386');
    expect(phoneDigits('13233754386')).toBe('3233754386');
    expect(phoneDigits('+44 7700 900123')).toBe('7700900123');
    expect(phoneCountryCode('+44 7700 900123')).toBe('44');
    expect(phoneCountryCode('(323) 375-4386')).toBe('1');
  });
  it('home / work / other phones are secondary; phone type questions', () => {
    for (const l of ['Home Phone', 'Work phone number', 'Other Phone', 'Phone 2', 'Alternate phone']) expect(isSecondaryPhone(l), l).toBe(true);
    for (const l of ['Phone', 'Mobile phone', 'Cell Phone Number', 'Phone number*']) expect(isSecondaryPhone(l), l).toBe(false);
    expect(isPhoneTypeQuestion('Phone Device Type')).toBe(true);
    expect(isPhoneTypeQuestion('Phone')).toBe(false);
  });
});

describe('V5-14 GPA, links, multi-choice (#1, #8, #11)', () => {
  it('GPA and social link questions', () => {
    expect(isGpaQuestion('Cumulative GPA (if applicable)')).toBe(true);
    expect(isGpaQuestion('Undergraduate grade point average')).toBe(true);
    expect(isGpaQuestion('Graduation date')).toBe(false);
    expect(isLinkQuestion({ label: 'Facebook profile', kind: 'text', meaning: null })).toBe(true);
    expect(isLinkQuestion({ label: 'Instagram', kind: 'text', meaning: null })).toBe(true);
  });
  it('one pick unless the question says "select all that apply" (no "7+ years" AND "5–6 years")', () => {
    const years = opts(['7+ years', '5-6 years', '3-4 years']);
    const f: FormField = { id: 'q1', kind: 'multi_choice', label: 'How many years of professional software engineering experience do you have building production systems?', required: true, options: years };
    expect(allowsMany(f.label, years)).toBe(false);
    expect(allowsMany('Experience', years)).toBe(false); // the options exclude each other
    expect(allowsMany('Skills', opts(['Excel', 'Power BI', 'SQL']))).toBe(true);
    expect(checkAnswers([f], { q1: ['o1', 'o2'] })[0]).toMatchObject({ status: 'ok', pick: ['o1'] });
    const all = { ...f, label: 'Which of these have you used? (Select all that apply)' };
    expect(checkAnswers([all], { q1: ['o1', 'o2'] })[0]).toMatchObject({ status: 'ok', pick: ['o1', 'o2'] });
  });
});

describe('V5-15 no dash punctuation in written text', () => {
  it('em / en dashes and spaced hyphens become commas; hyphens inside words stay', () => {
    expect(noDashes('I am a full-time engineer — I love T-Mobile.')).toBe('I am a full-time engineer, I love T-Mobile.');
    expect(noDashes('Built it—fast.')).toBe('Built it, fast.');
    expect(noDashes('Python - Go - Rust')).toBe('Python, Go, Rust');
    expect(noDashes('5–6 years, 2019 - 2021')).toBe('5 to 6 years, 2019 to 2021');
    expect(noDashes('- first\n- second')).toBe('first\nsecond');
    expect(noDashes('See https://x.com/a-b and e-commerce.')).toBe('See https://x.com/a-b and e-commerce.');
    expect(noDashes('Done — .')).toBe('Done.');
  });
});
