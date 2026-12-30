/**
 * Work history and education entries in application forms: Greenhouse's "Employment" (Company name, Title, Start date
 * month / year, End date month / year, Current role) and "Education" (School, Degree, Discipline, dates), Workday's
 * "Work Experience 1" (Job Title, Company, From, To, I currently work here), and the like.
 *
 * They are answered from the resume made for THIS job, entry by entry (the form's first entry = the resume's first,
 * newest job), never from the answer memory or a guess. The resume is written for each job: its employers, titles
 * and dates differ from one job to the next. So an answer saved on another application is wrong here ("Company name"
 * came from an older resume, "Start Date" = 07/2015 was used 4 times), and DeepSeek mixed the two dates of "Oct 2023 -
 * Sep 2026" (Greenhouse, Dropbox 2026-12-20: Start date month October, Start date year 2026).
 *
 * Here: which entry and which part a question is (from its label, its section heading and the questions around it),
 * the resume's entries with their dates, and the lines the apply chat gets. The answers themselves (the options to
 * pick) are made by the extension (src/autofill/history.ts).
 */
import type { FieldKind, FieldOption } from './autofill';
import { cleanPlain, parsePeriod, type PeriodPoint } from './resume';

export type HistoryKind = 'work' | 'education';
export type HistoryPart = 'company' | 'title' | 'location' | 'city' | 'state' | 'country' | 'description' | 'current' | 'school' | 'degree' | 'discipline' | 'gpa' | 'start' | 'end';
/** What a date question asks for: the month, the year, or a whole date ("10/2023", Workday's MM / YYYY boxes). */
export type DateUnit = 'month' | 'year' | 'date';

export interface HistoryLabel {
  part: HistoryPart;
  /** Set when the words themselves say it ("School", "Company name", "Graduation year"). */
  kind?: HistoryKind;
  unit?: DateUnit;
  /** Clear on its own ("Company name", "School"); false = only inside a work / education entry ("Title", "Start date"). */
  strong: boolean;
}

/** A question's place in the form's work history / education. */
export interface HistorySlot {
  kind: HistoryKind;
  /** The form's entry: 0 = the first one, which is the resume's first (newest) job or school. */
  index: number;
  part: HistoryPart;
  unit?: DateUnit;
}

/** What is needed of a form question. */
export interface HistoryQuestion {
  id: string;
  label: string;
  kind: FieldKind;
  section?: string;
  hint?: string;
  options?: FieldOption[];
}

/** Same as normText (autofill.ts): lower case, no accents, words of letters and digits. */
function norm(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "What is your highest level of education?" → "highest level of education"; "Please select your degree" → "degree". */
function bare(label: string): string {
  return norm(label)
    .replace(/^(?:(?:what|which) (?:is|was|are|were) (?:your |the )?|what s (?:your |the )?|please (?:select|enter|provide|indicate|list|choose|state|add) (?:your |the )?|(?:select|enter|provide|indicate|list|choose|state|add) (?:your |the )?|your )/, '')
    .replace(/ (?:required|optional)$/, '')
    .trim();
}

// ---------------------------------------------------------------- months

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_WORDS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};

/** "October" for 10. */
export function monthName(m: number): string {
  return MONTH_NAMES[m - 1] ?? '';
}

/** The month a text names: "October", "Oct", "10", "10 - October" → 10; null when none. */
export function monthNumber(text: string): number | null {
  const ws = norm(text).split(' ').filter(Boolean);
  for (const w of ws) if (MONTH_WORDS[w]) return MONTH_WORDS[w]!;
  if (ws.length === 1 && /^\d{1,2}$/.test(ws[0]!)) {
    const n = Number(ws[0]);
    return n >= 1 && n <= 12 ? n : null;
  }
  return null;
}

// ---------------------------------------------------------------- what a question asks

const COMPANY_RE =
  /^(?:(?:current|most recent|recent|previous|present|last|latest|prior|former) )?(?:company|employer|organization|organisation)(?: name)?$|^name of (?:the |your )?(?:company|employer|organization|organisation)$|^(?:employer|company) (?:or |and )?(?:organization|organisation|company|employer)(?: name)?$/;
const JOB_TITLE_RE =
  /^(?:(?:current|most recent|recent|previous|present|last|latest|prior|former) )?(?:job|position|role) title$|^(?:current|most recent|recent|latest|present|last) (?:job |position )?title$|^(?:current|most recent|latest|present) (?:position|role|job)$|^title of (?:your )?(?:position|role|job)$|^(?:position|job) held$/;
/** Only inside an entry: "Title" alone may be Mr / Ms, "Position" the job applied for. */
const TITLE_RE = /^(?:title|position|role|job|designation|occupation|job role|job function|title position|title role)$/;
const LOCATION_RE = /^(?:(?:job|work|company|office|employer|workplace|employment|position|school|college|university) )?location$/;
/** Inside an entry only: the employer's / the school's own place, never the applicant's address. */
const ENTRY_CITY_RE = /^(?:(?:employer|company|office|work|job|school|college|university|institution) )?(?:city|town|city town|town city)$/;
const ENTRY_STATE_RE = /^(?:(?:employer|company|office|work|job|school|college|university|institution) )?(?:state|province|state province|province state|state or province|county state)$/;
const ENTRY_COUNTRY_RE = /^(?:(?:employer|company|office|work|job|school|college|university|institution) )?(?:country|country region|country of (?:employment|study|school))$/;
const DESCRIPTION_RE =
  /^(?:(?:role|job|position|work) )?(?:description|responsibilities|duties|summary|achievements|accomplishments)$|^(?:description|summary) of (?:your )?(?:duties|responsibilities|role|work|position|job)$|^(?:responsibilities|duties) and (?:achievements|accomplishments|responsibilities|duties)$/;
const SCHOOL_RE =
  /^(?:school|college|university|institution|institute)(?: name)?$|^(?:school|college|university) (?:or |and )?(?:university|college|school)(?: name)?$|^school college (?:or )?university$|^name of (?:the )?(?:school|college|university|institution)$|^(?:educational|academic|education) (?:institution|institute)(?: name)?$|^(?:institution|school|college|university) attended$|^institution name$/;
const DEGREE_LABELS = new Set([
  'degree', 'degree type', 'type of degree', 'degree obtained', 'degree earned', 'degree received', 'degree level', 'level of degree',
  'degree name', 'degree title', 'degree program', 'degree achieved', 'degree attained', 'degree completed', 'highest degree',
  'highest degree obtained', 'highest degree earned', 'highest degree attained', 'highest degree completed', 'highest degree received',
  'highest level of education', 'highest level of education completed', 'highest level of education attained', 'highest education',
  'highest education level', 'highest educational level', 'highest education attained', 'education level', 'level of education',
  'educational level', 'highest qualification', 'qualification', 'qualification type', 'degree diploma', 'diploma degree',
  'degree or diploma', 'diploma or degree', 'degree certificate', 'degree certification'
]);
const DISCIPLINE_LABELS = new Set([
  'discipline', 'field of study', 'fields of study', 'major', 'majors', 'area of study', 'areas of study', 'concentration',
  'area of concentration', 'course of study', 'specialization', 'specialisation', 'program of study', 'programme of study',
  'major field of study', 'major field', 'study area', 'subject area', 'major subject', 'major area of study', 'degree major',
  'major minor', 'major or field of study', 'field of study major', 'academic major', 'study field', 'field of specialization',
  'degree field', 'field of degree', 'subject of study', 'major concentration', 'major discipline', 'academic discipline'
]);
const DISCIPLINE_WEAK = new Set(['field', 'subject', 'program', 'programme', 'course', 'study']);
const GPA_RE = /\bc?gpa\b|\bg p a\b|\bc g p a\b|\bgrade point average\b|^(?:overall |cumulative |final )?(?:grades?|result|overall result)$/;

const START_W = new Set(['start', 'started', 'starting', 'from', 'begin', 'began', 'beginning', 'commenced', 'commencement', 'joined', 'joining', 'since', 'hired', 'hire']);
const END_W = new Set(['end', 'ended', 'ending', 'to', 'until', 'till', 'through', 'thru', 'finish', 'finished', 'left', 'leaving', 'completion', 'completed', 'graduation', 'graduated', 'grad', 'termination', 'terminated']);
const GRAD_W = new Set(['graduation', 'graduated', 'grad']);
/** The other words a date question of an entry may have ("Start date month", "To (Actual or Expected)", "Year of graduation"). */
const DATE_FILLER = new Set([
  'date', 'dates', 'of', 'the', 'a', 'month', 'year', 'mm', 'yyyy', 'yy', 'yr', 'mo', 'dd', 'day', 'employment', 'employed', 'job',
  'work', 'role', 'position', 'education', 'school', 'study', 'studies', 'attendance', 'attended', 'program', 'degree', 'actual', 'or',
  'expected', 'anticipated', 'estimated', 'projected', 'and', 'in', 'on', 'at', 'when', 'did', 'you', 'your', 'was', 'were', 'this'
]);

function dateLabel(l: string): { part: 'start' | 'end'; unit: DateUnit; grad: boolean } | null {
  const ws = l.split(' ');
  if (ws.length > 8) return null;
  let start = false;
  let end = false;
  let grad = false;
  for (const w of ws) {
    if (START_W.has(w)) start = true;
    else if (END_W.has(w)) {
      end = true;
      if (GRAD_W.has(w)) grad = true;
    } else if (!DATE_FILLER.has(w)) return null;
  }
  if (start === end) return null;
  const m = ws.some((w) => w === 'month' || w === 'mo' || w === 'mm');
  const y = ws.some((w) => w === 'year' || w === 'yyyy' || w === 'yy' || w === 'yr');
  const d = ws.some((w) => w === 'day' || w === 'dd');
  const unit: DateUnit = d || (m && y) ? 'date' : m ? 'month' : y ? 'year' : 'date';
  return { part: start ? 'start' : 'end', unit, grad };
}

/** "Current role", "I currently work here", "Currently attending": a tick box of an entry (which kind it names). */
function currentKind(l: string): HistoryKind | 'any' | null {
  if (l.split(' ').length > 8) return null;
  if (/^(?:current|present|currently|still|ongoing|to present|till date|to date|present job|current job)$/.test(l)) return /job/.test(l) ? 'work' : 'any';
  if (!/\b(?:current|currently|present|presently|still|ongoing)\b/.test(l)) return null;
  if (/\b(?:attend|attending|enrolled|enrol|studying|student|pursuing|school|college|university|degree|study)\b/.test(l)) return 'education';
  if (/\b(?:role|job|position|employer|company|work|working|employed|employment|here|organization|organisation|title)\b/.test(l)) return 'work';
  return null;
}

const isYesNo = (options?: FieldOption[]) => {
  const ts = (options ?? []).map((o) => norm(o.t)).filter(Boolean);
  return ts.length >= 2 && ts.length <= 3 && ts.some((t) => /^yes\b/.test(t)) && ts.some((t) => /^no\b/.test(t));
};
const isSalutationList = (options?: FieldOption[]) => (options ?? []).some((o) => /^(?:mr|mrs|ms|miss|mx|dr)$/.test(norm(o.t)));

/** "MM" → month, "YYYY" → year, "MM/YYYY" → a date (the box's placeholder). */
function unitFromHint(hint?: string): DateUnit | null {
  const h = (hint ?? '').trim().toLowerCase();
  if (/^(?:m{1,2}|month)$/.test(h)) return 'month';
  if (/^(?:y{2,4}|year)$/.test(h)) return 'year';
  if (/\b(?:m{1,2}|d{1,2})\s*[/.\- ]\s*(?:d{1,2}\s*[/.\- ]\s*)?y{2,4}\b|\by{4}\s*[/.\- ]\s*m{2}\b/.test(h)) return 'date';
  return null;
}

/** A list of month names (or 1..12) → month; a list of years → year. */
function unitFromOptions(options?: FieldOption[]): DateUnit | null {
  const ts = (options ?? []).map((o) => o.t.trim()).filter((t) => t && !/^(?:select|choose|--|please)/i.test(t));
  if (ts.length >= 6 && ts.filter((t) => monthNumber(t) !== null).length >= ts.length * 0.8) return 'month';
  if (ts.length >= 5 && ts.filter((t) => /^(?:19|20)\d{2}$/.test(t)).length >= ts.length * 0.8) return 'year';
  return null;
}

/** What a question asks of a work history / education entry, from its own words; null = not an entry question. */
export function historyLabel(q: Pick<HistoryQuestion, 'label' | 'kind' | 'hint' | 'options'>): HistoryLabel | null {
  if (q.kind === 'file') return null;
  const l = bare(q.label);
  if (!l || l.split(' ').length > 9) return null;
  // a tick box or a Yes / No list: "Current role", "I currently work here"
  if (q.kind === 'checkbox' || isYesNo(q.options)) {
    const c = currentKind(l);
    if (c) return { part: 'current', ...(c === 'any' ? {} : { kind: c }), strong: false };
    return null;
  }
  if (COMPANY_RE.test(l)) return { part: 'company', kind: 'work', strong: true };
  if (JOB_TITLE_RE.test(l)) return { part: 'title', kind: 'work', strong: true };
  if (TITLE_RE.test(l)) return isSalutationList(q.options) ? null : { part: 'title', kind: 'work', strong: false };
  if (SCHOOL_RE.test(l)) return { part: 'school', kind: 'education', strong: true };
  if (DEGREE_LABELS.has(l)) return { part: 'degree', kind: 'education', strong: true };
  if (DISCIPLINE_LABELS.has(l)) return { part: 'discipline', kind: 'education', strong: true };
  if (DISCIPLINE_WEAK.has(l)) return { part: 'discipline', kind: 'education', strong: false };
  if (GPA_RE.test(l)) return { part: 'gpa', kind: 'education', strong: false };
  if (LOCATION_RE.test(l)) return { part: 'location', strong: false };
  // an entry's own place: filled from the resume's entry, never from the profile's home address (every job's
  // "City" got the profile's "Longwood" on Dayforce, and so did the school's, 2026-12-30)
  if (ENTRY_CITY_RE.test(l)) return { part: 'city', strong: false };
  if (ENTRY_STATE_RE.test(l)) return { part: 'state', strong: false };
  if (ENTRY_COUNTRY_RE.test(l)) return { part: 'country', strong: false };
  if (DESCRIPTION_RE.test(l)) return { part: 'description', strong: false };
  const d = dateLabel(l);
  if (!d) return null;
  let unit = d.unit;
  if (unit === 'date' && q.kind !== 'date') unit = unitFromHint(q.hint) ?? unitFromOptions(q.options) ?? 'date';
  return { part: d.part, unit, ...(d.grad ? { kind: 'education' as const } : {}), strong: d.grad };
}

/**
 * A question whose answer comes from the resume made for the job (an employer, a job title, a school, a degree, a
 * field of study, a date of an entry): never saved to the answer memory, never answered from it.
 */
export function isHistoryQuestion(label: string): boolean {
  const l = bare(label);
  if (!l || l.split(' ').length > 9) return false;
  return (
    COMPANY_RE.test(l) ||
    JOB_TITLE_RE.test(l) ||
    TITLE_RE.test(l) ||
    SCHOOL_RE.test(l) ||
    DEGREE_LABELS.has(l) ||
    DISCIPLINE_LABELS.has(l) ||
    !!dateLabel(l) ||
    (!!currentKind(l) && /\b(?:role|job|position|employer|company|work|employed|employment|here|attend|attending|enrolled)\b/.test(l))
  );
}

/**
 * A question that asks for a date, a month or a year ("Start Date", "Graduation year", "What date can you start?"):
 * its answer goes stale or belongs to one entry, so it is never saved to the answer memory, never answered from it.
 */
export function isDateQuestion(label: string): boolean {
  return norm(label)
    .split(' ')
    .some((w) => w === 'date' || w === 'dates' || w === 'month' || w === 'year' || w === 'mm' || w === 'yyyy' || w === 'dd');
}

// ---------------------------------------------------------------- which entry

export interface SectionInfo {
  /** 'other': references, emergency contacts (their "Company" / "Title" are not the applicant's). */
  kind: HistoryKind | 'other' | null;
  /** The heading without its number ("work experience"). */
  key: string;
  /** "Work Experience 2" → 2. */
  number: number | null;
}

export function sectionInfo(section?: string): SectionInfo {
  const s = norm(section);
  if (!s) return { kind: null, key: '', number: null };
  const n = /(?:^| )(?:no |number )?(\d{1,2})$/.exec(s);
  const key = n ? s.slice(0, n.index).trim() : s;
  const number = n ? Number(n[1]) || null : null;
  if (/\b(?:references?|referees?|emergency|next of kin|relatives?|guarantors?)\b/.test(key)) return { kind: 'other', key, number };
  if (/\b(?:equal|opportunity|eligib\w*|authori[sz]\w*|preferences?|desired|availability|voluntary|self identification|disclosures?|eeo|sponsorship|demographic\w*)\b/.test(key)) {
    return { kind: null, key, number };
  }
  const edu = /\b(?:education\w*|academic\w*|schools?|universit\w*|colleges?|degrees?|qualifications?|studies)\b/.test(key);
  const work = /\b(?:employment|experiences?|work history|job history|career history|employers?|positions held|previous jobs?|prior jobs?)\b/.test(key);
  return { kind: edu === work ? null : edu ? 'education' : 'work', key, number };
}

/**
 * The work history / education entry and part of each question of a page (in page order). An entry starts at its
 * first question; a part asked again ("Company name" a second time) starts the next entry. A question that only
 * makes sense inside an entry ("Title", "Start date year", "Current role") counts only next to an entry's other
 * questions, or under a work / education heading that has an entry's own question ("Company name", "School"): a
 * "Start date" under "Employment information" with no employer asked may be the date one can start. A question of
 * another kind ends the entry, unless it sits under the same heading (Workable's "Industry"). Workday's numbered
 * headings ("Work Experience 2") give the entry directly.
 */
export function historySlots(fields: HistoryQuestion[]): Map<string, HistorySlot> {
  const out = new Map<string, HistorySlot>();
  const hits = fields.map((f) => historyLabel(f));
  const sections = fields.map((f) => sectionInfo(f.section));
  /** Headings ("work|employment") with an entry's own question under them. */
  const anchored = new Set<string>();
  hits.forEach((h, i) => {
    if (h?.strong && h.kind && sections[i]!.key) anchored.add(`${h.kind}|${sections[i]!.key}`);
  });
  /** Highest entry used, per kind and heading. */
  const last = new Map<string, number>();
  let run: { kind: HistoryKind; index: number; key: string; seen: Set<string> } | null = null;
  /** A "Title" just before an entry's first question (SmartRecruiters asks the title before the company). */
  let waiting: Array<{ f: HistoryQuestion; hit: HistoryLabel }> = [];
  const partKey = (h: Pick<HistoryLabel, 'part' | 'unit'>) => (h.unit ? `${h.part}:${h.unit}` : h.part);
  const set = (f: HistoryQuestion, h: HistoryLabel, kind: HistoryKind, index: number) => out.set(f.id, { kind, index, part: h.part, ...(h.unit ? { unit: h.unit } : {}) });

  fields.forEach((f, i) => {
    const sec = sections[i]!;
    if (sec.kind === 'other') {
      run = null;
      waiting = [];
      return;
    }
    // a question with no heading of its own stays with the entry around it
    const sameHeading = !!run && (!sec.key || !run.key || sec.key === run.key);
    const hit = hits[i];
    if (!hit) {
      if (run && !(sameHeading && sec.kind === run.kind)) run = null;
      waiting = [];
      return;
    }
    const kind = hit.kind ?? (run && sameHeading ? run.kind : null) ?? (sec.kind === 'work' || sec.kind === 'education' ? sec.kind : null);
    const inSection = !!kind && sec.kind === kind && anchored.has(`${kind}|${sec.key}`);
    const inRun = !!run && !!kind && run.kind === kind && sameHeading;
    if (!kind || (!hit.strong && !inSection && !inRun)) {
      if (run && !inRun) run = null;
      if (hit.part === 'title') waiting.push({ f, hit });
      else waiting = [];
      return;
    }
    const pk = partKey(hit);
    const key = sec.key || run?.key || '';
    const counter = `${kind}|${key}`;
    let index: number;
    let fresh = false;
    if (sec.number && inSection) {
      index = sec.number - 1;
      if (!run || run.kind !== kind || run.index !== index || run.key !== key) {
        run = { kind, index, key, seen: new Set() };
        fresh = true;
      }
    } else if (inRun && !run!.seen.has(pk)) {
      index = run!.index;
    } else {
      index = (last.get(counter) ?? -1) + 1;
      run = { kind, index, key, seen: new Set() };
      fresh = true;
    }
    last.set(counter, Math.max(last.get(counter) ?? -1, index));
    if (fresh) {
      for (const w of waiting) {
        const wk = partKey(w.hit);
        if ((w.hit.kind ?? kind) !== kind || wk === pk || run!.seen.has(wk)) continue;
        run!.seen.add(wk);
        set(w.f, w.hit, kind, index);
      }
    }
    waiting = [];
    run!.seen.add(pk);
    set(f, hit, kind, index);
  });
  return out;
}

// ---------------------------------------------------------------- the resume's entries

export interface WorkHistoryEntry {
  company: string;
  title: string;
  location: string;
  period: string;
  start: PeriodPoint;
  end: PeriodPoint;
}

export interface SchoolHistoryEntry {
  /** "Nanjing University" (the resume's institution without its place). */
  school: string;
  institution: string;
  degree: string;
  /** The field of study the degree names ("Computer Science" of "Bachelor of Science in Computer Science"); '' = none. */
  field: string;
  period: string;
  start: PeriodPoint;
  end: PeriodPoint;
}

/** "Nanjing University - Nanjing, Jiangsu Province, China" → "Nanjing University"; "MIT (Cambridge, MA)" → "MIT". */
export function schoolName(institution: string): string {
  return (institution.split(/\s+[-|]\s+/)[0] ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();
}

const DEGREE_ABBR = /^(?:b|m|a|ph)\.?\s?(?:s|a|sc|eng|e|tech|ba|ma|d)\.?$/i;

/** "Bachelor of Science in Computer Science" → "Computer Science"; "B.S., Mathematics" → "Mathematics"; '' = none. */
export function degreeField(degree: string): string {
  const d = degree.trim();
  let m = /\bin\s+(.+)$/i.exec(d);
  if (m) return m[1]!.replace(/\s*\([^)]*\)\s*$/, '').trim();
  m = /\(([^)]+)\)\s*$/.exec(d);
  if (m && !DEGREE_ABBR.test(m[1]!.trim())) return m[1]!.trim();
  m = /^[^,]+,\s*(.+)$/.exec(d);
  if (m) return m[1]!.trim();
  m = /^(?:b|m|a)\.?\s?(?:s|a|sc|eng|tech)\.?\s+(.+)$/i.exec(d);
  return m ? m[1]!.trim() : '';
}

/** The degree without its field of study ("Bachelor of Science in Computer Science" → "Bachelor of Science"). */
export function degreeOnly(degree: string): string {
  const f = degreeField(degree);
  if (!f) return degree.trim();
  const i = degree.lastIndexOf(f);
  return degree.slice(0, i).replace(/(?:\s+in|\s*,|\s*\()\s*$/i, '').trim() || degree.trim();
}

/** The work history and education of a resume (its JSON, `{ resume: … }` or the body itself), with their dates. */
export function resumeHistory(json: unknown): { work: WorkHistoryEntry[]; education: SchoolHistoryEntry[] } {
  const root = json && typeof json === 'object' && 'resume' in (json as object) ? (json as { resume: unknown }).resume : json;
  const body = (root && typeof root === 'object' ? root : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const text = (v: unknown) => (v === null || v === undefined ? '' : cleanPlain(v).trim());
  const work = list(body.experience)
    .map((e) => {
      const period = text(e.period);
      const p = parsePeriod(period);
      return { company: text(e.company), title: text(e.title), location: text(e.location), period, start: p.start, end: p.end };
    })
    .filter((e) => e.company || e.title);
  const education = list(body.education)
    .map((e) => {
      const period = text(e.period);
      const p = parsePeriod(period);
      // one date ("2015"): when it was finished
      const one = !p.end && p.start && p.start !== 'present';
      const institution = text(e.institution);
      const degree = text(e.degree);
      return { school: schoolName(institution), institution, degree, field: degreeField(degree), period, start: one ? null : p.start, end: one ? p.start : p.end };
    })
    .filter((e) => e.school || e.degree);
  return { work, education };
}

function pointText(p: PeriodPoint): string {
  if (p === 'present') return 'Present (my current job: no end date)';
  if (!p) return 'not given';
  return p.month ? `${monthName(p.month)} ${p.year} (month ${p.month}, year ${p.year})` : `${p.year} (year ${p.year}, month not given)`;
}

/** The lines the apply chat gets: every entry of the resume for this job with its start and end, newest first. */
export function historyForChat(json: unknown): string {
  const h = resumeHistory(json);
  if (!h.work.length && !h.education.length) return '';
  const lines = h.work.map((e, i) => `Job ${i + 1}: ${e.title} at ${e.company}${e.location ? ` (${e.location})` : ''}. Start: ${pointText(e.start)}. End: ${pointText(e.end)}.`);
  h.education.forEach((e, i) => lines.push(`School ${i + 1}: ${[e.degree, e.school].filter(Boolean).join(', ')}. Start: ${pointText(e.start)}. End: ${pointText(e.end)}.`));
  return `WORK HISTORY AND EDUCATION (my resume for this job, newest first; a form's work / education entries are exactly these)\n${lines.join('\n')}\n`;
}
