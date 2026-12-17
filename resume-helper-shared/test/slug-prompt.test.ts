import { describe, expect, it } from 'vitest';
import {
  AppError,
  dateStamp,
  findPlaceholders,
  isWindowsSafeSegment,
  joinPrompt,
  resumeFileBase,
  resumeFolder,
  slugify,
  uniqueName
} from '../src';

const job = { title: 'Program Analyst', company: 'Acme', description: 'Line 1\nLine 2', url: 'https://jobright.ai/jobs/info/abc' };

describe('slugify (T1-03, T1-04)', () => {
  it('handles symbols, accents, emoji and empty input', () => {
    expect(slugify('AT&T Inc.')).toBe('at-t-inc');
    expect(slugify('Café Ünited')).toBe('cafe-united');
    expect(slugify('🚀 Rocket')).toBe('rocket');
    expect(slugify('')).toBe('unknown');
    expect(slugify(null)).toBe('unknown');
    expect(slugify('AT&T / Mobile')).toBe('at-t-mobile');
  });

  it('limits length without a trailing dash', () => {
    const s = slugify('word '.repeat(60));
    expect(s.length).toBeLessThanOrEqual(60);
    expect(s.endsWith('-')).toBe(false);
  });
});

describe('file names (T1-05)', () => {
  it('builds Windows-safe names and folders', () => {
    expect(resumeFileBase('Jane Q. Example')).toBe('Jane_Q_Example_Resume');
    expect(resumeFileBase('José <Ñúñez>')).toBe('Jose_Nunez_Resume');
    expect(resumeFileBase('')).toBe('Resume');
    const folder = resumeFolder('jane-example', 'A<>:"/\\|?*B Corp', 'Dev/Ops: Lead?', new Date(2026, 10, 17));
    expect(folder).toBe('resumes/jane-example/a-b-corp/dev-ops-lead-2026-11-17');
    for (const seg of folder.split('/')) expect(isWindowsSafeSegment(seg)).toBe(true);
    expect(folder.length).toBeLessThan(240);
  });

  it('dateStamp uses local date', () => {
    expect(dateStamp(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });

  it('uniqueName adds -2, -3', async () => {
    const taken = new Set(['a', 'a-2']);
    expect(await uniqueName('a', async (c) => taken.has(c))).toBe('a-3');
    expect(await uniqueName('b', async (c) => taken.has(c))).toBe('b');
  });
});

describe('joinPrompt (T1-06 .. T1-10)', () => {
  it('replaces all placeholders and appends nothing', () => {
    const p = 'Title={{JOB_TITLE}} Co={{ COMPANY }} URL={{JOB_URL}}\nJD:\n{{JOB_DESCRIPTION}}';
    const out = joinPrompt(p, job);
    expect(out).toBe('Title=Program Analyst Co=Acme URL=https://jobright.ai/jobs/info/abc\nJD:\nLine 1\nLine 2');
    expect(out).not.toContain('JOB TITLE:');
  });

  it('appends the job block once when there are no placeholders', () => {
    const out = joinPrompt('My prompt', job);
    expect(out).toBe('My prompt\n\n---\nJOB TITLE: Program Analyst\nCOMPANY: Acme\nJOB DESCRIPTION:\nLine 1\nLine 2');
    expect(out.match(/JOB TITLE:/g)).toHaveLength(1);
  });

  it('only {{JOB_DESCRIPTION}}: replaced, title/company not appended', () => {
    const out = joinPrompt('Write for:\n{{JOB_DESCRIPTION}}', job);
    expect(out).toBe('Write for:\nLine 1\nLine 2');
    expect(findPlaceholders('Write for:\n{{JOB_DESCRIPTION}}')).toEqual(['JOB_DESCRIPTION']);
  });

  it('keeps job text literal ($1, placeholders inside the JD, unicode)', () => {
    const description = 'Pay $1 per {{COMPANY}} \\ back\\slash 😀 中文 "quotes"';
    const out = joinPrompt('JD: {{JOB_DESCRIPTION}} / {{COMPANY}}', { ...job, description });
    expect(out).toBe(`JD: ${description} / Acme`);
  });

  it('normalizes Windows line endings', () => {
    expect(joinPrompt('A\r\nB', { ...job, description: 'x\r\ny' })).toContain('A\nB\n\n---');
  });

  it('throws clear errors', () => {
    expect(() => joinPrompt('', job)).toThrow(AppError);
    try {
      joinPrompt('p', { ...job, title: ' ' });
    } catch (e) {
      expect((e as AppError).code).toBe('JOB_TITLE_REQUIRED');
    }
    try {
      joinPrompt('p', { ...job, description: '' });
    } catch (e) {
      expect((e as AppError).code).toBe('JOB_DESCRIPTION_REQUIRED');
    }
  });

  it('uses "Unknown company" when company is empty', () => {
    expect(joinPrompt('p', { ...job, company: '' })).toContain('COMPANY: Unknown company');
  });
});
