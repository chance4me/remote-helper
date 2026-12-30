/**
 * Form answer rules shared by the reader (extension) and the answer checks (docs/PLAN-v5-autobid.md):
 * "nothing chosen yet" placeholders, US states / Canadian provinces, salary digits, phone numbers,
 * GPA and secondary-phone questions, multi-choice questions, and the no-dash rule for written text.
 */
import type { FieldOption } from './autofill';

/** Same as normText in autofill.ts (kept here so the two modules do not load each other). */
function normText(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------- placeholders

/** Words that are never a dropdown placeholder (upload / date buttons: "Choose file", "Select date"). */
const NOT_PLACEHOLDER = /\b(file|files|resume|cv|document|documents|photo|image|attachment|upload|date|dates|time)\b/;

/**
 * A box / option that shows "nothing chosen yet": "Select…", "-- Select --", "Please select one",
 * "-- No answer --", "Make a selection", "Choose your answer", "Select a state", "—".
 */
export function isPlaceholderText(raw: string | null | undefined): boolean {
  const t = normText(raw);
  if (!t) return true; // only dashes / dots / spaces
  const words = t.split(' ');
  if (words.length > 6 || NOT_PLACEHOLDER.test(t)) return false;
  if (/^(please )?(select|choose|pick)( (one|an? (option|answer|item|value|response)|your (answer|option|response|choice)|one or more|all that apply|from (the )?list|below|here))?$/.test(t)) return true;
  if (/^(please )?make (a|your) (selection|choice)$/.test(t)) return true;
  if (/^(no answer|no selection|not selected|none selected|nothing selected|no response|not answered|unselected|no option selected|no value)$/.test(t)) return true;
  // "Select a state", "Choose your country", "Select country"
  return /^(please )?(select|choose|pick) (a |an |the |your )?[a-z][a-z ]{0,28}$/.test(t) && words.length <= 5;
}

/**
 * A <select> option that means "nothing chosen": an empty value, a "no selection" value
 * (JazzHR "resumator_no_selection"), placeholder text, or a first option of only dashes / "-- x --".
 */
export function isPlaceholderOption(text: string, value: string | null, index: number): boolean {
  const t = (text ?? '').trim();
  if (value !== null && value.trim() === '') return true;
  if (value !== null && /^(\w+_)?no_?selection$|^-1$|^null$|^undefined$|^select$|^please_?select$/i.test(value.trim())) return true;
  if (isPlaceholderText(t)) return true;
  if (index === 0 && /^[-–—_.\s]*$/.test(t)) return true;
  return index === 0 && /^[-–—]{1,}\s*\S.{0,40}?\s*[-–—]{1,}$/.test(t); // "-- No answer --", "--- Pick ---"
}

// ---------------------------------------------------------------- states and provinces

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  PR: 'Puerto Rico', GU: 'Guam', VI: 'U.S. Virgin Islands', AS: 'American Samoa', MP: 'Northern Mariana Islands'
};

export const CA_PROVINCES: Record<string, string> = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia',
  NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon'
};

const REGIONS: Array<{ code: string; name: string }> = [...Object.entries(US_STATES), ...Object.entries(CA_PROVINCES)].map(([code, name]) => ({
  code: code.toLowerCase(),
  name: normText(name)
}));
// "Washington DC" / "Virgin Islands" / "Newfoundland"
const EXTRA: Record<string, string> = { 'washington dc': 'dc', 'washington d c': 'dc', 'virgin islands': 'vi', 'us virgin islands': 'vi', newfoundland: 'nl' };

/** "FL", "Florida", "FL - Florida", "Florida (FL)", "US-FL" → { code: "fl", name: "florida" }. Null when it is not one state. */
export function stateOf(text: string | null | undefined): { code: string; name: string } | null {
  const t = normText(text).replace(/^(us|usa|ca) /, '');
  if (!t) return null;
  const byCode = (c: string) => REGIONS.find((r) => r.code === c) ?? null;
  if (/^[a-z]{2}$/.test(t)) return byCode(t);
  if (EXTRA[t]) return byCode(EXTRA[t]!);
  const exact = REGIONS.find((r) => r.name === t);
  if (exact) return exact;
  // "fl florida" / "florida fl"
  for (const r of REGIONS) if (t === `${r.code} ${r.name}` || t === `${r.name} ${r.code}`) return r;
  return null;
}

/** Full name of a state / province ("FL" → "Florida"); null when unknown. */
export function stateName(text: string | null | undefined): string | null {
  const r = stateOf(text);
  if (!r) return null;
  const code = r.code.toUpperCase();
  return US_STATES[code] ?? CA_PROVINCES[code] ?? null;
}

/** Does this option list look like a list of states / provinces? (so "OK" or "IN" are only read as states there) */
export function looksLikeStateList(options: FieldOption[]): boolean {
  if (options.length < 8) return false;
  let hits = 0;
  for (const o of options) {
    const t = normText(o.t);
    if (REGIONS.some((r) => t === r.code || t.includes(r.name))) hits++;
    if (hits >= 6) return true;
  }
  return false;
}

/** The option of a state list that means this state ("FL" → "FL - Florida" / "Florida" / "Florida (FL)"). */
export function matchState(answer: string, options: FieldOption[]): string | null {
  const st = stateOf(answer);
  if (!st || !looksLikeStateList(options)) return null;
  const nameRe = new RegExp(`(^| )${st.name}( |$)`);
  const codeRe = new RegExp(`(^| )${st.code}( |$)`);
  const scored = options
    .map((o) => {
      const t = normText(o.t);
      let s = 0;
      if (t === st.name || t === st.code) s = 3;
      else if (nameRe.test(t) && (codeRe.test(t) || t.split(' ').length <= st.name.split(' ').length + 1)) s = 2;
      else if (codeRe.test(t) && t.split(' ').length <= 3 && !REGIONS.some((r) => r !== st && t.includes(r.name))) s = 1;
      // "West Virginia" contains "virginia": only the right one
      if (s && st.name !== 'virginia' && st.name !== 'kansas' && REGIONS.some((r) => r.name !== st.name && r.name.includes(st.name) && t.includes(r.name))) s = 0;
      if (s && st.name === 'virginia' && t.includes('west virginia')) s = 0;
      if (s && st.name === 'kansas' && t.includes('arkansas')) s = 0;
      return { k: o.k, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[0]!.s === scored[1]!.s) return null;
  return scored[0]!.k;
}

// ---------------------------------------------------------------- salary

/** "Desired salary", "Salary expectations", "What are your compensation requirements?", "Expected pay" */
export function isSalaryQuestion(label: string): boolean {
  const l = normText(label);
  if (/\b(currency|frequency|period|type|unit|negotiable|range of the|disclos|transparen)\b/.test(l) && !/\bexpect|desire|requir/.test(l)) return false;
  // "Is this within range for your target compensation?", "Are you comfortable with the base salary?": yes / no,
  // also after a sentence ("The base salary for this role is $145,000-$180,000. Is this within range …?")
  if (isPayYesNo(label)) return false;
  return (
    /\b(salary|compensation|pay|wage|wages|remuneration|rate)\b.*\b(expect|expectation|expectations|expected|desire|desired|requirement|requirements|requested|target|looking for|minimum|range)\b/.test(l) ||
    /\b(expected|desired|target|requested|minimum|base)\s+(annual\s+)?(salary|compensation|pay|base|rate|wage)\b/.test(l) ||
    // "minimum required yearly salary", "desired total annual compensation", "expected base hourly rate"
    /\b(expected|desired|target|requested|minimum|required)\s+(\w+\s+){1,3}(salary|compensation|pay|wage|rate)\b/.test(l) ||
    /^(salary|compensation|desired pay|expected pay)( \w+)?$/.test(l) ||
    /\bsalary requirements?\b/.test(l)
  );
}

/**
 * A yes / no question about the pay: "Is this within range for your target compensation?", "Are you comfortable with
 * the base salary for this role?", "The base salary for this role is $145,000-$180,000. Does this align with your
 * expectations?". One of its sentences starts with is / are / does / would … and asks whether it fits.
 */
export function isPayYesNo(label: string): boolean {
  return String(label ?? '')
    .split(/(?<=[.?!:;])\s+/)
    .some((part) => {
      const t = normText(part);
      return (
        /^(is|are|does|do|would|will|can|could|have)\b/.test(t) &&
        /\b(within|comfortable|ok|okay|align|aligned|acceptable|agreeable|fit|fits|aware|agree|meet|meets|work for you|works for you)\b/.test(t)
      );
    });
}

/** Minimum / maximum box of a salary range ("Salary from" / "Maximum salary"). */
export function salaryBound(label: string): 'min' | 'max' | null {
  const l = normText(label);
  if (/\b(min|minimum|from|lowest|low end)\b/.test(l)) return 'min';
  if (/\b(max|maximum|to|highest|high end)\b/.test(l)) return 'max';
  return null;
}

/**
 * A salary as digits only (forms reject "$", commas, "K" and ranges): "$160K" → "160000",
 * "$170,000–$185,000" → "170000", "150000" → "150000", "$75/hr" → "75". Null when there is no number.
 */
export function salaryDigits(text: string | null | undefined, pick: 'first' | 'last' = 'first'): string | null {
  const s = String(text ?? '').replace(/,(?=\d{3}\b)/g, '');
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)\s*([kKmM](?![a-zA-Z]))?/g)].map((m) => {
    let n = Number(m[1]);
    if (/k/i.test(m[2] ?? '')) n *= 1000;
    if (/m/i.test(m[2] ?? '')) n *= 1_000_000;
    return n;
  });
  const n = pick === 'last' ? nums[nums.length - 1] : nums[0];
  if (n === undefined || !Number.isFinite(n) || n <= 0) return null;
  return String(Math.round(n));
}

/** The salary to give from the profile: expected salary, else the range's min (or max for a max box). */
export function profileSalary(fields: Record<string, string>, bound: 'min' | 'max' | null = null): string | null {
  if (bound === 'max') return salaryDigits(fields.salaryMax) ?? salaryDigits(fields.expectedSalary) ?? salaryDigits(fields.salaryMin);
  if (bound === 'min') return salaryDigits(fields.salaryMin) ?? salaryDigits(fields.expectedSalary) ?? salaryDigits(fields.salaryMax);
  return salaryDigits(fields.expectedSalary) ?? salaryDigits(fields.salaryMin) ?? salaryDigits(fields.salaryMax);
}

// ---------------------------------------------------------------- the salary rule (the reference extension's)

/** A pay period. */
export type PayUnit = 'year' | 'month' | 'hour';
/** How many of each period make a year (an hour: 40 hours x 52 weeks). */
const PER_YEAR: Record<PayUnit, number> = { year: 1, month: 12, hour: 2080 };
const UNIT_WORDS: Record<PayUnit, string> = { year: 'a year', month: 'a month', hour: 'an hour' };

const HOUR_RE = /\/\s*(hr|hour|h)\b|\bper hour\b|\bhourly\b|\ban hour\b/;
const MONTH_RE = /\/\s*(mo|mth|month)\b|\bper month\b|\bmonthly\b|\ba month\b/;
const YEAR_RE = /\/\s*(yr|year|annum)\b|\bper (year|annum)\b|\bannual(ly)?\b|\byearly\b|\ba year\b|\bsalaried\b/;

/** Every pay period a text names ("/yr", "per hour", "hourly", "monthly", "annual", "salaried"). */
function unitsNamed(text: string | null | undefined): PayUnit[] {
  const t = String(text ?? '').toLowerCase();
  const out: PayUnit[] = [];
  if (HOUR_RE.test(t)) out.push('hour');
  if (MONTH_RE.test(t)) out.push('month');
  if (YEAR_RE.test(t)) out.push('year');
  return out;
}

/** The pay period a text names (the first one; null = none). */
export function payUnitOf(text: string | null | undefined): PayUnit | null {
  return unitsNamed(text)[0] ?? null;
}

/**
 * The period a question asks the salary in: the only one it names ("desired annual compensation", "hourly rate").
 * None, or two ("Annual Salary or Hourly Wage", "specify if hourly or salaried"): null (the job's period decides).
 */
export function askedPayUnit(label: string): PayUnit | null {
  const u = unitsNamed(label);
  return u.length === 1 ? u[0]! : null;
}

/** The period a bare amount is most likely in: under 500 an hour, under 20,000 a month, else a year. */
export function unitByAmount(n: number): PayUnit {
  return n < 500 ? 'hour' : n < 20_000 ? 'month' : 'year';
}

/** Amounts in a text, "K" / "M" counted: "$102K/yr - $204K/yr" -> [102000, 204000], "$8,000/mo" -> [8000]. */
function amountsIn(text: string): number[] {
  const s = text.replace(/(\d),(?=\d{3}\b)/g, '$1');
  return [...s.matchAll(/(\d+(?:\.\d+)?)\s*([kKmM](?![a-zA-Z]))?/g)]
    .map((m) => {
      let n = Number(m[1]);
      if (/k/i.test(m[2] ?? '')) n *= 1000;
      if (/m/i.test(m[2] ?? '')) n *= 1_000_000;
      return n;
    })
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** A job's pay range, as posted. */
export interface PayRange {
  min: number;
  max: number;
  unit: PayUnit;
  /** As the job shows it ("$102K/yr - $204K/yr"). */
  text: string;
}

/**
 * A pay range from a pay text: Jobright's "$102K/yr - $204K/yr", "$50/hr - $60/hr", "CA$120K/yr - CA$150K/yr",
 * "$8,000/mo - $10,000/mo", "$180,000 to $250,000", one amount ("$150K/yr"). Null = no amount in it.
 */
export function parsePayRange(text: string | null | undefined): PayRange | null {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  const nums = amountsIn(raw);
  if (!nums.length) return null;
  let min = nums[0]!;
  let max = nums.length > 1 ? nums[nums.length - 1]! : min;
  if (min > max) [min, max] = [max, min];
  // "$95/yr - $120K/yr" (the K left out of one end): the same scale as the other end
  if (max / min > 50 && min * 1000 <= max * 1.5) min = Math.min(min * 1000, max);
  const unit = payUnitOf(raw) ?? unitByAmount(max);
  return { min, max, unit, text: raw.slice(0, 80) };
}

/** Words a job description puts before its pay ("Base salary range:", "The pay range for this role is"). */
const PAY_WORDS_RE =
  /\b(salary|salaries|compensation|pay range|pay rate|pay scale|pay band|base pay|hourly rate|hourly pay|wage|wages|ote|on[- ]target earnings|total target cash|annual base|base range)\b/gi;
/** An amount or a range of amounts with its period: "$180,000–$250,000", "$150K - $180K per year", "$50 to $60/hr". */
const MONEY_RANGE_RE =
  /(?:\b[A-Z]{2,3})?\$\s?\d[\d,]*(?:\.\d+)?\s*[kK]?(?:\s*(?:\/\s*(?:yr|year|hr|hour|mo|month)|per (?:year|hour|month|annum)|annually|hourly|a year|an hour))?(?:\s*(?:-|–|—|to|and)\s*(?:[A-Z]{2,3})?\$?\s?\d[\d,]*(?:\.\d+)?\s*[kK]?(?:\s*(?:\/\s*(?:yr|year|hr|hour|mo|month)|per (?:year|hour|month|annum)|annually|hourly|a year|an hour))?)?/;

/** A range that can be a salary (not a $500 home office budget, a $250,000 equity grant is no pay word's). */
function plausiblePay(r: PayRange): boolean {
  const lo = r.min * PER_YEAR[r.unit];
  const hi = r.max * PER_YEAR[r.unit];
  return lo >= 15_000 && hi <= 3_000_000 && r.max / r.min <= 4;
}

/** The pay range a job description states next to its pay words. Null = none (benefit amounts are no pay). */
export function payRangeInText(text: string | null | undefined): PayRange | null {
  const s = String(text ?? '');
  for (const m of s.matchAll(PAY_WORDS_RE)) {
    const win = s.slice(m.index!, m.index! + 220);
    const money = MONEY_RANGE_RE.exec(win);
    if (!money) continue;
    const r = parsePayRange(money[0]);
    if (r && plausiblePay(r)) return r;
  }
  return null;
}

/** The job's pay range: its pay line (Jobright's "$102K/yr - $204K/yr"), else the one its description states. */
export function jobPayRange(job: { salaryText?: string | null; description?: string | null } | null | undefined): PayRange | null {
  if (!job) return null;
  const line = parsePayRange(job.salaryText);
  if (line && line.max * PER_YEAR[line.unit] >= 1000) return line;
  return payRangeInText(job.description);
}

/** The profile's salary: its range (Salary min / Salary max), its expected salary and their period (Salary unit). */
export function profilePay(fields: Record<string, string>): { min: number | null; max: number | null; expected: number | null; unit: PayUnit } {
  const n = (v: string | undefined) => {
    const d = salaryDigits(v);
    return d ? Number(d) : null;
  };
  let min = n(fields.salaryMin);
  let max = n(fields.salaryMax);
  const expected = n(fields.expectedSalary);
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  const named: Record<string, PayUnit> = { annual: 'year', yearly: 'year', year: 'year', hourly: 'hour', hour: 'hour', monthly: 'month', month: 'month' };
  const any = expected ?? max ?? min;
  const unit =
    named[String(fields.salaryUnit ?? '').trim().toLowerCase()] ??
    payUnitOf(`${fields.expectedSalary ?? ''} ${fields.salaryMin ?? ''} ${fields.salaryMax ?? ''}`) ??
    (any !== null ? unitByAmount(any) : 'year');
  return { min, max, expected, unit };
}

/** The salary to answer, and why. */
export interface SalaryPick {
  /** In `unit`, whole dollars. */
  amount: number;
  unit: PayUnit;
  /** The range it stands on (a "from" box gets `low`, a "to" box `high`), in `unit`. */
  low: number;
  high: number;
  /** For the log: "the middle of where the profile's range (120000 to 200000) and the job's ($102K/yr - $204K/yr) meet". */
  why: string;
}

/**
 * The salary to answer: the reference extension's Salary Rule.
 * 1. The profile's range (Salary min to Salary max) overlaps the job's: the middle of the overlap (profile 120K to
 *    200K, job 102K to 204K: they meet at 120K to 200K, so 160000).
 * 2. No overlap, and an expected salary: the expected salary.
 * 3. No overlap and no expected salary: the middle of the job's range.
 * The job shows no range: the expected salary, else the middle of the profile's range.
 * A profile with only a minimum (or only a maximum) has a range open at the other end. The two are compared in yearly
 * money (an hour = a year / 2080, a month = a year / 12); the answer is in `unit` (default: the job's period, else the
 * profile's). A yearly answer is rounded to whole thousands (125100 → 125000). Null = no salary in the profile and none
 * in the job.
 */
export function salaryTarget(fields: Record<string, string>, job: PayRange | null, unit?: PayUnit | null): SalaryPick | null {
  const p = profilePay(fields);
  const out: PayUnit = unit ?? job?.unit ?? p.unit;
  const yr = (n: number, u: PayUnit) => n * PER_YEAR[u];
  // a yearly amount in whole thousands (125100 → 125000): an exact figure looks computed, not asked for by a person
  const back = (n: number) => (out === 'year' ? Math.round(n / 1000) * 1000 : Math.round(n / PER_YEAR[out]));
  const pMin = p.min !== null ? yr(p.min, p.unit) : null;
  const pMax = p.max !== null ? yr(p.max, p.unit) : null;
  const exp = p.expected !== null ? yr(p.expected, p.unit) : null;
  const pick = (amount: number, low: number, high: number, why: string): SalaryPick => ({ amount: back(amount), unit: out, low: back(low), high: back(high), why });
  const mine = pMin !== null || pMax !== null ? `${p.min ?? 'any'} to ${p.max ?? 'any'}` : '';
  if (job) {
    const jMin = yr(job.min, job.unit);
    const jMax = yr(job.max, job.unit);
    if (pMin !== null || pMax !== null) {
      const lo = Math.max(pMin ?? 0, jMin);
      const hi = Math.min(pMax ?? Number.POSITIVE_INFINITY, jMax);
      if (lo <= hi) return pick((lo + hi) / 2, lo, hi, `the middle of where the profile's range (${mine}) and the job's (${job.text}) meet`);
    }
    if (exp !== null) {
      return pick(exp, pMin ?? exp, pMax ?? exp, mine ? `the profile's expected salary (its range ${mine} does not meet the job's ${job.text})` : `the profile's expected salary (no range in the profile; the job's is ${job.text})`);
    }
    return pick((jMin + jMax) / 2, jMin, jMax, `the middle of the job's range (${job.text}${mine ? `; it does not meet the profile's ${mine}` : ''})`);
  }
  if (exp !== null) return pick(exp, pMin ?? exp, pMax ?? exp, "the profile's expected salary (the job shows no salary range)");
  if (pMin !== null && pMax !== null) return pick((pMin + pMax) / 2, pMin, pMax, "the middle of the profile's range (the job shows no salary range)");
  const one = pMin ?? pMax;
  return one !== null ? pick(one, one, one, `the profile's salary ${pMin !== null ? 'minimum' : 'maximum'} (the job shows no salary range)`) : null;
}

/**
 * Whether a job's pay range suits the profile: it meets the profile's range (Salary min to Salary max, open at a
 * missing end), or (no range in the profile) it reaches the expected salary. False = it does not, or nothing to tell.
 */
export function payMeets(fields: Record<string, string>, job: PayRange): boolean {
  const p = profilePay(fields);
  const jMin = job.min * PER_YEAR[job.unit];
  const jMax = job.max * PER_YEAR[job.unit];
  if (p.min !== null || p.max !== null) {
    const lo = Math.max(p.min !== null ? p.min * PER_YEAR[p.unit] : 0, jMin);
    const hi = Math.min(p.max !== null ? p.max * PER_YEAR[p.unit] : Number.POSITIVE_INFINITY, jMax);
    return lo <= hi;
  }
  return p.expected !== null && p.expected * PER_YEAR[p.unit] <= jMax;
}

/** "160000 a year" */
export function salaryWords(s: Pick<SalaryPick, 'amount' | 'unit'>): string {
  return `${s.amount} ${UNIT_WORDS[s.unit]}`;
}

/** An amount in another period ("a year" -> "an hour": / 2080). */
export function inPayUnit(amount: number, from: PayUnit, to: PayUnit): number {
  return from === to ? amount : (amount * PER_YEAR[from]) / PER_YEAR[to];
}

/** Text that is about money: "$", "€", "£", "140k", "USD", or a number of 5+ digits. */
function moneyish(text: string): boolean {
  return /[$€£]|\b\d+(?:\.\d+)?\s*k\b|\b(usd|cad|eur|gbp)\b/i.test(text) || /\d{5,}/.test(text.replace(/,(?=\d{3}\b)/g, ''));
}

/**
 * A salary band in an option: "$140k - $160k", "$45,000-$55,000", "$0 – $10,000", "Less than $45,000", "Under $50k",
 * "$170k+", "Over $200,000", "$200,000 or more". Null = no band ("Prefer not to say", "US Dollar ($)", "5+ years").
 */
export function payBand(text: string): { lo: number; hi: number } | null {
  if (!moneyish(text)) return null;
  const t = text.replace(/(\d),(?=\d{3}\b)/g, '$1');
  const nums = [...t.matchAll(/(\d+(?:\.\d+)?)\s*([kKmM](?![a-zA-Z]))?/g)].map((m) => {
    let n = Number(m[1]);
    if (/k/i.test(m[2] ?? '')) n *= 1000;
    if (/m/i.test(m[2] ?? '')) n *= 1_000_000;
    return n;
  });
  if (!nums.length) return null;
  if (nums.length === 1) {
    const n = nums[0]!;
    if (/\b(under|less than|below|up to|lower than|max(imum)?)\b|^\s*[<≤]/i.test(t)) return { lo: 0, hi: n };
    if (/\b(over|above|more than|greater than|at least|or more|and above|and up|plus|min(imum)?)\b|\+|^\s*[>≥]/i.test(t)) return { lo: n, hi: Number.POSITIVE_INFINITY };
    return { lo: n, hi: n };
  }
  const a = nums[0]!;
  const b = nums[nums.length - 1]!;
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
}

/**
 * The option of a salary band list that holds `amount` (in `unit`): the band it falls in (a shared end goes to the
 * band that starts there), in a gap the nearest band (`nearest` false: none, for a list cut short). The list's own
 * period ("/hr" bands) is used. Null = the list is no salary band list (fewer than 2 bands).
 */
export function salaryBandOption(amount: number, unit: PayUnit, options: FieldOption[], nearest = true): string | null {
  const bands = options.map((o) => ({ k: o.k, b: payBand(o.t) })).filter((x): x is { k: string; b: { lo: number; hi: number } } => !!x.b);
  if (bands.length < 2) return null;
  const ends = bands.flatMap((x) => [x.b.lo, x.b.hi]).filter((n) => Number.isFinite(n) && n > 0);
  if (!ends.length) return null;
  const theirs = payUnitOf(options.map((o) => o.t).join(' ')) ?? unitByAmount(Math.max(...ends));
  const a = inPayUnit(amount, unit, theirs);
  const inside = bands.find(({ b }) => a >= b.lo && a < b.hi) ?? bands.find(({ b }) => a >= b.lo && a <= b.hi);
  if (inside) return inside.k;
  if (!nearest) return null;
  const dist = (b: { lo: number; hi: number }) => (a < b.lo ? b.lo - a : a - b.hi);
  return [...bands].sort((x, y) => dist(x.b) - dist(y.b))[0]!.k;
}

/** A bare amount answer ("160000", "$160,000", "160K", "$75/hr"): the number (null = not one amount). */
export function moneyAmount(answer: string): number | null {
  const t = answer.trim();
  if (!/^(?:usd|us\$|\$|cad|ca\$)?\s*\d[\d,]*(?:\.\d+)?\s*k?\s*(?:usd|cad)?\s*(?:\/\s*(?:yr|year|hr|hour|mo|month)|(?:per|a|an) (?:year|hour|month)|annually|hourly)?$/i.test(t)) return null;
  const n = amountsIn(t)[0];
  return n !== undefined ? n : null;
}

// ---------------------------------------------------------------- phone

/**
 * National number, digits only, for phone boxes (the country code is its own field, or not wanted):
 * "+1 (323) 375-4386" → "3233754386", "+44 7700 900123" → "7700900123".
 */
export function phoneDigits(phone: string | null | undefined): string {
  const raw = String(phone ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 11 && digits.startsWith('1') && (raw.startsWith('+') || raw.startsWith('1'))) return digits.slice(1);
  if (raw.startsWith('+')) {
    const m = raw.match(/^\+\s*\(?(\d{1,3})\)?[\s.-]+(.+)$/);
    if (m) return m[2]!.replace(/\D/g, '');
  }
  return digits;
}

/** The phone's country calling code ("+44 7700…" → "44"; a 10-digit US number → "1"). */
export function phoneCountryCode(phone: string | null | undefined): string | null {
  const raw = String(phone ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    const m = raw.match(/^\+\s*\(?(\d{1,3})\)?[\s.-]/);
    if (m) return m[1]!;
    if (digits.length === 11 && digits.startsWith('1')) return '1';
  }
  if (digits.length === 10 || (digits.length === 11 && digits.startsWith('1'))) return '1';
  return null;
}

/** "Home phone", "Work phone", "Other phone", "Alternate phone": only filled when required (with the mobile number). */
export function isSecondaryPhone(label: string): boolean {
  const l = normText(label);
  return /\b(home|work|office|business|other|alternate|alternative|secondary|additional|evening|daytime|landline|fax)\b.{0,12}\b(phone|telephone|number|tel)\b/.test(l) || /\b(phone|telephone)\b.{0,6}\b(2|two|home|work|other|alternate)\b/.test(l);
}

/** "Phone type", "Phone device type", "Type of phone". */
export function isPhoneTypeQuestion(label: string): boolean {
  return /\b(phone|device)\b.{0,10}\btype\b|\btype of (phone|number)\b/.test(normText(label));
}

// ---------------------------------------------------------------- other question kinds

/** GPA questions: never made up, and only filled when required. */
export function isGpaQuestion(label: string): boolean {
  const l = normText(label);
  // "G.P.A." becomes "g p a" once the dots are stripped (Dayforce): an optional one used to be filled by DeepSeek
  return /\b(gpa|grade point average|cumulative grade|cgpa|g p a|c g p a)\b/.test(l);
}

/**
 * May this multi-choice question get several picks? Yes for lists like skills or tools ("Select all that
 * apply", "Skills"); NO when the options exclude each other (year ranges, numbers, yes / no, levels) or
 * the question asks "how many / how long / highest / level", so "7+ years" never comes with "5-6 years".
 */
export function allowsMany(label: string, options: FieldOption[] = []): boolean {
  const l = normText(label);
  if (/\b(all that apply|select all|check all|choose all|tick all|mark all|any that apply|one or more|select any|choose any|multiple|as many as|each that applies|all applicable|select up to|choose up to)\b/.test(l)) return true;
  if (/\b(select|choose|pick) (only )?one\b|\bone option\b|\bsingle\b/.test(l)) return false;
  if (/\b(how many|how much|how long|how often|years? of|highest|level of|what is your|which one|rate your|proficiency)\b/.test(l)) return false;
  if (options.length) {
    const exclusive = options.filter((o) => /\d/.test(o.t) || /^(yes|no|none|beginner|intermediate|advanced|expert|basic|fluent|native|proficient|novice)\b/i.test(o.t.trim())).length;
    if (exclusive >= Math.ceil(options.length * 0.6)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- written text

/**
 * No dash punctuation in written answers and cover letters: "—", "–" and a spaced " - " become a comma
 * (or "to" between numbers: "5–6 years" → "5 to 6 years"); bullets lose their dash.
 * Hyphens inside words stay (full-time, T-Mobile, e-commerce), and so do URLs and emails.
 */
export function noDashes(text: string): string {
  return String(text ?? '')
    .replace(/^[ \t]*[—–-][ \t]+/gm, '') // bullet dashes at the start of a line
    .replace(/(\d)\s*[—–]\s*(\d)/g, '$1 to $2')
    .replace(/(\d)\s+-\s+(\d)/g, '$1 to $2')
    .replace(/[ \t]+[—–-]+[ \t]+/g, ', ')
    .replace(/[ \t]*[—–]+[ \t]*/g, ', ')
    .replace(/,\s*,/g, ',')
    .replace(/, ?([.!?;:])/g, '$1')
    .replace(/^, /gm, '')
    .replace(/[ \t]{2,}/g, ' ');
}

// ---------------------------------------------------------------- more question kinds (v5 fixes)

/** "Phone extension", "Ext.": not the phone number (left empty unless required). */
export function isPhoneExtension(label: string): boolean {
  return /\b(extension|ext)\b/.test(normText(label));
}

/** "Suffix", "Name suffix" (Jr., III): only from the profile, never guessed. */
export function isNameSuffix(label: string): boolean {
  return /^(name )?suffix$|\bname suffix\b/.test(normText(label));
}

const COUNTRY_WORDS = ['afghanistan', 'albania', 'algeria', 'argentina', 'australia', 'austria', 'belgium', 'brazil', 'canada', 'china', 'france', 'germany', 'india', 'ireland', 'italy', 'japan', 'mexico', 'netherlands', 'spain', 'sweden', 'united kingdom', 'united states'];

/** A list of countries (Lever "What is your location?", Greenhouse country pickers). */
export function looksLikeCountryList(options: FieldOption[]): boolean {
  if (options.length < 10) return false;
  const texts = options.map((o) => normText(o.t));
  return COUNTRY_WORDS.filter((c) => texts.some((t) => t === c || t.startsWith(`${c} `))).length >= 5;
}

/** Options that must survive when a long list is cut for DeepSeek (the US, "Other", "Decline…"). */
const KEEP_RE = /^(united states( of america)?|usa|us|u s|america|other|none|not applicable|n a|decline.*|prefer not.*|i (do not|don t) wish.*|choose not.*)( \d+)?$/;

/**
 * A long option list cut to `max` for DeepSeek: the first ones, plus the ones people answer most
 * (United States, Other, Decline…) even when they are far down the list. Page order is kept.
 */
export function trimOptions<T extends { t: string }>(options: T[], max: number): T[] {
  if (options.length <= max) return options;
  const keep = options.filter((o, i) => i >= max - 10 && KEEP_RE.test(normText(o.t))).slice(0, 10);
  const head = options.slice(0, max - keep.length);
  return [...head, ...keep.filter((k) => !head.includes(k))];
}

// ---------------------------------------------------------------- voluntary + eligibility questions

/** "Race", "Ethnicity", "How would you describe your racial/ethnic background?" (not the Hispanic-only question). */
export function isRaceQuestion(label: string): boolean {
  const l = normText(label);
  return /\b(race|races|racial|ethnicity|ethnic|ethnicities)\b/.test(l) && !isHispanicQuestion(label);
}

/** "Are you Hispanic/Latino?" (a yes / no question of its own). */
export function isHispanicQuestion(label: string): boolean {
  const l = normText(label);
  return /\b(hispanic|latino|latina|latinx|latine)\b/.test(l) && !/\b(race|racial|races)\b/.test(l) && l.split(' ').length <= 14;
}

const EAST_ASIA = /\b(china|chinese|japan|japanese|korea|korean|taiwan|taiwanese|hong kong|mongolia|mongolian|macau|east asian)\b/;
const SOUTH_EAST_ASIA = /\b(vietnam|vietnamese|thailand|thai|philippines|filipino|indonesia|indonesian|malaysia|malaysian|singapore|cambodia|cambodian|laos|myanmar|burma|southeast asian|south east asian)\b/;
const SOUTH_ASIA = /\b(india|indian|pakistan|pakistani|bangladesh|bangladeshi|sri lanka|nepal|nepali|bhutan|south asian)\b/;

/**
 * The race option for the profile's "Ethnicity / race" ("Asian (Original China)" -> "East Asian" when the list
 * splits Asia, else "Asian"). Null when the profile says nothing or no option fits (DeepSeek decides).
 */
export function raceOption(ethnicity: string | null | undefined, options: FieldOption[]): string | null {
  const e = normText(ethnicity);
  if (!e || !options.length) return null;
  const opt = (re: RegExp, not?: RegExp) => options.find((o) => re.test(normText(o.t)) && !(not && not.test(normText(o.t))))?.k ?? null;
  const asian = /\basian?\b|\basia\b/.test(e) || EAST_ASIA.test(e) || SOUTH_EAST_ASIA.test(e) || SOUTH_ASIA.test(e);
  if (asian) {
    let sub: string | null = null;
    if (EAST_ASIA.test(e)) sub = opt(/\beast asian?\b/, /\bsouth ?east\b|\bsoutheast\b/);
    else if (SOUTH_EAST_ASIA.test(e)) sub = opt(/\bsouth ?east asian?\b|\bsoutheast asian?\b/);
    else if (SOUTH_ASIA.test(e)) sub = opt(/\bsouth asian?\b/, /\bsouth ?east\b|\bsoutheast\b/);
    return sub ?? opt(/\basian\b/, /\b(south|east|southeast|pacific|indian)\b/) ?? opt(/\basian\b/, /\bpacific\b|\bindian\b/);
  }
  const groups: Array<[RegExp, RegExp]> = [
    [/\b(white|caucasian|european)\b/, /\b(white|caucasian|european)\b/],
    [/\b(black|african)\b/, /\b(black|african)\b/],
    [/\b(hispanic|latino|latina|latinx)\b/, /\b(hispanic|latino|latina|latinx)\b/],
    [/\b(native american|american indian|alaska)\b/, /\b(american indian|alaska|indigenous|native american)\b/],
    [/\b(hawaiian|pacific islander)\b/, /\b(hawaiian|pacific)\b/],
    [/\b(middle east|middle eastern|arab|north africa)\b/, /\b(middle east|middle eastern|north africa|mena)\b/],
    [/\b(two or more|mixed|multiracial|biracial)\b/, /\b(two or more|multiracial|mixed)\b/]
  ];
  for (const [inProfile, inOption] of groups) if (inProfile.test(e)) return opt(inOption);
  if (/\b(decline|prefer not|not to say|do not wish)\b/.test(e)) return opt(/\b(decline|prefer not|not wish|don t wish|choose not)\b/);
  return null;
}

/** Yes / No option of a list ("Yes", "No, I am not", "Yes - I consent"). */
export function yesNoOption(yes: boolean, options: FieldOption[]): string | null {
  const re = yes ? /^(yes|y|true|i am|i do|i have)\b/ : /^(no|n|false|i am not|i do not|i don t|i have not)\b/;
  const hits = options.filter((o) => re.test(normText(o.t)) && !(yes && /^(i am not|i do not|i don t|i have not)\b/.test(normText(o.t))));
  return hits[0]?.k ?? null;
}

function yesNoOf(v: string | null | undefined): boolean | null {
  const t = normText(v);
  if (/^(yes|y|true)\b/.test(t)) return true;
  if (/^(no|n|false)\b/.test(t)) return false;
  return null;
}

/** "Are you Hispanic/Latino?": the profile's own answer, else from its "Ethnicity / race" (Asian -> No). */
export function hispanicOption(fields: Record<string, string>, options: FieldOption[]): string | null {
  const own = yesNoOf(fields.hispanicLatino);
  if (own !== null) return yesNoOption(own, options);
  const e = normText(fields.ethnicity);
  if (!e) return null;
  return yesNoOption(/\b(hispanic|latino|latina|latinx)\b/.test(e), options);
}

/**
 * Work-eligibility questions answered from the profile: sponsorship ("Will you now or in the future require
 * sponsorship..." -> the "Needs sponsorship" answer; "...without sponsorship?" -> the opposite), "authorized to work",
 * "18 or older". Null = not this kind of question, or the profile does not say.
 */
export function eligibilityOption(label: string, options: FieldOption[], fields: Record<string, string>): string | null {
  const l = normText(label);
  if (!options.length || l.split(' ').length > 40) return null;
  /** A citizen / permanent resident: allowed to work, and never in need of sponsorship. */
  const settled = /\bcitizen\b|\bpermanent resident\b|\bgreen ?card\b|\bnaturali[sz]ed\b/.test(normText(fields.citizenship ?? ''));
  /**
   * Needs sponsorship, and allowed to work: what the profile says itself, else what the other two fields mean.
   * A person who needs no sponsorship IS allowed to work — the other way round says nothing (someone on a work
   * visa is allowed to work now and may still need sponsorship later), so that is never read backwards. Without
   * this, SECU's "Are you authorized to work in the United States?" was left empty on a profile that says it
   * needs no sponsorship, and the whole application stopped on that one box (Workday, 2026-12-29).
   */
  const sponsor = yesNoOf(fields.requireSponsorship) ?? (settled ? false : null);
  const authorized = yesNoOf(fields.workAuthorized) ?? (sponsor === false ? true : null);
  if (/\bsponsor/.test(l)) {
    if (/\bwithout\b.{0,40}\bsponsor/.test(l)) {
      const ok = sponsor !== null ? !sponsor && authorized !== false : authorized;
      return ok === null ? null : yesNoOption(ok, options);
    }
    return sponsor === null ? null : yesNoOption(sponsor, options);
  }
  if (/\b(authori[sz]ed|legally (able|eligible|permitted)|eligible|right) to work\b|\bwork authori[sz]ation\b|\bauthori[sz]ed to (be employed|work)\b/.test(l)) {
    return authorized === null ? null : yesNoOption(authorized, options);
  }
  if (/\b(18|eighteen) (years )?(of age|old)?\s*(or|and) (older|over)\b|\bat least (18|eighteen)\b|\bover (18|eighteen)\b|\blegal (working )?age\b/.test(l)) {
    const adult = yesNoOf(fields.age18OrOlder) ?? true;
    return yesNoOption(adult, options);
  }
  return null;
}

/**
 * Yes / No questions the profile answers outside work eligibility: willing to relocate, a security clearance,
 * a conflict of interest, post-employment restrictions (non-compete), agreeing to the site's policies, text
 * messages. Only when the list really is a Yes / No pair. Null = not this kind of question, or the profile is
 * silent (then `safeYesNo` has the last word).
 */
export function preferenceOption(label: string, options: FieldOption[], fields: Record<string, string>): string | null {
  const l = normText(label);
  if (!options.length) return null;
  // "we are not hiring in these states …" questions carry their own long explanation: read before the length check
  const hiring = hiringStatesAnswer(label, fields);
  if (hiring !== null) return yesNoOption(hiring, options);
  if (l.split(' ').length > 40) return null;
  const pick = (v: string | null | undefined): string | null => {
    const b = yesNoOf(v);
    return b === null ? null : yesNoOption(b, options);
  };
  if (/\brelocat/.test(l)) return pick(fields.willingToRelocate);
  if (/\bclearance\b/.test(l)) {
    const c = normText(fields.securityClearance);
    if (!c) return null;
    // "None" / "No" / "N/A" in the profile = no clearance; any level ("Secret", "TS/SCI") = yes
    return yesNoOption(!/^(none|no|n a|not applicable|never|n)\b/.test(c), options);
  }
  if (/\bconflict of interest\b/.test(l)) return pick(fields.conflictOfInterest);
  if (/\bnon[ -]?compete\b|\bpost[ -]?employment\b|\brestrictive covenant\b|\bnon[ -]?solicit/.test(l)) return pick(fields.postEmploymentRestrictions);
  if (/\b(text|sms) messages?\b|\btext me\b/.test(l)) return pick(fields.smsOptIn);
  if (/\b(agree|accept|acknowledge|consent)\b.{0,40}\b(terms|policy|policies|conditions|notice|statement|code of conduct)\b/.test(l)) return pick(fields.agreeToPolicies);
  return null;
}

/** The states / provinces NAMED in a question ("California Colorado Connecticut …"), as codes, in the order found. */
export function statesNamed(label: string): string[] {
  const text = normText(label);
  const out: string[] = [];
  for (const [code, name] of Object.entries(US_STATES)) {
    const n = normText(name);
    if (new RegExp(`(^| )${n}( |$)`).test(text)) out.push(code);
  }
  // "NC, SC, VA, GA" — codes only when they are written as codes (upper case), never a word like "OR" / "IN" / "ME"
  for (const m of label.matchAll(/\b([A-Z]{2})\b/g)) {
    const code = m[1]!;
    if (US_STATES[code] && !out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * "Sourcewell is not hiring in the following states: California Colorado … Please answer "No" if you live in a
 * state where Sourcewell is not hiring and you are not willing to relocate" (Workday, 2026-12-29: DeepSeek was
 * asked and the box stayed at "Select One"). Answered from the profile's own state and its "Willing to relocate":
 * living in a state the employer DOES hire in -> Yes; living in one it does not -> Yes only when willing to
 * relocate. A list of the states it hires in ("we can only hire in …") is read the other way round.
 * Null = not that kind of question, or the profile does not say which state the applicant lives in.
 */
export function hiringStatesAnswer(label: string, fields: Record<string, string>): boolean | null {
  const l = normText(label);
  const noHire = /\b(not|cannot|can not|unable to|do not|does not|will not|won t|are not) (currently |able to )?(hiring|hire|employ|accept applicants?)\b|\bno longer hiring\b|\bnot hiring in\b|\bexclud(es|ed|ing) (the following )?states\b/.test(l);
  const onlyHire = /\b(only|exclusively) (hiring|hire|employ|able to hire)\b|\bhiring only in\b|\bcan only (hire|employ)\b|\bmust (live|reside|be located|be based) in\b|\bhires? only\b/.test(l);
  if (!noHire && !onlyHire) return null;
  const listed = statesNamed(label);
  if (listed.length < 2) return null;
  const mine =
    stateOf(fields.state) ??
    stateOf((fields.location ?? '').split(',')[1]) ??
    stateOf((fields.location ?? '').split(',').pop()) ??
    stateOf(fields.location);
  // only a US state answers a question about US states (a profile in Ontario is for the human)
  if (!mine || !US_STATES[mine.code.toUpperCase()]) return null;
  const inList = listed.some((c) => c.toLowerCase() === mine.code);
  // a question that names both ("we do not hire in A, B; we only hire in C") is read as the "not hiring" one
  const hires = noHire ? !inList : inList;
  if (hires) return true;
  return yesNoOf(fields.willingToRelocate) === true;
}

/** Questions where "Yes" is the answer of a candidate who wants the job (consent, willingness, ability). */
const SAY_YES_RE =
  /\b(agree|consent|accept|acknowledge|certify|confirm|understand|authori[sz]e|permit|allow)\b|\b(terms|privacy (policy|notice|statement)|policies|code of conduct|disclosure)\b|\b(true|accurate|complete|correct)\b|\bbackground (check|screening|investigation)\b|\bcredit check\b|\bdrug (test|screen)|\b(authori[sz]ed|legally (able|eligible|permitted)|eligible|right) to work\b|\bwork authori[sz]ation\b|\b(18|eighteen) (years )?(of age|old)?\s*(or|and) (older|over)\b|\bat least (18|eighteen)\b/;
const WILLING_RE =
  /\b(are you |am i )?(willing|able|available|prepared|comfortable)\b|\bcan you\b|\bdo you (agree|consent|accept|certify|understand|meet|have the)\b|\bwill you\b|\bcomply\b|\badhere\b|\bessential (job )?functions\b|\bmeet the (minimum )?(requirements|qualifications)\b|\bwork (the )?(required|flexible|rotating|overtime|weekends?|holidays?|shifts?|on ?site|in ?office|hybrid)\b|\bcommute\b|\breliable transportation\b/;
/** Questions a clean record answers with "No" (nothing in the profile says otherwise). */
const SAY_NO_RE =
  /\bever been\b|\bever (had|was|were)\b|\bconvict|\bfelon|\bmisdemeanor\b|\bcrimin|\bplead(ed)? guilty\b|\bterminated\b|\bfired\b|\bdisciplin|\bdenied\b|\brefused\b|\brevoked\b|\bsuspended\b|\bdebarred\b|\bsanction|\bbond(ing| coverage|ed)\b|\bnon[ -]?compete\b|\brestrictive covenant\b|\bconflict of interest\b|\brelated to\b|\brelative/;
const SAY_NO_NEED_RE = /\b(require|need|request)\b.{0,30}\b(accommodation|sponsorship|visa|assistance|support)\b|\bdo you (require|need)\b/;
/** Questions about having worked for / applied to this employer before (Auto bid applies to new jobs). */
const SAY_NO_BEFORE_RE = /\b(previously|before|in the past|formerly)\b.{0,30}\b(employ|work|appl|intern)|\b(employ|work|appl|intern)\w*\b.{0,30}\b(previously|before|in the past)\b/;

/**
 * LAST RESORT for a required Yes / No question nothing else could answer (not in the profile, no saved answer,
 * DeepSeek did not answer it or its answer matched no option): the answer a truthful candidate with a clean
 * record gives, so one box never stops a whole application. SECU's "Have you ever been refused or denied bond
 * coverage?" and "Are you willing to relocate?" each stopped a job on its own (Workday, 2026-12-29).
 * Null when the question is not a Yes / No pair or says nothing we can stand behind — that one is for the human.
 * The answer is marked "check ✎" on the panel, never silently "filled".
 */
export function safeYesNo(label: string, options: FieldOption[]): { key: string; yes: boolean } | null {
  const l = normText(label);
  if (l.split(' ').length > 140) return null;
  // the list must be a plain Yes / No pair ("Yes" / "No, I am not"), nothing else to choose from
  const yes = yesNoOption(true, options);
  const no = yesNoOption(false, options);
  if (!yes || !no || options.length > 3) return null;
  const sayNo = SAY_NO_RE.test(l) || SAY_NO_NEED_RE.test(l) || SAY_NO_BEFORE_RE.test(l);
  if (sayNo) return { key: no, yes: false };
  if (SAY_YES_RE.test(l) || WILLING_RE.test(l)) return { key: yes, yes: true };
  return null;
}

/**
 * The profile field that would have answered this question, or ''. Used when a required question is left empty:
 * the job's line then says what to set on the dashboard profile page instead of only naming the question.
 */
export function profileFieldFor(label: string): string {
  const l = normText(label);
  if (!l || l.split(' ').length > 40) return '';
  if (/\bsponsor/.test(l)) return 'requireSponsorship';
  if (/\b(authori[sz]ed|legally (able|eligible|permitted)|eligible|right) to work\b|\bwork authori[sz]ation\b|\bauthori[sz]ed to (be employed|work)\b/.test(l)) return 'workAuthorized';
  if (/\b(18|eighteen) (years )?(of age|old)?\s*(or|and) (older|over)\b|\bat least (18|eighteen)\b/.test(l)) return 'age18OrOlder';
  if (/\bveteran\b/.test(l)) return 'veteran';
  if (/\bdisabilit/.test(l)) return 'disability';
  if (/\bclearance\b/.test(l)) return 'securityClearance';
  if (/\brelocat/.test(l)) return 'willingToRelocate';
  if (/\b(gender|sex)\b/.test(l) && !/\b(orientation|transgender)\b/.test(l)) return 'gender';
  if (isRaceQuestion(label) || isHispanicQuestion(label)) return 'ethnicity';
  if (/\b(citizenship|immigration status|work status|visa status)\b/.test(l)) return 'citizenship';
  return '';
}

// ---------------------------------------------------------------- search suggestions

const US_ALIASES = ['united states', 'united states of america', 'usa', 'us', 'u s', 'america'];

/**
 * The best suggestion of a search box for an answer with parts ("Longwood, Florida, United States"):
 * the one holding the most parts (a state counts as its name or its code, the US as US / USA / United States).
 * Ties go to the earlier suggestion; -1 when none holds the first part.
 */
export function bestSuggestion(want: string, options: string[]): number {
  const parts = want.split(',').map((p) => normText(p)).filter(Boolean);
  if (!parts.length || !options.length) return -1;
  const variants = parts.map((p) => {
    const st = stateOf(p);
    return [...new Set([p, ...(st ? [st.code, st.name] : []), ...(US_ALIASES.includes(p) ? US_ALIASES : [])])];
  });
  const has = (t: string, v: string) => new RegExp(`(^| )${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(t);
  let best = -1;
  let bestScore = 0;
  options.forEach((o, i) => {
    const t = normText(o);
    if (!variants[0]!.some((v) => has(t, v))) return;
    let s = 3;
    for (let j = 1; j < variants.length; j++) if (variants[j]!.some((v) => has(t, v))) s += 2;
    if (t.startsWith(parts[0]!)) s += 1;
    if (t === parts.join(' ')) s += 2; // the very same text
    if (s > bestScore) {
      best = i;
      bestScore = s;
    }
  });
  return best;
}
