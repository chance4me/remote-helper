import { z } from 'zod';
import { stripAccents } from './slug';

// ---------------------------------------------------------------- schema

const text = z.union([z.string(), z.number()]).transform((v) => String(v));
const optText = text.optional().default('');
const textList = z.array(text);
const skillValue = z
  .union([z.string(), z.number(), z.array(text)])
  .transform((v) => (Array.isArray(v) ? v.join(', ') : String(v)));

export const contactSchema = z.object({
  name: optText,
  title: optText,
  phone: optText,
  email: optText,
  location: optText
});

export const experienceSchema = z.object({
  company: text.refine((v) => v.trim().length > 0, 'company is empty'),
  location: optText,
  remote_text: optText,
  title: text.refine((v) => v.trim().length > 0, 'title is empty'),
  period: optText,
  bullets: textList.min(1, 'needs at least 1 bullet')
});

export const educationSchema = z.object({
  institution: text.refine((v) => v.trim().length > 0, 'institution is empty'),
  period: optText,
  degree: optText
});

export const resumeSchema = z.object({
  resume: z.object({
    contact: contactSchema,
    professional_summary_bullets: textList.min(1, 'needs at least 1 summary bullet'),
    skills: z.record(z.string(), skillValue),
    experience: z.array(experienceSchema).min(1, 'needs at least 1 job'),
    education: z.array(educationSchema).optional().default([])
  })
});

export type ResumeData = z.output<typeof resumeSchema>;
export type ResumeBody = ResumeData['resume'];

/** Validate; returns readable problems like "resume.experience.0.bullets: needs at least 1 bullet". */
export function validateResume(input: unknown):
  | { ok: true; data: ResumeData }
  | { ok: false; problems: string[] } {
  const result = resumeSchema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  const problems = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  return { ok: false, problems };
}

// ---------------------------------------------------------------- cleaning

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  hellip: '...'
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1]?.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
    }
    const mapped = ENTITY_MAP[body.toLowerCase()];
    return mapped ?? match;
  });
}

/** Curly quotes -> straight, en/em dashes -> "-", invisible characters removed, spaces collapsed. */
export function normalizePunctuation(input: string): string {
  return input
    .replace(/[​-‍⁠﻿]/g, '')
    .replace(/[   ]/g, ' ')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Keep only <strong> (and <b> turned into <strong>); remove all other tags; scripts/styles removed fully. */
export function cleanRich(input: unknown): string {
  let t = String(input ?? '');
  t = t.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  t = t.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (tag, name: string) => {
    const lower = name.toLowerCase();
    if (lower === 'strong' || lower === 'b') return tag.startsWith('</') ? '</strong>' : '<strong>';
    return '';
  });
  t = decodeEntities(t);
  t = normalizePunctuation(t);
  t = t.replace(/<strong>\s*<\/strong>/g, '');
  return t;
}

/** Plain text: no tags at all. */
export function cleanPlain(input: unknown): string {
  return cleanRich(input).replace(/<\/?strong>/g, '');
}

export function stripTags(input: string): string {
  return input.replace(/<\/?strong>/g, '');
}

export function cleanResume(data: ResumeData): ResumeData {
  const r = data.resume;
  const nonEmpty = (s: string) => stripTags(s).trim().length > 0;
  const skills: Record<string, string> = {};
  for (const [group, value] of Object.entries(r.skills)) {
    const g = cleanPlain(group);
    const v = cleanRich(value);
    if (g && nonEmpty(v)) skills[g] = v;
  }
  return {
    resume: {
      contact: {
        name: cleanPlain(r.contact.name),
        title: cleanPlain(r.contact.title),
        phone: cleanPlain(r.contact.phone),
        email: cleanPlain(r.contact.email),
        location: cleanPlain(r.contact.location)
      },
      professional_summary_bullets: r.professional_summary_bullets.map(cleanRich).filter(nonEmpty),
      skills,
      experience: r.experience.map((e) => ({
        company: cleanPlain(e.company),
        location: cleanPlain(e.location),
        remote_text: cleanPlain(e.remote_text),
        title: cleanPlain(e.title),
        period: cleanPlain(e.period),
        bullets: e.bullets.map(cleanRich).filter(nonEmpty)
      })),
      education: r.education.map((e) => ({
        institution: cleanPlain(e.institution),
        period: cleanPlain(e.period),
        degree: cleanPlain(e.degree)
      }))
    }
  };
}

// ---------------------------------------------------------------- HTML helpers

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escape everything, then allow back only <strong> and </strong>. */
export function richToSafeHtml(input: string): string {
  return escapeHtml(input).replace(/&lt;strong&gt;/g, '<strong>').replace(/&lt;\/strong&gt;/g, '</strong>');
}

/** Split "a <strong>b</strong> c" into runs for DOCX. */
export function richToRuns(input: string): Array<{ text: string; bold: boolean }> {
  const runs: Array<{ text: string; bold: boolean }> = [];
  let bold = false;
  for (const part of input.split(/(<\/?strong>)/)) {
    if (part === '<strong>') bold = true;
    else if (part === '</strong>') bold = false;
    else if (part) runs.push({ text: part, bold });
  }
  return runs;
}

// ---------------------------------------------------------------- contact override

export interface ProfileContact {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  location?: string | null;
}

/** Contact details always come from the profile (non-empty values win). */
export function overrideContact(data: ResumeData, profile: ProfileContact): ResumeData {
  const c = { ...data.resume.contact };
  for (const key of ['name', 'phone', 'email', 'location'] as const) {
    const value = String(profile[key] ?? '').trim();
    if (value) c[key] = value;
  }
  return { resume: { ...data.resume, contact: c } };
}

// ---------------------------------------------------------------- fact check

export interface ExperienceFact {
  company: string;
  title: string;
  period: string;
}

const COMPANY_SUFFIXES = new Set([
  'inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'plc', 'gmbh', 'ag', 'sa', 'pvt', 'llp', 'lp'
]);

export function normalizeCompany(name: string): string {
  const words = stripAccents(name)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 1 && COMPANY_SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

/**
 * Names a posting uses when it hides its company ("Unknown company" is saved when a board gave none, "Confidential",
 * "Stealth Startup"...): two such jobs are not the same company. Checked on the normalized name.
 */
const NO_COMPANY_RE =
  /^(unknown|confidential|undisclosed|anonymous|private|hidden|stealth|stealth mode|stealth startup|stealth mode startup|n a|na|none|not specified|not disclosed|our client|a client|client)( company| employer| startup| client)?$/;

/**
 * One application per company: the key two jobs of the same company share (case, accents, punctuation, "&" / "and"
 * and endings like Inc, LLC, Ltd, Corp do not count: "ACME Research, Inc." = "Acme Research"). Null = the job has no
 * real company name (empty, "Unknown company", "Confidential"...): it is never "the same company" as another job.
 */
export function companyKey(name: string | null | undefined): string | null {
  const key = normalizeCompany(name ?? '');
  return key && !NO_COMPANY_RE.test(key) ? key : null;
}

export function normalizeTitle(title: string): string {
  return stripAccents(title)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12
};

/** One end of a period: "Oct 2023" → { year: 2023, month: 10 }; "2015" → month null; "Present"; null = not given. */
export type PeriodPoint = { year: number; month: number | null } | 'present' | null;

function parsePoint(raw: string): PeriodPoint {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^(present|current|now|today|ongoing)$/.test(s)) return 'present';
  const year = s.match(/(19|20)\d{2}/);
  if (!year) return null;
  const monthWord = s.match(/[a-z]+/);
  let month: number | null = null;
  if (monthWord) month = MONTHS[monthWord[0].slice(0, 4)] ?? MONTHS[monthWord[0].slice(0, 3)] ?? null;
  const numeric = s.match(/^(\d{1,2})[/.-]((?:19|20)\d{2})$/);
  if (numeric) month = Number(numeric[1]);
  return { year: Number(year[0]), month };
}

export function parsePeriod(period: string): { start: PeriodPoint; end: PeriodPoint } {
  const p = normalizePunctuation(String(period ?? ''));
  const parts = p.split(/\s+(?:-|to|until)\s+|\s*-\s*(?=[A-Za-z]|(?:19|20)\d{2}\b)/i);
  return { start: parsePoint(parts[0] ?? ''), end: parsePoint(parts[1] ?? '') };
}

function samePoint(a: PeriodPoint, b: PeriodPoint): boolean {
  if (a === null || b === null) return a === b;
  if (a === 'present' || b === 'present') return a === b;
  if (a.year !== b.year) return false;
  if (a.month === null || b.month === null) return true;
  return a.month === b.month;
}

export function samePeriod(a: string, b: string): boolean {
  const pa = parsePeriod(a);
  const pb = parsePeriod(b);
  return samePoint(pa.start, pb.start) && samePoint(pa.end, pb.end);
}

/**
 * Every job in the resume must be one of the profile's real jobs, with the same title and period.
 * Returns a list of differences (empty = OK). Skipped when the profile has no experience saved.
 */
export function checkFacts(data: ResumeData, bank: ExperienceFact[] | null | undefined): string[] {
  const facts = (bank ?? []).filter((f) => f && String(f.company ?? '').trim());
  if (facts.length === 0) return [];
  const problems: string[] = [];
  for (const job of data.resume.experience) {
    const company = normalizeCompany(job.company);
    const matches = facts.filter((f) => normalizeCompany(f.company) === company);
    if (matches.length === 0) {
      problems.push(`Unknown employer "${job.company}" (not in the profile's experience).`);
      continue;
    }
    const exact = matches.find((f) => normalizeTitle(f.title) === normalizeTitle(job.title) && samePeriod(f.period, job.period));
    if (exact) continue;
    const byTitle = matches.find((f) => normalizeTitle(f.title) === normalizeTitle(job.title));
    if (!byTitle) {
      problems.push(`Title "${job.title}" at "${job.company}" differs from the profile ("${matches.map((m) => m.title).join('" / "')}").`);
    } else {
      problems.push(`Period "${job.period}" at "${job.company}" differs from the profile ("${byTitle.period}").`);
    }
  }
  return problems;
}
