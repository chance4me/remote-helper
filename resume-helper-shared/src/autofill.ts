/**
 * Autofill: the parts shared by the extension (form reader, answer engine) and the server.
 * Pure functions only, so everything here is unit-tested.
 *
 * Idea: the form reader turns any page into a FORM MODEL — every question with ALL its possible
 * options (dropdown items, radio/checkbox texts, toggles…). DeepSeek gets the model plus the
 * applicant's data and answers with option KEYS, so "Man" in the profile becomes the site's "Male".
 */
import { allowsMany, isPhoneExtension, isRaceQuestion, jobPayRange, matchState, moneyAmount, salaryBandOption, salaryTarget, salaryWords, unitByAmount, payUnitOf } from './answers';

import { historyForChat, isDateQuestion, isHistoryQuestion } from './history';
import { extractAnyJsonObject } from './json';

// ---------------------------------------------------------------- form model

export type FieldKind =
  | 'text'
  | 'textarea'
  | 'email'
  | 'tel'
  | 'number'
  | 'url'
  | 'date'
  /** One option of a list: <select>, radio group, custom dropdown, Yes/No buttons. */
  | 'single_choice'
  /** Several options: checkbox group, multi-select. */
  | 'multi_choice'
  /** One checkbox or switch: options are "Checked" / "Not checked". */
  | 'checkbox'
  /** Type to search, then pick a suggestion (city, school…). */
  | 'search_choice'
  | 'file';

export interface FieldOption {
  /** Short key sent to DeepSeek ("o1"…). */
  k: string;
  /** Text the applicant sees. */
  t: string;
}

export interface FormField {
  /** Unique on the page. With iframes: "<frameId>:f<n>". */
  id: string;
  kind: FieldKind;
  label: string;
  required: boolean;
  options?: FieldOption[];
  /** The list was too long: only some options are sent; any text answer is typed + searched. */
  optionsTruncated?: boolean;
  /** Current value (text, or the selected option texts joined by "; "). */
  current?: string;
  /** Placeholder, help text, date format… */
  hint?: string;
  /** Section heading above the field ("Voluntary Self-Identification"…). */
  section?: string;
  /** Profile key this field asks for, when it is clearly a contact field (firstName, email…). */
  meaning?: string | null;
  /** Phone field with its own country-code picker ("US +1"): type the number only. */
  hasCountryCode?: boolean;
  /** The label says "(optional)" (forms that mark only the optional questions). */
  optional?: boolean;
  /** The site marks it wrong / missing (aria-invalid, an error message next to it), e.g. after Next. */
  invalid?: boolean;
}

export const TEXT_KINDS: ReadonlySet<FieldKind> = new Set(['text', 'textarea', 'email', 'tel', 'number', 'url', 'date']);
export const CHOICE_KINDS: ReadonlySet<FieldKind> = new Set(['single_choice', 'multi_choice', 'checkbox', 'search_choice']);

export const CHECKBOX_OPTIONS: FieldOption[] = [
  { k: 'on', t: 'Checked' },
  { k: 'off', t: 'Not checked' }
];

/** Max options sent for one field (country lists are cut, with "type to search"). */
export const MAX_OPTIONS = 80;

// ---------------------------------------------------------------- text helpers

export function normText(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Does the page show what we put in? Case, spaces and punctuation do not count; a phone number the site formats
 * ("(502) 513-4714" for "5025134714", "+1 502 513 4714") is the same number; a dropdown value kept as
 * "picked | shown" matches either part. `loose`: one may also contain the other (a site's longer place name).
 */
export function sameValue(shown: string | null | undefined, want: string | null | undefined, loose = false): boolean {
  const s = (shown ?? '').trim();
  for (const w0 of String(want ?? '').split(' | ')) {
    const w = w0.trim();
    if (!w) continue;
    if (s === w) return true;
    const x = normText(s);
    const y = normText(w);
    if (x && (x === y || x.replace(/ /g, '') === y.replace(/ /g, ''))) return true;
    if (loose && Math.min(x.length, y.length) > 3 && (x.includes(y) || y.includes(x))) return true;
    const dx = s.replace(/\D/g, '');
    const dy = w.replace(/\D/g, '');
    if (!/[a-z]/i.test(s) && !/[a-z]/i.test(w) && dy.length >= 7 && (dx === dy || (dx.endsWith(dy) && dx.length - dy.length <= 3))) return true;
  }
  return false;
}

/** Label text without "*", "(required)", "(optional)" and extra spaces. */
export function cleanLabel(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\(\s*(required|optional)\s*\)/gi, '')
    .replace(/\s*\*+\s*$/g, '')
    .replace(/^\s*\*+\s*/g, '')
    .trim();
}

function tokens(s: string): string[] {
  return normText(s)
    .split(' ')
    .filter((w) => w.length > 1 && !STOP.has(w));
}
const STOP = new Set(['the', 'a', 'an', 'you', 'your', 'are', 'is', 'do', 'of', 'to', 'in', 'for', 'and', 'or', 'please', 'this', 'with', 'be', 'will', 'any']);

/** 0..1 word overlap (Jaccard). */
export function similarity(a: string, b: string): number {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

// ---------------------------------------------------------------- option matching

/** Words that mean the same in application forms. Each group: all words are treated as equal. */
const SYNONYMS: string[][] = [
  ['man', 'male', 'm', 'he him', 'cisgender man'],
  ['woman', 'female', 'f', 'she her', 'cisgender woman'],
  ['yes', 'y', 'true', 'i do', 'i am', 'i have', 'agree', 'i agree', 'checked', 'on'],
  ['no', 'n', 'false', 'i do not', 'i am not', 'i have not', 'not checked', 'off'],
  ['decline', 'decline to self identify', 'decline to answer', 'prefer not to say', 'prefer not to answer', 'i don t wish to answer', 'i do not wish to answer', 'choose not to disclose', 'not specified'],
  ['us', 'usa', 'united states', 'united states of america', 'u s', 'america'],
  ['not a veteran', 'i am not a protected veteran', 'not a protected veteran', 'i am not a veteran'],
  ['no disability', 'no i do not have a disability', 'i do not have a disability', 'no i don t have a disability and have not had one in the past']
];
const SYN_INDEX = new Map<string, number>();
SYNONYMS.forEach((g, i) => g.forEach((w) => SYN_INDEX.set(w, i)));

function synGroup(s: string): number | undefined {
  return SYN_INDEX.get(normText(s));
}

/**
 * Find the option that a free text answer means ("Man" → "Male", "Yes" → "Yes, I am authorized…").
 * Returns the option key or null when it is not clear (then the field is shown to the human).
 */
export function matchOption(answer: string, options: FieldOption[]): string | null {
  const want = normText(answer);
  if (!want || !options.length) return null;
  // 1. exact text or key
  const exact = options.find((o) => normText(o.t) === want || o.k === answer.trim());
  if (exact) return exact.k;
  // 1b. a state / province: "FL" = "FL - Florida" = "Florida" = "Florida (FL)" (only in a list of states)
  const state = matchState(answer, options);
  if (state) return state;
  // 2. same synonym group (whole option text, or the option's first word: "Yes, I am…")
  const g = synGroup(want);
  if (g !== undefined) {
    const same = options.filter((o) => synGroup(o.t) === g || synGroup(normText(o.t).split(' ')[0]!) === g);
    if (same.length === 1) return same[0]!.k;
  }
  // 3. one option starts with / contains the answer as whole words
  const re = new RegExp(`(^| )${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`);
  const contains = options.filter((o) => re.test(normText(o.t)));
  if (contains.length === 1) return contains[0]!.k;
  // 3b. an amount ("160000", "$160K") and a list of salary bands ("$140k - $160k", "$170k+"): the band that holds it
  const amount = moneyAmount(answer);
  if (amount !== null) {
    const band = salaryBandOption(amount, payUnitOf(answer) ?? unitByAmount(amount), options);
    if (band) return band;
  }
  // 4. best word overlap, only when clearly better than the next one
  const scored = options.map((o) => ({ k: o.k, s: similarity(want, o.t) })).sort((a, b) => b.s - a.s);
  if (scored[0] && scored[0].s >= 0.6 && (scored.length === 1 || scored[0].s - scored[1]!.s >= 0.2)) return scored[0].k;
  return null;
}

// ---------------------------------------------------------------- profile meaning

/**
 * Contact fields filled straight from the profile (no AI): profile key + label patterns.
 * Order matters: more specific first.
 */
const MEANINGS: Array<{ key: string; re: RegExp; autocomplete?: string[] }> = [
  { key: 'email', re: /\be-?mail\b/, autocomplete: ['email'] },
  { key: 'phone', re: /\b(phone|mobile|cell|telephone)( number)?\b/, autocomplete: ['tel', 'tel-national'] },
  { key: 'linkedin', re: /\blinked ?in\b/ },
  { key: 'github', re: /\bgit ?hub\b/ },
  { key: 'website', re: /\b(website|portfolio|personal site|personal url)\b/, autocomplete: ['url'] },
  { key: 'preferredName', re: /\b(preferred|nick) ?(first )?name\b/, autocomplete: ['nickname'] },
  { key: 'middleName', re: /\bmiddle (name|initial)\b/, autocomplete: ['additional-name'] },
  { key: 'firstName', re: /\b(first|given|legal first) ?name\b|^first$/, autocomplete: ['given-name'] },
  { key: 'lastName', re: /\b(last|family|sur) ?name\b|^last$|\bsurname\b/, autocomplete: ['family-name'] },
  { key: 'name', re: /^(full |legal |your )?name$/, autocomplete: ['name'] },
  { key: 'address2', re: /\baddress (line )?2\b|\b(apt|suite|unit)\b/, autocomplete: ['address-line2'] },
  { key: 'address1', re: /\b(street )?address( line)?( 1)?\b|\bstreet\b/, autocomplete: ['address-line1', 'street-address'] },
  { key: 'city', re: /^(current )?city\b|\bcity( town)?$/, autocomplete: ['address-level2'] },
  { key: 'state', re: /^(state|province|state province|region)\b/, autocomplete: ['address-level1'] },
  { key: 'postalCode', re: /\b(zip|postal)( code)?\b/, autocomplete: ['postal-code'] },
  { key: 'country', re: /^country\b/, autocomplete: ['country', 'country-name'] },
  { key: 'location', re: /^(current |your |home )?location$|^where are you (currently )?(located|based)$|^(current )?city (and )?state$/ }
];

/** Which profile key does this field ask for? null = not a plain contact field. */
export function detectMeaning(label: string, attrs: { autocomplete?: string; name?: string; type?: string } = {}): string | null {
  const ac = (attrs.autocomplete ?? '').toLowerCase().split(/\s+/).pop() ?? '';
  if (ac && ac !== 'on' && ac !== 'off') {
    const hit = MEANINGS.find((m) => m.autocomplete?.includes(ac));
    if (hit) return hit.key;
  }
  if (attrs.type === 'email') return 'email';
  // the phone's country code ("Country Phone Code") and extension are not the phone number
  const notPhone = isCountryCodeLabel(label) || isPhoneExtension(label);
  if (attrs.type === 'tel' && !notPhone) return 'phone';
  const l = normText(label);
  if (!l || l.split(' ').length > 6) return null; // long labels are questions, not contact fields
  if (/\b(company|employer|school|university|emergency|reference|manager|recruiter|referr)/.test(l)) return null;
  if (notPhone) return null;
  // "Address URL" / "Web address" / Lever's name="urls[Address]": a link, never the street address (myLaurel,
  // 2026-12-07: the street went into the required link box and Lever refused the form)
  const link = isLinkLabel(l) || /^urls?\[/i.test(attrs.name ?? '');
  for (const m of MEANINGS) {
    if (link && PLACE_KEYS.has(m.key)) continue;
    if (m.re.test(l)) return m.key;
  }
  return null;
}

const PLACE_KEYS = new Set(['address1', 'address2', 'city', 'state', 'postalCode', 'country', 'location']);

/** A label that asks for a web address ("Address URL", "Other link", "Web address", "http://…"). */
export function isLinkLabel(label: string): boolean {
  return /\b(urls?|links?|https?|www|web ?site|web address|web page|online profile)\b/i.test(label);
}

/** Value of a profile key ("name", "firstName"…) from the profile. */
export function profileValue(key: string, profile: { name: string; email: string; fields: Record<string, string> }): string {
  const f = profile.fields;
  const parts = profile.name.trim().split(/\s+/);
  switch (key) {
    case 'name':
      return profile.name;
    case 'email':
      return profile.email || f.email || '';
    case 'firstName':
      return f.firstName || parts[0] || '';
    case 'lastName':
      return f.lastName || (parts.length > 1 ? parts[parts.length - 1]! : '');
    case 'preferredName':
      return f.preferredName || f.firstName || parts[0] || '';
    default:
      return f[key] ?? '';
  }
}

/**
 * Phone number without the country code, for forms with a separate country-code picker:
 * "+1 323-375-4386" -> "(323) 375-4386"; "+44 7700 900123" -> "7700 900123".
 */
export function nationalPhone(phone: string): string {
  const raw = phone.trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return usFormat(digits.slice(1));
  if (digits.length === 10 && !raw.startsWith('+')) return usFormat(digits);
  if (raw.startsWith('+')) {
    const m = raw.match(/^\+\d{1,3}[\s.-]+(.+)$/) ?? raw.match(/^\+\(\d{1,3}\)\s*(.+)$/);
    if (m) return m[1]!.trim();
  }
  return raw;
}

function usFormat(d: string): string {
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d;
}

/** A field that is the phone's country code ("Country code", "Phone country"). */
export function isCountryCodeLabel(label: string): boolean {
  return /\b(country|dial|phone|calling)\s*(code|prefix)\b|\bphone country\b/i.test(label);
}

// ---------------------------------------------------------------- answer memory

/**
 * Questions about THIS job/company are never reused for another job. Nor are work history / education questions
 * (an employer, a job title, a school, a degree, the dates of an entry: they come from the resume made for each job,
 * which differs from job to job) and date questions (a date goes stale).
 */
export function isJobSpecific(question: string, company = ''): boolean {
  const q = normText(question);
  const c = normText(company);
  if (c && c.length > 2 && q.includes(c)) return true;
  if (isHistoryQuestion(question) || isDateQuestion(question)) return true;
  if (/\bcover letter\b/.test(q)) return true;
  if (/\bwhy\b.*\b(us|company|role|position|team|join|interested|want|apply|here)\b/.test(q)) return true;
  if (/\b(what|which) (excites|interests|attracts) you\b/.test(q)) return true;
  return false;
}

/** Key for the answer memory: normalized question, company name replaced. */
export function questionKey(question: string, company = ''): string {
  let q = normText(cleanLabel(question));
  const c = normText(company);
  if (c && c.length > 2) q = q.split(c).join('company');
  return q.slice(0, 300);
}

export interface MemoryEntry {
  questionKey: string;
  question: string;
  kind: FieldKind;
  /** Text answer, or the chosen option text(s) joined by " | ". */
  answer: string;
}

/** Best saved answer for a question (same key, or very similar wording). */
export function findMemory(question: string, memory: MemoryEntry[], company = ''): MemoryEntry | null {
  if (isJobSpecific(question, company)) return null;
  const key = questionKey(question, company);
  const same = memory.find((m) => m.questionKey === key);
  if (same) return same;
  let best: { m: MemoryEntry; s: number } | null = null;
  for (const m of memory) {
    const s = similarity(key, m.questionKey);
    if (s >= 0.75 && (!best || s > best.s)) best = { m, s };
  }
  return best?.m ?? null;
}

// ---------------------------------------------------------------- DeepSeek messages

export interface ApplyContextInput {
  job: {
    title: string;
    company: string;
    location?: string | null;
    workModel?: string | null;
    employmentType?: string | null;
    salaryText?: string | null;
    description: string;
    url?: string | null;
  };
  company?: {
    foundedYear?: number | null;
    employeeMin?: number | null;
    employeeMax?: number | null;
    sizeRaw?: string | null;
    industry?: string | null;
    hqLocation?: string | null;
    website?: string | null;
    description?: string | null;
  } | null;
  profile: { name: string; email: string; fields: Record<string, string> };
  /** The resume made for this job (JSON), so answers match it. */
  resume?: unknown;
}

export const APPLY_RULES = `RULES
- Answer shortly and clearly, as the applicant, in first person.
- Use only the facts above. Never invent employers, job titles, dates, degrees, GPA, licenses, certifications or links.
- For questions with options, answer ONLY with the option key(s) given (for example "o2"). Pick the option that means the same as the applicant data (for example applicant "Man" -> option "Male").
- Voluntary questions (gender, race, veteran, disability…): use the applicant data; if it is not given, pick the "decline / prefer not to say" option.
- "Have you worked for this company before?" / "Do you work here now?" -> No, unless the data says so.
- Salary / compensation amounts: the SALARY TO ANSWER above, ONE number in digits only (no $ sign, no commas, no "K",
  no range). The rule it comes from: when my salary min to max overlaps the job's salary range, the middle of the
  overlap (mine 120000 to 200000, the job's 102000 to 204000: 160000); no overlap: my expected salary; no expected
  salary either: the middle of the job's range. Asked per hour: that yearly amount / 2080; per month: / 12. A list of
  salary bands: the band that holds that number.
- Links (LinkedIn, GitHub, website, portfolio, X/Twitter, Facebook, other social URL): only a URL that is in my data or my
  resume; if there is none, answer null. Never make up a link.
- GPA: only the GPA in my data or resume; if there is none, answer null.
- A question that says what to write when it does not apply to me ("If you have no familial relationships please
  write 'n/a'", "Referrer (N/A if none)"): when my data does not show it applies, answer exactly those words
  ("n/a"). Relatives at the company, referrals by an employee, former employment there: none, unless my data says so.
- ANSWER EVERY OTHER QUESTION. Never answer null, "None", "N/A" or "not sure", and never leave one out.
  When the data does not say, give the answer a strong, qualified candidate for this remote role would give in a normal
  application, consistent with the resume (skills and years from the resume; availability "immediately / 2 weeks";
  willing to work remote and travel occasionally; how did you hear about us -> "Job board"; etc.).
- Choice questions: ALWAYS pick one of the given options (the closest one). Checkboxes like "I agree / I confirm" -> "on".
  Lists that allow several picks: pick ONE unless the question says "select all that apply"; never two picks that contradict
  each other (for example two different year ranges).
- Lists with levels show "Group › Choice" (for example "Job Board › LinkedIn"): pick the full "Group › Choice" option.
- Race / ethnicity: the option that matches my data (for example Chinese origin -> "East Asian" when the list has it,
  else "Asian"). Pick ONE option, never several, even when the question says "mark all that apply".
- Languages: I speak ONLY English (native / fluent in English). Any question about the languages I speak, read or write
  -> English only; never Chinese or any other language, whatever my origin or ethnicity. "Do you speak another language?",
  "Are you bilingual?" -> No. Language proficiency questions are about English: the highest level (native / fluent).
- Name suffix (Jr., III), middle name, phone extension: only from my data; if not given, answer null.
- Work history and education entries (Company name, Title, Start date month / year, End date month / year, Current role,
  School, Degree, Discipline): copy them from WORK HISTORY AND EDUCATION. The form's first entry is Job 1 (School 1), the
  second Job 2, and so on. Start month and start year both come from the Start; end month and end year both from the End:
  never mix them. "Current role" / "I currently work here" only when the End is Present.
- Text questions: always write an answer (short, specific, first person; open questions 2-4 sentences from the resume).
- Never use dash punctuation (an em dash, an en dash or a spaced hyphen): use commas or periods. Hyphens inside words
  (full-time) are fine.
- Reply ONLY with one JSON object, no other text.`;

const line = (label: string, v: unknown) => (v === null || v === undefined || v === '' ? '' : `${label}: ${v}\n`);

/** First message of an apply chat: the job, company, applicant and the rules. */
export function buildApplyContext(c: ApplyContextInput, maxDescription = 12_000, maxResume = 10_000): string {
  const co = c.company ?? {};
  const size = co.sizeRaw || (co.employeeMin || co.employeeMax ? `${co.employeeMin ?? '?'}-${co.employeeMax ?? '?'}` : '');
  const fields = Object.entries(c.profile.fields)
    .filter(([k, v]) => v && k !== 'autofillNotes')
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  const resume = c.resume ? JSON.stringify(c.resume).slice(0, maxResume) : '';
  // the salary to answer, by the salary rule (the profile's range against the job's)
  const pay = salaryTarget(c.profile.fields, jobPayRange(c.job));
  const salary = pay ? `SALARY TO ANSWER: ${salaryWords(pay)} (${pay.why})\n` : '';
  return (
    // first line = the chat's title in DeepSeek's chat list: easy to find the chat of a job later
    `Application questions — ${c.job.title} at ${c.job.company}\n` +
    `I am applying for this job. Below is the job, the company and my data. I will send you questions from the application form.\n\n` +
    `JOB\n${line('Title', c.job.title)}${line('Company', c.job.company)}${line('Job type', c.job.employmentType)}${line('Work model', c.job.workModel)}` +
    `${line('Location', c.job.location)}${line('Salary range', c.job.salaryText)}${line('Job URL', c.job.url)}` +
    `Description:\n${c.job.description.slice(0, maxDescription)}\n\n` +
    `COMPANY\n${line('Founded', co.foundedYear)}${line('Employees', size)}${line('Industry', co.industry)}${line('Headquarters', co.hqLocation)}${line('Website', co.website)}${line('About', co.description)}\n` +
    `APPLICANT\n${line('Full name', c.profile.name)}${line('Email', c.profile.email)}${fields}\n${salary}` +
    (c.profile.fields.autofillNotes ? `\nNOTES FROM THE APPLICANT\n${c.profile.fields.autofillNotes}\n` : '') +
    (resume ? `\nMY RESUME FOR THIS JOB (JSON)\n${resume}\n` : '') +
    (c.resume ? `\n${historyForChat(c.resume)}` : '') +
    `\n${APPLY_RULES}\n\nBased on the information above, answer my questions shortly and clearly whenever I send them. Answer every question; never answer null.\nNow reply only with {"ready": true}.`
  );
}

/** Compact field list for DeepSeek (no internal data). */
export function fieldsForPrompt(fields: FormField[]) {
  return fields.map((f) => {
    const o: Record<string, unknown> = { id: f.id, type: f.kind, question: f.label };
    if (f.required) o.required = true;
    if (f.section) o.section = f.section;
    if (f.hint) o.hint = f.hint;
    if (f.options?.length) o.options = Object.fromEntries(f.options.map((x) => [x.k, x.t]));
    if (f.optionsTruncated) o.note = 'list shortened: you may answer with the exact text instead of a key';
    return o;
  });
}

/** A batch of form questions for the apply chat. */
export function buildQuestionMessage(fields: FormField[]): string {
  return (
    `Answer these application form questions. Reply ONLY with a JSON object: {"<id>": answer}.\n` +
    `- single_choice / search_choice: one option key, e.g. "o2"\n` +
    `- multi_choice: an array of option keys, e.g. ["o1","o4"]\n` +
    `- checkbox: "on" or "off"\n` +
    `- text / textarea / number / date…: the text (short; textarea: 2-5 sentences)\n` +
    `Answer EVERY id. Never null / "None" / "not sure": when the data does not say, give the answer a strong qualified candidate would give. ` +
    `Only exceptions: a link (LinkedIn / GitHub / website URL) that is not in my data or resume, a name suffix, a phone extension -> null.\n\n` +
    JSON.stringify(fieldsForPrompt(fields))
  );
}

// ---------------------------------------------------------------- DeepSeek reply

export type FieldAnswer =
  | { id: string; status: 'ok'; text?: string; pick?: string[]; source: 'profile' | 'resume' | 'memory' | 'ai' | 'human' }
  | { id: string; status: 'none' | 'invalid'; reason: string; optional?: boolean };

/** LinkedIn / GitHub / website / portfolio questions: only a real link from the profile or resume, never a made-up one. */
export function isLinkQuestion(f: Pick<FormField, 'label' | 'meaning' | 'kind'> & { section?: string }): boolean {
  if (f.meaning === 'linkedin' || f.meaning === 'github' || f.meaning === 'website') return true;
  if (f.kind === 'url') return true;
  if (f.kind !== 'text' || f.label.length > 80 || /hear about|referr|source/i.test(f.label)) return false;
  // Workday's "Social Network URLs" (Facebook, LinkedIn, "X"): DeepSeek made up "https://www.brian.com" for a required
  // "X" (Velera, 2026-12-07; the site refused it: "Invalid Twitter username")
  if (/^x( \((formerly )?twitter\))?\s*\*?$/i.test(f.label.trim())) return true;
  if (/\bsocial (network|media)\b|^(links?|web ?sites?|urls?|online (presence|profiles?))$/i.test((f.section ?? '').trim())) return true;
  return /\b(linked ?in|git ?hub|twitter|x\.com|portfolio|web ?site|personal (site|url|page)|blog|dribbble|behance|stack ?overflow|medium|kaggle|social|facebook|instagram|tiktok|youtube|threads|mastodon|bluesky|url|link)\b/i.test(f.label);
}

/**
 * The JSON object of a DeepSeek answer, even with thinking text before it, closing sentences after it,
 * ```json fences or stray braces. Prefers an object with form answer ids (q1…/f1…), cover_letter or ready.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  return extractAnyJsonObject(text, (o) => Object.keys(o).some((k) => /^(q|f)\d+$|^\d+:f\d+$|^cover_?letter$|^ready$/i.test(k)));
}

const isNone = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && /^\s*(none|null|n\/a|unknown|not sure)?\s*$/i.test(v));

const NA_WORD = String.raw`n\/a|n\.a\.|na|none|not applicable|nil`;
const Q_OPEN = `["'“‘\`]`;
const Q_CLOSE = `["'”’\`]`;
const NA_VERB = String.raw`(?:write|enter|type|put|input|respond(?: with)?|reply(?: with)?|answer(?: with)?|state|indicate|use|say|fill(?: it)?(?: in)?(?: with)?|mark(?: it)?(?: as)?|list)`;
/** The question itself sets the case where it does not apply ("If you have no …", "If none", "otherwise"). */
const NA_CONDITION =
  /\b(if (you )?(have|are|do|did|were|was|had)? ?(no|not|none)\b|if you (don't|do not|didn't|did not|haven't|have not|aren't|are not|weren't|were not)\b|if (this|it|that|the question) (does not|doesn't|do not|don't) apply|if not applicable|if none|if no\b|if not\b|otherwise|if (there is|there are|there's) (no|none|nothing)|not applicable)/i;

/**
 * The words a TEXT question asks for when it does not apply to the applicant, as the question writes them:
 * "If you have no familial relationships please write 'n/a'." → "n/a"; "Referrer name (N/A if none)" → "N/A";
 * "If not, enter None" → "None". Null when the question does not say.
 */
export function notApplicableWord(label: string): string | null {
  const t = label.replace(/\s+/g, ' ');
  // "N/A if none" / "'n/a' if you do not": the case is in the same words
  const selfIf = new RegExp(`(?:^|[\\s(:,])${Q_OPEN}?(${NA_WORD})${Q_CLOSE}?\\s+(?:if|when)\\s+(?:none|not|no|n\\/a|you|this|it|there|applicable|nothing)\\b`, 'i').exec(t);
  if (selfIf) return selfIf[1]!;
  if (!NA_CONDITION.test(t)) return null;
  // "please write 'n/a'", "enter “None”"
  const quoted = new RegExp(`\\b${NA_VERB}\\s*(?:it\\s+)?(?:as\\s+|with\\s+|in\\s+)?:?\\s*${Q_OPEN}([^"'”’\`]{1,20})${Q_CLOSE}`, 'i').exec(t);
  if (quoted && quoted[1]!.trim()) return quoted[1]!.trim();
  // "please write N/A", "type none"
  const bare = new RegExp(`\\b${NA_VERB}\\s*(?:it\\s+)?(?:as\\s+|with\\s+)?:?\\s*(${NA_WORD})(?![\\w/])`, 'i').exec(t);
  return bare ? bare[1]! : null;
}

/** An answer that only says "it does not apply" (n/a, none, no, null): replaced by the words the question asks for. */
const NA_ANSWER = /^\s*(none|null|n\/?a|n\.a\.|not applicable|no|nil|nothing|unknown|not sure|no relationships?|-)?\s*\.?\s*$/i;

/**
 * Check DeepSeek's answer for each field: keys must exist in that field's options;
 * a text answer to a choice field is matched to an option ("Man" -> "Male").
 */
export function checkAnswers(fields: FormField[], reply: Record<string, unknown>): FieldAnswer[] {
  return fields.map((f): FieldAnswer => {
    let v = reply[f.id];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      v = o.pick ?? o.key ?? o.keys ?? o.value ?? o.text ?? o.answer ?? null;
    }
    // "If you have no familial relationships please write 'n/a'": an empty / "N/A" / "None" answer is exactly what
    // the question asks for, written its way (it used to be thrown away as "not sure" and the required box stayed empty)
    if (TEXT_KINDS.has(f.kind) && (v === null || v === undefined || (typeof v === 'string' && NA_ANSWER.test(v)))) {
      const na = notApplicableWord(f.label);
      if (na) return { id: f.id, status: 'ok', text: na, source: 'ai' };
    }
    if (isNone(v) || (Array.isArray(v) && !v.length)) return { id: f.id, status: 'none', reason: 'DeepSeek was not sure.' };
    if (f.kind === 'file') return { id: f.id, status: 'none', reason: 'File field.' };

    if (TEXT_KINDS.has(f.kind)) {
      const text = Array.isArray(v) ? v.join(', ') : String(v);
      return { id: f.id, status: 'ok', text: text.trim(), source: 'ai' };
    }

    const options = f.kind === 'checkbox' ? CHECKBOX_OPTIONS : (f.options ?? []);
    const list = (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean);
    const picks: string[] = [];
    for (const item of list) {
      const key = options.find((o) => o.k === item)?.k ?? matchOption(item, options);
      if (key) picks.push(key);
      else if (f.kind === 'search_choice' || f.optionsTruncated) return { id: f.id, status: 'ok', text: item, source: 'ai' };
      else return { id: f.id, status: 'invalid', reason: `"${item}" is not one of the options.` };
    }
    // one pick, unless the question really asks for several ("select all that apply"): no contradicting picks
    if ((f.kind !== 'multi_choice' || !allowsMany(f.label, f.options) || isRaceQuestion(f.label)) && picks.length > 1) picks.length = 1;
    return { id: f.id, status: 'ok', pick: [...new Set(picks)], source: 'ai' };
  });
}

/** Option texts of a pick (for the answer memory and the checklist). */
export function pickText(field: FormField, pick: string[] | undefined): string {
  const options = field.kind === 'checkbox' ? CHECKBOX_OPTIONS : (field.options ?? []);
  return (pick ?? []).map((k) => options.find((o) => o.k === k)?.t ?? k).join(' | ');
}

/** Turn a saved answer back into an answer for this page's options. */
export function answerFromMemory(field: FormField, m: MemoryEntry): FieldAnswer {
  if (TEXT_KINDS.has(field.kind)) return { id: field.id, status: 'ok', text: m.answer, source: 'memory' };
  const options = field.kind === 'checkbox' ? CHECKBOX_OPTIONS : (field.options ?? []);
  const picks = m.answer
    .split(' | ')
    .map((t) => matchOption(t, options))
    .filter((k): k is string => !!k);
  if (!picks.length) {
    if (field.kind === 'search_choice') return { id: field.id, status: 'ok', text: m.answer, source: 'memory' };
    return { id: field.id, status: 'none', reason: 'Saved answer does not match these options.' };
  }
  return { id: field.id, status: 'ok', pick: field.kind === 'multi_choice' && allowsMany(field.label, field.options) && !isRaceQuestion(field.label) ? picks : [picks[0]!], source: 'memory' };
}

// ---------------------------------------------------------------- platforms (recipes)

/** Known application platforms, detected from the page URL. Recipes are saved per platform or per host. */
export const PLATFORMS: Array<{ key: string; re: RegExp }> = [
  { key: 'workday', re: /(myworkdayjobs|myworkdaysite|workday)\.com/i },
  { key: 'greenhouse', re: /greenhouse\.io/i },
  { key: 'lever', re: /lever\.co/i },
  { key: 'ashby', re: /ashbyhq\.com/i },
  { key: 'icims', re: /icims\.com/i },
  { key: 'smartrecruiters', re: /smartrecruiters\.com/i },
  { key: 'taleo', re: /taleo\.net/i },
  { key: 'successfactors', re: /(successfactors|sapsf)\.(com|eu)/i },
  { key: 'bamboohr', re: /bamboohr\.com/i },
  { key: 'jobvite', re: /jobvite\.com/i },
  { key: 'workable', re: /workable\.com/i },
  { key: 'adp', re: /adp\.com/i },
  { key: 'paylocity', re: /paylocity\.com/i },
  { key: 'ukg', re: /(ultipro|ukg)\.com/i },
  { key: 'oracle', re: /oraclecloud\.com/i }
];

export function detectPlatform(url: string): string | null {
  return PLATFORMS.find((p) => p.re.test(url))?.key ?? null;
}

/** More application sites (shown and searched by name; not used for form recipes). */
const MORE_SITES: Array<{ key: string; re: RegExp }> = [
  { key: 'rippling', re: /rippling\.com/i },
  { key: 'jazzhr', re: /(jazzhr|applytojob)\.com/i },
  { key: 'breezy', re: /breezy\.hr/i },
  { key: 'recruitee', re: /recruitee\.com/i },
  { key: 'teamtailor', re: /teamtailor\.com/i },
  { key: 'pinpoint', re: /pinpointhq\.com/i },
  { key: 'gem', re: /gem\.com/i },
  { key: 'jobdiva', re: /jobdiva\.com/i },
  { key: 'comeet', re: /comeet\.(com|co)/i },
  { key: 'recruiterflow', re: /recruiterflow\.com/i },
  { key: 'careerplug', re: /careerplug\.com/i },
  { key: 'gohire', re: /gohire\.io/i },
  { key: 'dayforce', re: /dayforcehcm\.com/i }
];

/** Every site name the Jobs tab knows (for its suggestions). */
export const SITE_NAMES = [...PLATFORMS, ...MORE_SITES].map((p) => p.key);

/**
 * Address parts a site name stands for when searching apply links ("ukg" → ultipro.com too). "greenhouse" also
 * finds Greenhouse forms placed on a company's own careers page ("acme.com/careers?gh_jid=123").
 */
export function siteTerms(site: string): string[] {
  const k = site.trim().toLowerCase();
  const extra: Record<string, string[]> = {
    ukg: ['ultipro', 'ukg'],
    successfactors: ['successfactors', 'sapsf'],
    jazzhr: ['jazzhr', 'applytojob'],
    workday: ['workday'],
    oracle: ['oraclecloud', 'taleo'],
    greenhouse: ['greenhouse', 'gh_jid=']
  };
  return extra[k] ?? [k];
}

/** Is this apply link on the site typed in a search box ("greenhouse", "ashby", or any part of the address)? '' = every site. */
export function onSite(applyUrl: string | null | undefined, site: string): boolean {
  const k = site.trim().toLowerCase();
  if (!k) return true;
  if (!applyUrl) return false;
  const u = applyUrl.toLowerCase();
  return siteOf(applyUrl) === k || siteTerms(k).some((t) => u.includes(t));
}

/** The site a job is applied on: "greenhouse", "ashby"… or the apply link's host ("careers.acme.com"); '' = unknown. */
export function siteOf(applyUrl: string | null | undefined): string {
  if (!applyUrl) return '';
  const known = [...PLATFORMS, ...MORE_SITES].find((p) => p.re.test(applyUrl));
  if (known) return known.key;
  try {
    return new URL(applyUrl).hostname.toLowerCase().replace(/^(www|jobs|careers|apply|boards)\./, '');
  } catch {
    return '';
  }
}

/** Recipe keys to look up for a page, most specific first: "host:<host>", "platform:<key>". */
export function recipeKeys(url: string): string[] {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    /* not a URL */
  }
  const p = detectPlatform(url);
  return [host ? `host:${host}` : '', p ? `platform:${p}` : ''].filter(Boolean);
}
