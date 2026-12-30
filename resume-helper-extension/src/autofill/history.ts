/**
 * Work history and education questions answered from the resume made for this job, entry by entry (which entry and
 * part a question is: resume-helper-shared src/history.ts). The employer, title, location, school, degree and field
 * of study as the resume has them; the month and the year of a date both from the same end of the period ("Oct 2023
 * - Sep 2026": Start date month October, Start date year 2023; DeepSeek once wrote 2026 there); "Current role" ticked
 * only for a job that ends "Present". Never from the answer memory: the resume differs from job to job.
 */
import {
  TEXT_KINDS,
  degreeOnly,
  historySlots,
  matchOption,
  monthName,
  monthNumber,
  normText,
  resumeHistory,
  sameValue,
  type FieldAnswer,
  type FieldOption,
  type FormField,
  type HistorySlot,
  type PeriodPoint,
  type SchoolHistoryEntry,
  type WorkHistoryEntry
} from 'resume-helper-shared';
import { dateFormatOf, formatDate, parseDate } from './dates';

export type HistoryField = Pick<FormField, 'id' | 'label' | 'kind' | 'section' | 'hint' | 'options' | 'optionsTruncated' | 'required'>;

export interface HistoryResult {
  /** The work history / education questions of the page (by field id). */
  slots: Map<string, HistorySlot>;
  /** Those of `ask` answered from the resume. A question with a slot and no answer here goes to DeepSeek, never to the memory. */
  answers: Map<string, FieldAnswer>;
  /** Answers whose month is not in the resume ("2011 - 2015", a current job's end): only their year counts. */
  guessed: Set<string>;
}

type Ok = (x: { text?: string; pick?: string[] }) => FieldAnswer;
type None = (reason: string, optional?: boolean) => FieldAnswer;

/**
 * `page`: every question of the page in page order (an entry is made of the questions around it); `ask`: the ones
 * to answer now. `resumeJson`: the resume made for this job.
 */
export function historyAnswers(page: HistoryField[], ask: HistoryField[], resumeJson: unknown, today = new Date()): HistoryResult {
  const list = [...page];
  for (const f of ask) if (!list.some((x) => x.id === f.id)) list.push(f);
  const slots = historySlots(list);
  const answers = new Map<string, FieldAnswer>();
  const guessed = new Set<string>();
  const data = resumeHistory(resumeJson);
  if (!data.work.length && !data.education.length) return { slots, answers, guessed };
  // the parts each entry asks ("Current role" there: the site greys out / hides the end date once it is ticked)
  const parts = new Map<string, HistorySlot[]>();
  for (const f of list) {
    const s = slots.get(f.id);
    if (!s) continue;
    const k = `${s.kind}#${s.index}`;
    parts.set(k, [...(parts.get(k) ?? []), s]);
  }
  for (const f of ask) {
    const slot = slots.get(f.id);
    if (!slot) continue;
    const a = answerFor(f, slot, data, parts.get(`${slot.kind}#${slot.index}`) ?? [], today);
    if (!a) continue;
    answers.set(f.id, a);
    const entry = slot.kind === 'work' ? data.work[slot.index] : data.education[slot.index];
    const point = !entry ? null : slot.part === 'start' ? entry.start : slot.part === 'end' ? entry.end : null;
    if (point && slot.unit !== 'year' && (point === 'present' || point.month === null)) guessed.add(f.id);
  }
  return { slots, answers, guessed };
}

/**
 * Does the box already show this answer (in any format)? No answer here: nothing to put right. "October" is month
 * "10", "10/01/2023" is "10/2023", "Keystone Endpoint Systems, Inc." is "Keystone Endpoint Systems". `yearOnly`: the
 * month was not in the resume (any month shown is fine, only the year must be the resume's).
 */
export function showsAnswer(f: Pick<FormField, 'kind' | 'options' | 'current'>, a: FieldAnswer | undefined, yearOnly = false): boolean {
  if (!a || a.status !== 'ok') return true;
  const now = (f.current ?? '').trim();
  if (f.kind === 'checkbox') return (now === 'Checked') === (a.pick?.[0] === 'on');
  if (!now) return false;
  const wants = a.pick?.length ? a.pick.map((k) => f.options?.find((o) => o.k === k)?.t ?? '').filter(Boolean) : [a.text ?? ''];
  return wants.every((w) => shows(now, w.trim(), yearOnly));
}

function shows(now: string, want: string, yearOnly: boolean): boolean {
  if (!want) return true;
  if (yearOnly) {
    const y = /\b(?:19|20)\d{2}\b/.exec(want)?.[0];
    return !y || new RegExp(`\\b${y}\\b`).test(now);
  }
  if (/^\d{4}$/.test(want)) return now.replace(/\D/g, '') === want;
  const m = monthNumber(want);
  if (m !== null && (/^\d{1,2}$/.test(want) || /^[a-z]+$/i.test(want))) return monthNumber(now) === m;
  if (/\d[/.-]\d/.test(want)) {
    const a = parseDate(now);
    const b = parseDate(want);
    if (a && b) return a.y === b.y && a.m === b.m;
  }
  return now.split('; ').some((x) => sameValue(x, want, true));
}

function answerFor(f: HistoryField, slot: HistorySlot, data: ReturnType<typeof resumeHistory>, parts: HistorySlot[], today: Date): FieldAnswer | null {
  const ok: Ok = (x) => ({ id: f.id, status: 'ok', ...x, source: 'resume' });
  const none: None = (reason, optional = !f.required) => ({ id: f.id, status: 'none', reason, ...(optional ? { optional: true } : {}) });
  const work = slot.kind === 'work' ? data.work[slot.index] : undefined;
  const school = slot.kind === 'education' ? data.education[slot.index] : undefined;
  const entry = work ?? school;
  if (!entry) {
    const have = slot.kind === 'work' ? data.work.length : data.education.length;
    // no school in the resume at all: DeepSeek (it has the profile); an entry past the resume's: never made up
    if (!have) return null;
    return none(`The form asks for ${slot.kind === 'work' ? 'job' : 'school'} ${slot.index + 1}; the resume for this job has ${have}: left empty.`);
  }
  switch (slot.part) {
    case 'company':
      return work ? textAnswer(f, work.company, ok) : null;
    case 'title':
      return work ? textAnswer(f, work.title, ok) : null;
    case 'location':
      return work ? textAnswer(f, work.location, ok) : null;
    // the entry's own place: the employer's from the resume, the school's only when the resume says it. Nothing
    // in the resume → DeepSeek (it has the company / the school); the profile's home address is never used here
    case 'city':
    case 'state':
    case 'country':
      return work ? textAnswer(f, placePart(work.location, slot.part), ok) : null;
    case 'school':
      return school ? schoolAnswer(f, school.school, ok) : null;
    case 'degree':
      return school ? degreeAnswer(f, school.degree, parts.some((p) => p.part === 'discipline'), ok, none) : null;
    case 'discipline':
      return school ? textAnswer(f, school.field, ok) : null;
    case 'current':
      return currentAnswer(f, isCurrent(entry, today), ok, none);
    case 'start':
    case 'end':
      return dateAnswer(f, slot, entry, parts, today, ok, none);
    default:
      // a role description, a GPA: DeepSeek / the GPA rule
      return null;
  }
}

/**
 * One part of an entry's location line ("Austin, Texas, United States" → city "Austin", state "Texas", country
 * "United States"). Only what the line really says: a line of one word is the city, and no country is invented.
 */
function placePart(location: string, part: 'city' | 'state' | 'country'): string {
  const bits = location.split(',').map((b) => b.trim()).filter(Boolean);
  if (!bits.length) return '';
  const country = bits.length >= 3 ? bits[bits.length - 1]! : '';
  if (part === 'country') return country;
  if (part === 'city') return bits[0]!;
  const state = bits.length >= 3 ? bits[bits.length - 2]! : bits.length === 2 ? bits[1]! : '';
  return state;
}

/** A box: the text; a list: its option (a long or searched list: the text, found when it is opened). */
function textAnswer(f: HistoryField, value: string, ok: Ok): FieldAnswer | null {
  const v = value.trim();
  if (!v || f.kind === 'checkbox' || f.kind === 'file') return null;
  if (TEXT_KINDS.has(f.kind)) return ok({ text: v });
  if (f.options?.length) {
    const k = matchOption(v, f.options);
    if (k) return ok({ pick: [k] });
    return f.kind === 'search_choice' || f.optionsTruncated ? ok({ text: v }) : null;
  }
  return ok({ text: v });
}

/** A school list without the school: its "Other". */
function schoolAnswer(f: HistoryField, name: string, ok: Ok): FieldAnswer | null {
  const a = textAnswer(f, name, ok);
  if (a || !f.options?.length) return a;
  const other = f.options.find((o) => /^other\b/i.test(o.t.trim()));
  return other ? ok({ pick: [other.k] }) : null;
}

const LEVELS: Array<[string, RegExp]> = [
  ['mba', /\bm ?b ?a\b|\bmaster of business administration\b/],
  ['jd', /\bj ?d\b|\bjuris doctor\b/],
  ['md', /\bm ?d\b|\bdoctor of medicine\b/],
  ['doctorate', /\bph ?d\b|\bdoctor(?:ate|al)?\b|\bd ?phil\b/],
  ['master', /\bmasters?\b|\bmaster s\b|\bm ?sc?\b|\bm ?a\b|\bm ?eng\b|\bm ?tech\b|\bgraduate degree\b/],
  ['bachelor', /\bbachelors?\b|\bbachelor s\b|\bb ?sc?\b|\bb ?a\b|\bb ?eng\b|\bb ?tech\b|\bundergraduate\b|\b(?:4|four) year degree\b/],
  ['associate', /\bassociates?\b|\bassociate s\b|\b(?:2|two) year degree\b/],
  ['highschool', /\bhigh school\b|\bged\b|\bsecondary\b/]
];
const levelOf = (t: string) => LEVELS.find(([, re]) => re.test(normText(t)))?.[0] ?? null;
const flavorOf = (t: string) => {
  const s = normText(t);
  return /\bscience\b|\b[bm] ?sc?\b/.test(s) ? 'science' : /\barts?\b|\b[bm] ?a\b/.test(s) ? 'arts' : /\bengineering\b|\b[bm] ?eng\b/.test(s) ? 'engineering' : null;
};

/**
 * The option of a degree list: the same text, else the same level ("Bachelor of Science in Computer Science" →
 * "Bachelor's Degree" / "Bachelor of Science (B.S.)", never "Bachelor of Arts" when a Science one is there).
 */
export function degreeOption(options: FieldOption[], degree: string): string | null {
  const want = normText(degree);
  const exact = options.find((o) => normText(o.t) === want) ?? options.find((o) => normText(o.t) === normText(degreeOnly(degree)));
  if (exact) return exact.k;
  const level = levelOf(degree);
  if (!level) return matchOption(degree, options);
  const same = options.filter((o) => levelOf(o.t) === level);
  if (!same.length) return null;
  const flavor = flavorOf(degree);
  return (same.find((o) => !!flavor && flavorOf(o.t) === flavor) ?? same.find((o) => !flavorOf(o.t)) ?? same[0]!).k;
}

function degreeAnswer(f: HistoryField, degree: string, fieldAsked: boolean, ok: Ok, none: None): FieldAnswer | null {
  if (!degree) return null;
  // the field of study has its own question: "Bachelor of Science" here, "Computer Science" there
  const text = fieldAsked ? degreeOnly(degree) : degree;
  if (TEXT_KINDS.has(f.kind)) return ok({ text });
  if (f.options?.length) {
    const k = degreeOption(f.options, degree);
    if (k) return ok({ pick: [k] });
    if (f.kind === 'search_choice' || f.optionsTruncated) return ok({ text: degreeOnly(degree) });
    return none(`No option of this list is the resume's degree ("${degree}"): choose it here.`);
  }
  return ok({ text: degreeOnly(degree) });
}

/** A job is current when it ends "Present"; a school also when its end is still to come (expected graduation). */
function isCurrent(e: WorkHistoryEntry | SchoolHistoryEntry, today: Date): boolean {
  if (e.end === 'present') return true;
  if (!('school' in e) || !e.end) return false;
  const now = today.getFullYear() * 12 + today.getMonth() + 1;
  return e.end.year * 12 + (e.end.month ?? 6) > now;
}

function currentAnswer(f: HistoryField, on: boolean, ok: Ok, none: None): FieldAnswer | null {
  if (f.kind === 'checkbox') return ok({ pick: [on ? 'on' : 'off'] });
  if (!f.options?.length) return null;
  // a tick box group of one ("I currently work here")
  if (f.kind === 'multi_choice' && f.options.length === 1) return on ? ok({ pick: [f.options[0]!.k] }) : none('Not the current job: left unticked.', true);
  const k = matchOption(on ? 'Yes' : 'No', f.options);
  return k ? ok({ pick: [k] }) : null;
}

/** A year-only period and a month that must be given: when schools start / end, the start / end of a year for a job. */
function defaultMonth(slot: HistorySlot): number {
  if (slot.kind === 'education') return slot.part === 'start' ? 9 : 5;
  return slot.part === 'start' ? 1 : 12;
}

function dateAnswer(f: HistoryField, slot: HistorySlot, e: WorkHistoryEntry | SchoolHistoryEntry, parts: HistorySlot[], today: Date, ok: Ok, none: None): FieldAnswer | null {
  let p: PeriodPoint = slot.part === 'start' ? e.start : e.end;
  // the resume does not say: DeepSeek (it gets the same resume)
  if (p === null || (p === 'present' && slot.part === 'start')) return null;
  if (p === 'present') {
    // the job goes on: no end date. A "Current role" box of this entry greys out / hides the end date once ticked;
    // without one, a required end date gets this month
    const box = parts.some((x) => x.part === 'current');
    if (box || !f.required) return none(`Current ${slot.kind === 'work' ? 'job' : 'school'} (Present on the resume): no end date${box ? ', "Current role" is ticked instead' : ''}.`, true);
    p = { year: today.getFullYear(), month: today.getMonth() + 1 };
  }
  const unit = slot.unit ?? 'date';
  let month = p.month;
  if (month === null && unit !== 'year') {
    if (!f.required) return none(`The resume gives only the year (${p.year}): the month is left empty.`, true);
    month = defaultMonth(slot);
  }
  if (unit === 'year') return yearAnswer(f, p.year, ok, none);
  if (unit === 'month') return monthAnswer(f, month!, ok, none);
  return dateText(f, p.year, month!, ok, none);
}

function yearAnswer(f: HistoryField, y: number, ok: Ok, none: None): FieldAnswer {
  const t = String(y);
  if (f.options?.length) {
    const k = f.options.find((o) => normText(o.t) === t)?.k ?? f.options.find((o) => new RegExp(`\\b${t}\\b`).test(o.t))?.k;
    if (k) return ok({ pick: [k] });
    if (f.kind === 'search_choice' || f.optionsTruncated || TEXT_KINDS.has(f.kind)) return ok({ text: t });
    return none(`${t} (the resume's year) is not in this list: choose it here.`);
  }
  return ok({ text: t });
}

function monthAnswer(f: HistoryField, m: number, ok: Ok, none: None): FieldAnswer {
  if (f.options?.length) {
    const k = f.options.find((o) => monthNumber(o.t) === m)?.k;
    if (k) return ok({ pick: [k] });
    if (f.kind === 'search_choice' || f.optionsTruncated) return ok({ text: monthName(m) });
    return none(`${monthName(m)} (the resume's month) is not in this list: choose it here.`);
  }
  // a box: its number ("10", "03"; "M" boxes without the 0); a list not read yet: its name, found when it is opened
  if (TEXT_KINDS.has(f.kind)) return ok({ text: /^m$/i.test((f.hint ?? '').trim()) ? String(m) : String(m).padStart(2, '0') });
  return ok({ text: monthName(m) });
}

function dateText(f: HistoryField, y: number, m: number, ok: Ok, none: None): FieldAnswer {
  if (f.options?.length) {
    const k = f.options.find((o) => monthNumber(o.t) === m && new RegExp(`\\b${y}\\b`).test(o.t))?.k;
    return k ? ok({ pick: [k] }) : none(`${monthName(m)} ${y} (the resume's date) is not in this list: choose it here.`);
  }
  // the box's own format ("MM/YYYY", "MM/DD/YYYY": the 1st of the month); a date box / Workday's MM / YYYY boxes read "10/2023"
  const fmt = dateFormatOf(f.hint, f.label);
  return ok({ text: fmt ? formatDate({ y, m, d: 1 }, fmt) : `${String(m).padStart(2, '0')}/${y}` });
}
