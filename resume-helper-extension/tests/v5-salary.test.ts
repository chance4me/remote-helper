/**
 * V5-169 The salary rule of the reference extension on the form (resume-helper-extension-ref/prompt-autofill.txt
 * "Salary Rule"). Every salary box got the expected salary ("150000") whatever the job paid; now the profile's Salary
 * min to max is weighed against the job's range ("$102K/yr - $204K/yr", or the range its description states):
 * the middle of where they meet; no overlap: the expected salary; no expected salary: the middle of the job's range.
 * - a box: that amount, in the period the question asks (per hour / per year), else the job's period;
 *   a "minimum" box the low end, a "maximum" box the high end;
 * - a list of bands ("$140k - $160k", "$170k+", "Less than $45,000"): the band that holds it;
 * - a Workday list whose options were not read: the amount (its band is found when the list opens);
 * - "Desired Salary Type" (Hourly / Yearly): the period;
 * - "The base salary for this role is $145,000-$180,000. Is this within range …?": Yes when it meets the profile's.
 */
import { describe, expect, it } from 'vitest';
import type { FormField } from 'resume-helper-shared';
import { ruleAnswer, salaryAnswer, type RuleContext } from '../src/autofill/rules';

const opts = (texts: string[]) => texts.map((t, i) => ({ k: `o${i + 1}`, t }));
const field = (patch: Partial<FormField>): FormField => ({ id: 'f1', kind: 'text', label: 'x', required: true, ...patch });
const fields = { salaryMin: '120000', salaryMax: '200000', expectedSalary: '$150,000', salaryUnit: 'annual', city: 'Longwood', state: 'FL' };
const ctxFor = (salaryText: string | null, description = 'Build things.', f: Record<string, string> = fields): RuleContext => ({
  profile: { name: 'Pat Lee', email: 'pat@outlook.com', fields: f },
  coverLetter: null,
  job: { salaryText, description }
});
const text = (label: string, ctx: RuleContext, patch: Partial<FormField> = {}) => ruleAnswer(field({ label, ...patch }), ctx);
const pickText = (f: FormField, ctx: RuleContext) => {
  const r = ruleAnswer(f, ctx) as { status: string; pick?: string[] } | null;
  return r?.status === 'ok' && r.pick?.length ? f.options!.find((o) => o.k === r.pick![0])!.t : null;
};

describe('V5-169 a salary box gets the amount of the rule', () => {
  it("the reference's example: profile 120K to 200K, job $102K/yr - $204K/yr: 160000 (not the expected 150000)", () => {
    expect(text('Desired salary', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ status: 'ok', text: '160000', source: 'profile' });
    expect(text('What are your salary expectations?', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '160000' });
    expect(text('What is your desired Total Annual Compensation?', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '160000' });
    expect(text('Expected salary', ctxFor('CA$180K/yr - CA$250K/yr'))).toMatchObject({ text: '190000' });
  });
  it('no overlap: the expected salary; no expected salary either: the middle of the job\'s range', () => {
    expect(text('Desired salary', ctxFor('$80K/yr - $100K/yr'))).toMatchObject({ text: '150000' });
    expect(text('Desired salary', ctxFor('$80K/yr - $100K/yr', '', { salaryMin: '120000', salaryMax: '200000' }))).toMatchObject({ text: '90000' });
  });
  it('no range in the job: the expected salary (as before); the range the description states counts', () => {
    expect(text('Desired salary', ctxFor(null))).toMatchObject({ text: '150000' });
    expect(text('Desired salary', { profile: { name: 'Pat Lee', email: 'pat@outlook.com', fields }, coverLetter: null })).toMatchObject({ text: '150000' });
    expect(text('Desired salary', ctxFor(null, 'Base salary range: $180,000–$250,000 base, plus equity.'))).toMatchObject({ text: '190000' });
    // nothing in the profile and nothing in the job: no rule answer (no number is made up)
    expect(text('Desired salary', ctxFor(null, '', {}))).toBeNull();
  });
  it('the period: the one the question asks, else the job\'s', () => {
    // $50 to $60 an hour = 104,000 to 124,800 a year; it meets the profile at 120,000 to 124,800: 122,400 a year = 59 an hour
    expect(text('Desired salary', ctxFor('$50/hr - $60/hr'))).toMatchObject({ text: '59' });
    expect(text('What is your desired annual compensation?', ctxFor('$50/hr - $60/hr'))).toMatchObject({ text: '122000' });
    expect(text('What is your desired hourly rate?', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '77' });
    expect(text('What is your desired Annual Salary or Hourly Wage?', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '160000' });
  });
  it('a minimum box gets the low end, a maximum box the high end', () => {
    expect(text('What is your minimum required yearly salary (in USD) to consider this position?', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '120000' });
    expect(text('Desired salary range (minimum)', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '120000' });
    expect(text('Desired salary range (maximum)', ctxFor('$102K/yr - $204K/yr'))).toMatchObject({ text: '200000' });
    // the job pays more: they meet at 180K to 200K
    expect(text('Desired salary range (minimum)', ctxFor('$180K/yr - $250K/yr'))).toMatchObject({ text: '180000' });
  });
  it('currency boxes and other questions are no amount questions', () => {
    expect(salaryAnswer(field({ label: 'Desired Salary Currency' }), ctxFor('$102K/yr - $204K/yr'))).toBeNull();
    expect(salaryAnswer(field({ label: 'What currency is your desired salary in?' }), ctxFor('$102K/yr - $204K/yr'))).toBeNull();
    expect(salaryAnswer(field({ label: 'Years of experience' }), ctxFor('$102K/yr - $204K/yr'))).toBeNull();
    expect(salaryAnswer(field({ label: 'Salary expectations (please include the currency)' }), ctxFor('$102K/yr - $204K/yr'))).toEqual({ text: '160000' });
  });
});

describe('V5-169 a list of salary bands gets the band that holds the amount', () => {
  const ACTIVEPROSPECT = opts(['Select...', '$100k - $120k', '$120k - $140k', '$140k - $160k', '$160k - $170k', '$170k+']);
  const GREENHOUSE = opts(Array.from({ length: 30 }, (_, i) => `$${(i * 10_000).toLocaleString('en-US')} – $${((i + 1) * 10_000).toLocaleString('en-US')}`));
  const JOBVITE = opts(['Less than $45,000', '$45,000-$55,000', '$55,000-$65,000', '$65,000-$75,000', '$75,000-$85,000', '$85,000-$95,000', '$95,000-$105,000', '$105,000-$115,000', '$115,000-$125,000', '$125,000-$150,000', '$150,000+']);

  it('a dropdown: 160000 is "$160k - $170k"; with no job range the expected 150000 is "$140k - $160k"', () => {
    const f = field({ label: 'What is your desired salary range?', kind: 'single_choice', options: ACTIVEPROSPECT });
    expect(pickText(f, ctxFor('$102K/yr - $204K/yr'))).toBe('$160k - $170k');
    expect(pickText(f, ctxFor(null))).toBe('$140k - $160k');
    expect(pickText(f, ctxFor('$180K/yr - $250K/yr'))).toBe('$170k+');
  });
  it('Greenhouse\'s $10,000 bands and Jobvite\'s "Less than" / "+" bands', () => {
    expect(pickText(field({ label: 'Desired Compensation Range:', kind: 'single_choice', options: GREENHOUSE }), ctxFor('$102K/yr - $204K/yr'))).toBe('$160,000 – $170,000');
    expect(pickText(field({ label: 'Salary expectations', kind: 'single_choice', options: JOBVITE }), ctxFor('$102K/yr - $204K/yr'))).toBe('$150,000+');
    expect(pickText(field({ label: 'Salary expectations', kind: 'single_choice', options: JOBVITE }), ctxFor(null, '', { salaryMin: '30000', salaryMax: '40000' }))).toBe('Less than $45,000');
    // no overlap and no expected salary: the middle of the job's range (90000)
    expect(pickText(field({ label: 'Salary expectations', kind: 'single_choice', options: JOBVITE }), ctxFor('$80K/yr - $100K/yr', '', { salaryMin: '30000', salaryMax: '40000' }))).toBe('$85,000-$95,000');
  });
  it('a list whose options were not read (Workday): the amount, its band is picked when the list opens; a list cut short too', () => {
    expect(text('Desired salary', ctxFor('$102K/yr - $204K/yr'), { kind: 'search_choice' })).toMatchObject({ text: '160000' });
    expect(salaryAnswer(field({ label: 'Desired salary', kind: 'search_choice', current: '$160k - $170k' }), ctxFor('$102K/yr - $204K/yr'))).toBeNull();
    // only the first bands were read: 160000 is not among them, so the amount is matched against the whole list
    const cut = field({ label: 'Desired salary', kind: 'single_choice', options: GREENHOUSE.slice(0, 10), optionsTruncated: true });
    expect(salaryAnswer(cut, ctxFor('$102K/yr - $204K/yr'))).toEqual({ text: '160000' });
    expect(salaryAnswer({ ...cut, options: GREENHOUSE.slice(0, 20) }, ctxFor('$102K/yr - $204K/yr'))).toEqual({ pick: [GREENHOUSE[16]!.k] });
  });
  it('a list that is no band list (Breezy\'s currency) is left to the other rules', () => {
    expect(salaryAnswer(field({ label: 'Desired Salary', kind: 'single_choice', options: opts(['US Dollar ($)', 'Canadian Dollar ($)', 'Euro (€)']) }), ctxFor('$102K/yr - $204K/yr'))).toBeNull();
  });
});

describe('V5-169 the period list and "is this within range?"', () => {
  it('"Desired Salary Type": Yearly for a yearly job, Hourly for an hourly one', () => {
    const f = field({ label: 'Desired Salary Type', kind: 'single_choice', options: opts(['Hourly', 'Yearly']) });
    expect(pickText(f, ctxFor('$102K/yr - $204K/yr'))).toBe('Yearly');
    expect(pickText(f, ctxFor('$50/hr - $60/hr'))).toBe('Hourly');
    expect(pickText(field({ label: 'Pay frequency', kind: 'single_choice', options: opts(['Hourly', 'Salaried']) }), ctxFor(null))).toBe('Salaried');
  });
  it('Gem: "The base salary for this role is $145,000-$180,000. Is this within range for your target compensation?"', () => {
    const f = field({ label: 'The base salary for this role is $145,000-$180,000. Is this within range for your target compensation?', kind: 'single_choice', options: opts(['Yes', 'No']) });
    expect(pickText(f, ctxFor(null))).toBe('Yes');
    // a profile that wants 200K or more: no rule answer (never a made-up Yes)
    expect(salaryAnswer(f, ctxFor(null, '', { salaryMin: '200000', salaryMax: '250000' }))).toBeNull();
    // the range is not in the question: the job's
    const g = field({ label: 'Is the salary range listed in the job posting aligned with your expectations?', kind: 'single_choice', options: opts(['Yes', 'No']) });
    expect(pickText(g, ctxFor('$102K/yr - $204K/yr'))).toBe('Yes');
    expect(salaryAnswer(g, ctxFor(null))).toBeNull();
  });
});
