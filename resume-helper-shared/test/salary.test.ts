/**
 * V5-168 The salary rule of the reference extension (resume-helper-extension-ref/prompt-autofill.txt "Salary Rule"):
 * the profile's Salary min to Salary max against the job's range: the middle of where they meet; no overlap: the
 * expected salary; no expected salary: the middle of the job's range; a list of bands: the band that holds it.
 */
import { describe, expect, it } from 'vitest';
import {
  askedPayUnit,
  buildApplyContext,
  isSalaryQuestion,
  jobPayRange,
  matchOption,
  moneyAmount,
  parsePayRange,
  payBand,
  payMeets,
  payRangeInText,
  salaryBandOption,
  salaryBound,
  salaryTarget
} from '../src';

const opts = (texts: string[]) => texts.map((t, i) => ({ k: `o${i + 1}`, t }));
const keyOf = (o: Array<{ k: string; t: string }>, t: string) => o.find((x) => x.t === t)!.k;
/** The profile of the reference's example: 120K to 200K, expecting 150K. */
const P = { salaryMin: '120000', salaryMax: '200000', expectedSalary: '150000', salaryUnit: 'annual' };

describe('V5-168 the job\'s pay range', () => {
  it("Jobright's pay lines: yearly, hourly, monthly, Canadian, one amount", () => {
    expect(parsePayRange('$102K/yr - $204K/yr')).toMatchObject({ min: 102000, max: 204000, unit: 'year' });
    expect(parsePayRange('$50/hr - $60/hr')).toMatchObject({ min: 50, max: 60, unit: 'hour' });
    expect(parsePayRange('$8,000/mo - $10,000/mo')).toMatchObject({ min: 8000, max: 10000, unit: 'month' });
    expect(parsePayRange('CA$120K/yr - CA$150K/yr')).toMatchObject({ min: 120000, max: 150000, unit: 'year' });
    expect(parsePayRange('$95/yr - $120K/yr')).toMatchObject({ min: 95000, max: 120000 });
    expect(parsePayRange('$150K/yr')).toMatchObject({ min: 150000, max: 150000, unit: 'year' });
    expect(parsePayRange('Competitive')).toBeNull();
    expect(parsePayRange(null)).toBeNull();
  });

  it('no pay line: the range the description states next to its pay words; benefit amounts are no pay', () => {
    expect(payRangeInText('Job Type Full-time Description Base salary range: $180,000–$250,000 base, depending on experience, plus a 15% bonus')).toMatchObject({ min: 180000, max: 250000, unit: 'year' });
    expect(payRangeInText('The estimated base salary for this position is between $108,000 and $162,000 per year.')).toMatchObject({ min: 108000, max: 162000 });
    expect(payRangeInText('Compensation: $55 - $65/hr on W2.')).toMatchObject({ min: 55, max: 65, unit: 'hour' });
    expect(payRangeInText('Up to $60/month toward fitness. A competitive salary and a $500 home office budget.')).toBeNull();
    expect(payRangeInText('Moonshot award: 20 employees a year, each earning a $250,000 equity grant.')).toBeNull();
    expect(jobPayRange({ salaryText: '$140K/yr - $180K/yr', description: 'Base salary range: $90,000–$100,000' })).toMatchObject({ min: 140000, max: 180000 });
    expect(jobPayRange({ salaryText: null, description: 'Base salary range: $90,000–$100,000' })).toMatchObject({ min: 90000, max: 100000 });
    expect(jobPayRange({ salaryText: '', description: 'We pay well.' })).toBeNull();
  });
});

describe('V5-168 the salary rule', () => {
  const job = (t: string) => parsePayRange(t);
  it("the reference's example: profile 120K to 200K, job 102K to 204K: they meet at 120K to 200K, so 160000", () => {
    expect(salaryTarget(P, job('$102K/yr - $204K/yr'))).toMatchObject({ amount: 160000, unit: 'year', low: 120000, high: 200000 });
    expect(salaryTarget(P, job('$102K/yr - $204K/yr'))!.why).toMatch(/^the middle of where the profile's range \(120000 to 200000\) and the job's \(\$102K\/yr - \$204K\/yr\) meet$/);
    // the job pays more: they meet at 180K to 200K
    expect(salaryTarget(P, job('$180K/yr - $250K/yr'))).toMatchObject({ amount: 190000 });
  });
  it('a yearly answer is in whole thousands (125100 looks computed: 125000); hourly stays exact', () => {
    expect(salaryTarget({ salaryMin: '120000', salaryMax: '200000' }, job('$100,200/yr - $150,000/yr'))).toMatchObject({ amount: 135000, low: 120000, high: 150000 });
    expect(salaryTarget({ salaryMin: '110200', salaryMax: '140000' }, job('$90K/yr - $200K/yr'))).toMatchObject({ amount: 125000, low: 110000, high: 140000 });
    expect(salaryTarget({ expectedSalary: '125100' }, null)).toMatchObject({ amount: 125000 });
    expect(salaryTarget({ expectedSalary: '125600' }, null)).toMatchObject({ amount: 126000 });
    expect(salaryTarget({ salaryMin: '120000', salaryMax: '200000' }, job('$60/hr - $80/hr'))).toMatchObject({ amount: 70, unit: 'hour' });
  });
  it('no overlap: the expected salary; no expected salary either: the middle of the job\'s range', () => {
    expect(salaryTarget(P, job('$80K/yr - $100K/yr'))).toMatchObject({ amount: 150000 });
    expect(salaryTarget({ salaryMin: '120000', salaryMax: '200000' }, job('$80K/yr - $100K/yr'))).toMatchObject({ amount: 90000, low: 80000, high: 100000 });
    // a range only on one side: open at the other end
    expect(salaryTarget({ salaryMin: '120000' }, job('$102K/yr - $204K/yr'))).toMatchObject({ amount: 162000 });
    // no range in the profile: the expected salary
    expect(salaryTarget({ expectedSalary: '$150,000' }, job('$102K/yr - $204K/yr'))).toMatchObject({ amount: 150000 });
    // nothing in the profile: the middle of the job's range
    expect(salaryTarget({}, job('$102K/yr - $204K/yr'))).toMatchObject({ amount: 153000 });
  });
  it('no range in the job: the expected salary, else the middle of the profile\'s range', () => {
    expect(salaryTarget(P, null)).toMatchObject({ amount: 150000, low: 120000, high: 200000 });
    expect(salaryTarget({ salaryMin: '120k', salaryMax: '200k' }, null)).toMatchObject({ amount: 160000 });
    expect(salaryTarget({}, null)).toBeNull();
  });
  it('periods: an hourly job is answered per hour; a question that names its period gets that', () => {
    // $50 to $60 an hour = 104,000 to 124,800 a year; they meet at 120,000 to 124,800: 122,400 a year = 59 an hour
    expect(salaryTarget(P, job('$50/hr - $60/hr'))).toMatchObject({ amount: 59, unit: 'hour' });
    expect(salaryTarget(P, job('$50/hr - $60/hr'), 'year')).toMatchObject({ amount: 122000, unit: 'year' });
    expect(salaryTarget(P, job('$102K/yr - $204K/yr'), 'hour')).toMatchObject({ amount: 77, unit: 'hour' });
    expect(salaryTarget({ expectedSalary: '75', salaryUnit: 'hourly' }, null)).toMatchObject({ amount: 75, unit: 'hour' });
    expect(askedPayUnit('What is your desired hourly rate?')).toBe('hour');
    expect(askedPayUnit('What is your desired annual compensation (USD)?')).toBe('year');
    expect(askedPayUnit('What is your desired Annual Salary or Hourly Wage?')).toBeNull();
    expect(askedPayUnit('What is your minimum base salary requirement? Please specify if hourly or salaried.')).toBeNull();
    expect(askedPayUnit('Desired salary')).toBeNull();
  });
  it('"Is this range within your target?": it meets the profile\'s range', () => {
    expect(payMeets(P, job('$145,000-$180,000')!)).toBe(true);
    expect(payMeets(P, job('$80K/yr - $100K/yr')!)).toBe(false);
    expect(payMeets({ expectedSalary: '150000' }, job('$145,000-$180,000')!)).toBe(true);
    expect(payMeets({}, job('$145,000-$180,000')!)).toBe(false);
  });
});

describe('V5-168 salary bands', () => {
  const ACTIVEPROSPECT = opts(['$100k - $120k', '$120k - $140k', '$140k - $160k', '$160k - $170k', '$170k+']);
  const GREENHOUSE = opts(Array.from({ length: 30 }, (_, i) => `$${(i * 10_000).toLocaleString('en-US')} – $${((i + 1) * 10_000).toLocaleString('en-US')}`));
  const JOBVITE = opts(['Less than $45,000', '$45,000-$55,000', '$55,000-$65,000', '$65,000-$75,000', '$75,000-$85,000', '$95,000-$105,000', '$105,000-$115,000', '$115,000-$125,000', '$125,000-$150,000', '$150,000+']);

  it('bands read from the options; currencies and year counts are no bands', () => {
    expect(payBand('$140k - $160k')).toEqual({ lo: 140000, hi: 160000 });
    expect(payBand('$170k+')).toEqual({ lo: 170000, hi: Number.POSITIVE_INFINITY });
    expect(payBand('Less than $45,000')).toEqual({ lo: 0, hi: 45000 });
    expect(payBand('$0 – $10,000')).toEqual({ lo: 0, hi: 10000 });
    expect(payBand('Over $200,000')).toEqual({ lo: 200000, hi: Number.POSITIVE_INFINITY });
    expect(payBand('US Dollar ($)')).toBeNull();
    expect(payBand('3-5 years')).toBeNull();
    expect(payBand('Prefer not to say')).toBeNull();
  });

  it('the band that holds the amount (a shared end goes to the band that starts there); in a gap the nearest', () => {
    expect(salaryBandOption(160000, 'year', ACTIVEPROSPECT)).toBe(keyOf(ACTIVEPROSPECT, '$160k - $170k'));
    expect(salaryBandOption(150000, 'year', ACTIVEPROSPECT)).toBe(keyOf(ACTIVEPROSPECT, '$140k - $160k'));
    expect(salaryBandOption(190000, 'year', ACTIVEPROSPECT)).toBe(keyOf(ACTIVEPROSPECT, '$170k+'));
    expect(salaryBandOption(90000, 'year', ACTIVEPROSPECT)).toBe(keyOf(ACTIVEPROSPECT, '$100k - $120k'));
    expect(salaryBandOption(160000, 'year', GREENHOUSE)).toBe(keyOf(GREENHOUSE, '$160,000 – $170,000'));
    expect(salaryBandOption(300000, 'year', GREENHOUSE)).toBe(keyOf(GREENHOUSE, '$290,000 – $300,000'));
    expect(salaryBandOption(30000, 'year', JOBVITE)).toBe(keyOf(JOBVITE, 'Less than $45,000'));
    expect(salaryBandOption(160000, 'year', JOBVITE)).toBe(keyOf(JOBVITE, '$150,000+'));
    expect(salaryBandOption(88000, 'year', JOBVITE)).toBe(keyOf(JOBVITE, '$75,000-$85,000'));
    // hourly bands: a yearly amount counted per hour (122,400 a year = 58.8 an hour)
    const hourly = opts(['$20-$30/hr', '$30-$40/hr', '$40-$60/hr', '$60+/hr']);
    expect(salaryBandOption(122400, 'year', hourly)).toBe(keyOf(hourly, '$40-$60/hr'));
    expect(salaryBandOption(160000, 'year', opts(['US Dollar ($)', 'Canadian Dollar ($)', 'Euro (€)']))).toBeNull();
  });

  it('an amount answer finds its band in any list (a Workday list opened when filled, a DeepSeek answer)', () => {
    expect(moneyAmount('160000')).toBe(160000);
    expect(moneyAmount('$160,000')).toBe(160000);
    expect(moneyAmount('160K')).toBe(160000);
    expect(moneyAmount('I want 160000')).toBeNull();
    expect(matchOption('160000', ACTIVEPROSPECT)).toBe(keyOf(ACTIVEPROSPECT, '$160k - $170k'));
    expect(matchOption('$155K', GREENHOUSE)).toBe(keyOf(GREENHOUSE, '$150,000 – $160,000'));
    // other lists are not touched
    const years = opts(['0-1 years', '1-2 years', '3-5 years', '5+ years']);
    expect(matchOption('3-5 years', years)).toBe('o3');
    expect(matchOption('Yes', opts(['Yes', 'No']))).toBe('o1');
  });
});

describe('V5-168 salary questions', () => {
  it('more ways to ask the amount; yes / no questions about the pay are not amount questions', () => {
    for (const l of ['What is your minimum required yearly salary (in USD) to consider this position?', 'What is your desired Total Annual Compensation?', 'Desired Compensation Range:', 'What is your desired Annual Salary or Hourly Wage?', 'What is your expected hourly rate?']) {
      expect(isSalaryQuestion(l), l).toBe(true);
    }
    for (const l of ['The base salary for this role is $145,000-$180,000. Is this within range for your target compensation?', 'Are you comfortable with the base salary for this role?', 'Salary currency']) {
      expect(isSalaryQuestion(l), l).toBe(false);
    }
    expect(salaryBound('What is your minimum required yearly salary (in USD) to consider this position?')).toBe('min');
  });

  it('DeepSeek is told the amount and the rule', () => {
    const msg = buildApplyContext({
      job: { title: 'Engineer', company: 'Acme', salaryText: '$102K/yr - $204K/yr', description: 'Build things.' },
      profile: { name: 'Pat Lee', email: 'pat@outlook.com', fields: P }
    });
    expect(msg).toContain('SALARY TO ANSWER: 160000 a year (the middle of where the profile\'s range (120000 to 200000) and the job\'s ($102K/yr - $204K/yr) meet)');
    expect(msg).toMatch(/the middle of the\s+overlap/);
  });
});
