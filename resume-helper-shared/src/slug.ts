/** Remove accents: "Café Ünited" -> "Cafe United". */
export function stripAccents(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

/**
 * Safe lowercase slug for folder names (Windows-safe, no reserved characters).
 * "AT&T Inc." -> "at-t-inc", "" -> "unknown".
 */
export function slugify(text: unknown, maxLength = 60): string {
  const base = stripAccents(String(text ?? ''))
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = base.slice(0, maxLength).replace(/-+$/g, '');
  return cut || 'unknown';
}

/** "Jane Q. Example" -> "Jane_Q_Example_Resume". */
export function resumeFileBase(fullName: unknown): string {
  const words = stripAccents(String(fullName ?? ''))
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .map((w) => w.slice(0, 30));
  return words.length ? `${words.join('_')}_Resume` : 'Resume';
}

/** Local date as YYYY-MM-DD. */
export function dateStamp(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Storage folder for one generated resume:
 * resumes/{profile}/{company}/{title}-{date}
 */
export function resumeFolder(profileSlug: string, company: string, title: string, date: Date = new Date()): string {
  return `resumes/${slugify(profileSlug, 40)}/${slugify(company, 50)}/${slugify(title, 50)}-${dateStamp(date)}`;
}

/** Add -2, -3 ... until `isTaken` returns false. */
export async function uniqueName(base: string, isTaken: (candidate: string) => Promise<boolean>): Promise<string> {
  if (!(await isTaken(base))) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  return `${base}-${Date.now()}`;
}

const WINDOWS_FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/;

export function isWindowsSafeSegment(segment: string): boolean {
  return segment.length > 0 && !WINDOWS_FORBIDDEN.test(segment) && !/[. ]$/.test(segment);
}
