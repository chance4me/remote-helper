import { jsonrepair } from 'jsonrepair';

export type ExtractResult =
  | { ok: true; json: { resume: unknown }; repaired: boolean; candidates: number }
  | { ok: false; code: 'JSON_NOT_FOUND' | 'JSON_TRUNCATED'; candidates: number; detail: string };

interface Candidate {
  text: string;
  complete: boolean;
}

function cleanInvisible(text: string): string {
  return text.replace(/[​-‍⁠﻿]/g, '').replace(/ /g, ' ');
}

/** Find top-level {...} blocks, respecting "strings" and escapes. Unclosed block at the end = incomplete. */
export function findObjects(text: string): Candidate[] {
  const out: Candidate[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push({ text: text.slice(start, i + 1), complete: true });
        start = -1;
      }
    }
  }
  if (depth > 0 && start >= 0) out.push({ text: text.slice(start), complete: false });
  return out;
}

/** End index of the {...} that starts at `start` (string-aware), or -1 when it never closes. */
export function matchBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Every {...} block that could be JSON, starting at EVERY "{" that looks like an object start
 * ("{" + optional space + a quote, "}" or a key). This finds the JSON even when the text around it
 * has a stray "{" (e.g. "the JSON starts with {"), which makes a simple top-level scan miss it.
 * Nested blocks are returned too (a stray "{" can make a big block that is not JSON).
 */
export function findObjectsEverywhere(text: string): Array<Candidate & { start: number; end: number }> {
  const out: Array<Candidate & { start: number; end: number }> = [];
  for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) {
    const after = text.slice(i + 1, i + 40).trimStart();
    if (!/^["“”'}\w]/.test(after)) continue;
    const end = matchBrace(text, i);
    if (end < 0) {
      out.push({ text: text.slice(i), complete: false, start: i, end: text.length });
      continue;
    }
    out.push({ text: text.slice(i, end + 1), complete: true, start: i, end });
  }
  return out;
}

/** JSON.parse with the small, safe repairs only (no jsonrepair: it would turn prose into "JSON"). */
function parseStrictish(raw: string): { value: unknown; repaired: boolean } | null {
  try {
    return { value: JSON.parse(raw), repaired: false };
  } catch {
    // continue
  }
  const fixed = raw.replace(/,(\s*[}\]])/g, '$1').replace(/[“”]/g, '"');
  try {
    return { value: JSON.parse(fixed), repaired: true };
  } catch {
    return /^\{\s*"/.test(raw) ? parseWithRepair(raw) : null;
  }
}

/** Small, safe repairs first; jsonrepair as the last resort (only for complete blocks). */
function parseWithRepair(raw: string): { value: unknown; repaired: boolean } | null {
  try {
    return { value: JSON.parse(raw), repaired: false };
  } catch {
    // continue
  }
  let fixed = raw
    // missing comma between `"value"` (or } ] number true false null) and the next `"key":` on a new line
    .replace(/("|\d|true|false|null|\}|\])(\s*\n\s*)("[^"\n]{1,200}"\s*:)/g, '$1,$2$3')
    // trailing commas
    .replace(/,(\s*[}\]])/g, '$1');
  try {
    return { value: JSON.parse(fixed), repaired: true };
  } catch {
    // continue
  }
  fixed = fixed.replace(/[“”]/g, '"');
  try {
    return { value: JSON.parse(fixed), repaired: true };
  } catch {
    // continue
  }
  try {
    return { value: JSON.parse(jsonrepair(raw)), repaired: true };
  } catch {
    return null;
  }
}

/** Accept {"resume": {...}} or a bare {contact, experience, ...} object. */
function asResume(value: unknown): { resume: unknown } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (obj.resume && typeof obj.resume === 'object' && !Array.isArray(obj.resume)) return { resume: obj.resume };
  if (obj.contact && obj.experience) return { resume: obj };
  return null;
}

function pickFrom(sourceText: string, everywhere = false): { found: { json: { resume: unknown }; repaired: boolean } | null; truncated: boolean; count: number } {
  const clean = cleanInvisible(sourceText).replace(/```[a-zA-Z]*\s*\n?/g, '\n');
  const objects = everywhere ? findObjectsEverywhere(clean) : findObjects(clean);
  let found: { json: { resume: unknown }; repaired: boolean } | null = null;
  let truncated = false;
  for (const candidate of objects) {
    if (!candidate.complete) {
      if (/["“”](resume|contact|experience)["“”]\s*:/.test(candidate.text)) truncated = true;
      continue;
    }
    if (!/["“”]?(resume|contact)["“”]?\s*:/.test(candidate.text)) continue;
    const parsed = parseWithRepair(candidate.text);
    const resume = parsed && asResume(parsed.value);
    if (resume) found = { json: resume, repaired: parsed!.repaired }; // keep the LAST valid one
  }
  return { found, truncated, count: objects.length };
}

/**
 * Extract the resume JSON from a DeepSeek answer.
 * Code blocks (if given) are checked first; then the whole answer text.
 * The LAST valid resume object wins (models often show an example first).
 */
export function extractResumeJson(answerText: string, codeBlocks: string[] = []): ExtractResult {
  let total = 0;
  let truncated = false;
  for (const source of [codeBlocks.join('\n\n'), answerText]) {
    if (!source || !source.trim()) continue;
    const r = pickFrom(source);
    total += r.count;
    truncated = truncated || r.truncated;
    if (r.found) return { ok: true, json: r.found.json, repaired: r.found.repaired, candidates: total };
  }
  // Thinking text / closing sentences around the JSON with a stray "{": try every possible start.
  for (const source of [codeBlocks.join('\n\n'), answerText]) {
    if (!source || !source.trim()) continue;
    const r = pickFrom(source, true);
    if (r.found) return { ok: true, json: r.found.json, repaired: r.found.repaired, candidates: Math.max(total, r.count) };
    truncated = truncated && r.truncated;
  }
  if (truncated) {
    return { ok: false, code: 'JSON_TRUNCATED', candidates: total, detail: 'The JSON object is not closed (answer cut off).' };
  }
  return {
    ok: false,
    code: 'JSON_NOT_FOUND',
    candidates: total,
    detail: total ? `Found ${total} JSON-like block(s) but none is a resume.` : 'No JSON object in the answer.'
  };
}

/**
 * Any JSON object in a chat answer (autofill answers, cover letter…), robust to text before and after
 * and to stray braces. `prefer` picks among several objects; otherwise the LAST one wins.
 */
export function extractAnyJsonObject(text: string, prefer?: (o: Record<string, unknown>) => boolean): Record<string, unknown> | null {
  const clean = cleanInvisible(text).replace(/```[a-zA-Z]*\s*\n?/g, '\n');
  const parsed: Record<string, unknown>[] = [];
  const spans: Array<[number, number]> = [];
  for (const c of findObjectsEverywhere(clean)) {
    if (!c.complete) continue;
    if (spans.some(([a, b]) => c.start > a && c.end <= b)) continue; // inside an object we already have
    const r = parseStrictish(c.text);
    const v = r?.value;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) {
      parsed.push(v as Record<string, unknown>);
      spans.push([c.start, c.end]);
    }
  }
  if (!parsed.length) return null;
  if (prefer) {
    const hits = parsed.filter(prefer);
    if (hits.length) return hits[hits.length - 1]!;
  }
  return parsed[parsed.length - 1]!;
}
