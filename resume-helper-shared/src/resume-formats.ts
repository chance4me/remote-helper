/**
 * Resume formats (the look of the PDF and the DOCX). The resume JSON is the same for every format; the format is
 * chosen in the extension's side panel (next to the profile) and is used wherever the PDF / DOCX is made.
 * - classic: the first format (Arial, centered headings).
 * - blue:    Montserrat headings in dark blue with a rule, Roboto body text in grey, blue bullets (from a sample PDF).
 * Add a new format here, then its template in render/ (html.ts and docx.ts pick it by id).
 */
export const RESUME_FORMATS = ['classic', 'blue'] as const;
export type ResumeFormat = (typeof RESUME_FORMATS)[number];

export const RESUME_FORMAT_LABELS: Record<ResumeFormat, string> = {
  classic: 'Classic',
  blue: 'Blue headings'
};

export const DEFAULT_RESUME_FORMAT: ResumeFormat = 'classic';

export function isResumeFormat(value: unknown): value is ResumeFormat {
  return typeof value === 'string' && (RESUME_FORMATS as readonly string[]).includes(value);
}

/** A stored / received value as a format (anything unknown: the default). */
export function toResumeFormat(value: unknown): ResumeFormat {
  return isResumeFormat(value) ? value : DEFAULT_RESUME_FORMAT;
}
