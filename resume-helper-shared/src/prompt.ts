import { AppError } from './errors';

export interface PromptJob {
  title: string;
  company: string;
  description: string;
  url?: string;
}

export const PROMPT_PLACEHOLDERS = ['JOB_TITLE', 'COMPANY', 'JOB_DESCRIPTION', 'JOB_URL'] as const;
type Placeholder = (typeof PROMPT_PLACEHOLDERS)[number];

const PLACEHOLDER_RE = /\{\{\s*(JOB_TITLE|COMPANY|JOB_DESCRIPTION|JOB_URL)\s*\}\}/g;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Which placeholders does this prompt use? */
export function findPlaceholders(prompt: string): Placeholder[] {
  const found = new Set<Placeholder>();
  for (const m of prompt.matchAll(PLACEHOLDER_RE)) found.add(m[1] as Placeholder);
  return [...found];
}

/**
 * Join the user's prompt with the job.
 * - If the prompt contains {{JOB_TITLE}}, {{COMPANY}}, {{JOB_DESCRIPTION}} or {{JOB_URL}},
 *   each one is replaced (single pass: text inside the job is never replaced again).
 * - Otherwise a job block is appended at the end (same format as the old extension).
 */
export function joinPrompt(prompt: string, job: PromptJob): string {
  const base = normalizeNewlines(String(prompt ?? '')).trim();
  if (!base) throw new AppError('PROMPT_MISSING');
  const title = String(job.title ?? '').trim();
  const description = normalizeNewlines(String(job.description ?? '')).trim();
  if (!title) throw new AppError('JOB_TITLE_REQUIRED');
  if (!description) throw new AppError('JOB_DESCRIPTION_REQUIRED');
  const company = String(job.company ?? '').trim() || 'Unknown company';
  const values: Record<Placeholder, string> = {
    JOB_TITLE: title,
    COMPANY: company,
    JOB_DESCRIPTION: description,
    JOB_URL: String(job.url ?? '').trim()
  };

  if (findPlaceholders(base).length > 0) {
    // Function replacer: "$1" etc. inside the job text stays literal.
    return base.replace(PLACEHOLDER_RE, (_match, key: Placeholder) => values[key]);
  }

  return `${base}\n\n---\nJOB TITLE: ${title}\nCOMPANY: ${company}\nJOB DESCRIPTION:\n${description}`;
}

/** Sent in the same chat when the answer had no usable JSON. */
export const FIX_JSON_PROMPT =
  'Your previous answer did not contain one complete, valid JSON object in the required format. ' +
  'Reply again with ONLY the complete JSON object (starting with {"resume": ...}), valid JSON, ' +
  'all keys and strings in double quotes, no comments, no text before or after it.';
