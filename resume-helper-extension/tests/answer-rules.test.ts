import { describe, expect, it } from 'vitest';
import { US_STATES, type FormField } from 'resume-helper-shared';
import { cleanAnswer, countryCodeOption, phoneFor, ruleAnswer, type RuleContext } from '../src/autofill/rules';

const ctx: RuleContext = {
  profile: {
    name: 'Jane Doe',
    email: 'jane@outlook.com',
    fields: { phone: '+1 (323) 375-4386', linkedin: 'https://linkedin.com/in/jane', state: 'FL', city: 'Longwood', country: 'United States', expectedSalary: '$150,000' }
  },
  coverLetter: null
};
const field = (patch: Partial<FormField>): FormField => ({ id: 'f1', kind: 'text', label: 'x', required: false, ...patch });
const opts = (texts: string[]) => texts.map((t, i) => ({ k: `o${i + 1}`, t }));

describe('V5-21 links and GPA only when required (#1, #11)', () => {
  it('an optional LinkedIn / website / Twitter box stays empty even when the profile has it; a required one is filled', () => {
    expect(ruleAnswer(field({ label: 'LinkedIn Profile', meaning: 'linkedin' }), ctx)).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(field({ label: 'Twitter' }), ctx)).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(field({ label: 'LinkedIn Profile', meaning: 'linkedin', required: true }), ctx)).toMatchObject({ status: 'ok', text: 'https://linkedin.com/in/jane', source: 'profile' });
  });
  it('an optional GPA stays empty; a required GPA goes on (resume / DeepSeek, never made up)', () => {
    expect(ruleAnswer(field({ label: 'Cumulative GPA' }), ctx)).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(field({ label: 'Cumulative GPA', required: true }), ctx)).toBeNull();
  });
});

describe('V5-22 phone numbers (#2)', () => {
  it('national number in digits; the box asking for the country code gets the full number', () => {
    expect(ruleAnswer(field({ label: 'Phone', kind: 'tel', meaning: 'phone', required: true }), ctx)).toMatchObject({ text: '3233754386' });
    expect(phoneFor({ label: 'Phone (include country code)' }, '+1 (323) 375-4386')).toBe('+1 (323) 375-4386');
    expect(phoneFor({ label: 'Phone', hasCountryCode: true }, '+1 (323) 375-4386')).toBe('3233754386');
  });
  it('an optional home / work phone stays empty; a required one gets the mobile number', () => {
    expect(ruleAnswer(field({ label: 'Home Phone', kind: 'tel', meaning: 'phone' }), ctx)).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(field({ label: 'Home Phone', kind: 'tel', meaning: 'phone', required: true }), ctx)).toMatchObject({ status: 'ok', text: '3233754386' });
  });
  it('country-code dropdown and phone type from the profile', () => {
    const cc = opts(['Canada (+1)', 'United Kingdom (+44)', 'United States (+1)']);
    expect(countryCodeOption(cc, ctx.profile.fields)).toBe('o3');
    expect(ruleAnswer(field({ label: 'Country Phone Code', kind: 'single_choice', options: cc }), ctx)).toMatchObject({ pick: ['o3'] });
    expect(ruleAnswer(field({ label: 'Phone Device Type', kind: 'single_choice', options: opts(['Landline', 'Mobile', 'Fax']) }), ctx)).toMatchObject({ pick: ['o2'] });
  });
});

describe('V5-23 state, salary, cleaning (#3, #7)', () => {
  it('a State dropdown picks "FL - Florida" from the profile; a search box gets "Florida"', () => {
    const states = opts(Object.entries(US_STATES).map(([c, n]) => `${c} - ${n}`));
    const r = ruleAnswer(field({ label: 'State', kind: 'single_choice', meaning: 'state', options: states, required: true }), ctx);
    expect(states.find((o) => o.k === (r as { pick: string[] }).pick[0])!.t).toBe('FL - Florida');
    expect(ruleAnswer(field({ label: 'State', kind: 'search_choice', meaning: 'state' }), ctx)).toMatchObject({ text: 'Florida' });
    expect(ruleAnswer(field({ label: 'City', kind: 'search_choice', meaning: 'city' }), ctx)).toMatchObject({ text: 'Longwood, Florida, United States' });
  });
  it('salary: digits only, from the profile or from DeepSeek\'s answer', () => {
    expect(ruleAnswer(field({ label: 'Desired salary', required: true }), ctx)).toMatchObject({ text: '150000' });
    const f = field({ label: 'Salary expectations', kind: 'text' });
    expect(cleanAnswer(f, { id: 'f1', status: 'ok', text: '$170,000–$185,000', source: 'ai' })).toMatchObject({ text: '170000' });
    expect(cleanAnswer(f, { id: 'f1', status: 'ok', text: '$160K', source: 'memory' })).toMatchObject({ text: '160000' });
  });
  it('no dash punctuation in written answers; emails / links / profile values untouched', () => {
    expect(cleanAnswer(field({ kind: 'textarea', label: 'Why us?' }), { id: 'f1', status: 'ok', text: 'I love it — truly.', source: 'ai' })).toMatchObject({ text: 'I love it, truly.' });
    expect(cleanAnswer(field({ kind: 'email', label: 'Email' }), { id: 'f1', status: 'ok', text: 'a-b@x.com', source: 'ai' })).toMatchObject({ text: 'a-b@x.com' });
    expect(cleanAnswer(field({ kind: 'text', label: 'Name' }), { id: 'f1', status: 'ok', text: 'Mary - Jane', source: 'profile' })).toMatchObject({ text: 'Mary - Jane' });
  });
});

describe('V5-31 what an upload box is for (#5)', async () => {
  const { uploadPurpose } = await import('../src/autofill/rules');
  it('by its label first, then by what is around it', () => {
    expect(uploadPurpose({ label: 'Resume/CV' })).toBe('resume');
    expect(uploadPurpose({ label: 'Cover Letter' })).toBe('cover');
    expect(uploadPurpose({ label: 'Attach', hint: 'cover_letter Cover Letter Attach Dropbox Google Drive Enter manually' })).toBe('cover');
    expect(uploadPurpose({ label: 'Upload file', section: 'Résumé' })).toBe('resume');
    expect(uploadPurpose({ label: 'Transcript' })).toBe('other');
    expect(uploadPurpose({ label: 'Additional documents' })).toBe('other');
    expect(uploadPurpose({ label: 'Upload either DOC, DOCX, HTML, PDF, or TXT file types (5MB max)' })).toBe('unknown');
  });
  it('an optional cover letter text box stays empty; a required one gets the letter', async () => {
    const { ruleAnswer } = await import('../src/autofill/rules');
    const c = { ...ctx, coverLetter: 'Dear Hiring Manager — hello.' };
    expect(ruleAnswer(field({ kind: 'textarea', label: 'Cover letter' }), c)).toMatchObject({ status: 'none', optional: true });
    expect(ruleAnswer(field({ kind: 'textarea', label: 'Cover letter', required: true }), c)).toMatchObject({ status: 'ok', text: 'Dear Hiring Manager, hello.' });
  });
});
