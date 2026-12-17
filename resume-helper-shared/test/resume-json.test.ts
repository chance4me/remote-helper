import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkFacts,
  cleanResume,
  cleanRich,
  extractResumeJson,
  findObjects,
  overrideContact,
  richToRuns,
  richToSafeHtml,
  samePeriod,
  validateResume
} from '../src';

const sampleText = readFileSync(new URL('./fixtures/sample-resume.json', import.meta.url), 'utf8');
const sample = JSON.parse(sampleText);

describe('resume schema (T1-11, T1-12)', () => {
  it('accepts the sample resume', () => {
    const r = validateResume(sample);
    expect(r.ok).toBe(true);
  });

  it('rejects a missing contact / experience and names the field', () => {
    const bad = structuredClone(sample);
    delete bad.resume.contact;
    bad.resume.experience = 'x';
    const r = validateResume(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems.join('\n')).toContain('resume.contact');
      expect(r.problems.join('\n')).toContain('resume.experience');
    }
  });

  it('turns skill arrays into text and numbers into strings', () => {
    const s = structuredClone(sample);
    s.resume.skills.Tools = ['A', 'B'];
    s.resume.education[0].period = 2013;
    const r = validateResume(s);
    expect(r.ok && r.data.resume.skills.Tools).toBe('A, B');
    expect(r.ok && r.data.resume.education[0]!.period).toBe('2013');
  });
});

describe('cleaning (T1-13 .. T1-15)', () => {
  it('fixes quotes, dashes and spaces', () => {
    expect(cleanRich('“Hi”  it’s  Jun 2023 – Aug 2026 — ok')).toBe('"Hi" it\'s Jun 2023 - Aug 2026 - ok');
  });

  it('keeps only <strong>', () => {
    expect(cleanRich('<strong>A</strong> <em>B</em> <script>alert(1)</script><img src=x onerror=alert(1)>C <b>D</b>')).toBe(
      '<strong>A</strong> B C <strong>D</strong>'
    );
    expect(cleanRich('cut costs &lt;5% &amp; more')).toBe('cut costs <5% & more');
  });

  it('drops empty bullets and empty skill groups', () => {
    const s = structuredClone(sample);
    s.resume.experience[0].bullets.push('   ', '<strong> </strong>');
    s.resume.skills.Empty = '  ';
    const v = validateResume(s);
    if (!v.ok) throw new Error('invalid');
    const c = cleanResume(v.data);
    expect(c.resume.experience[0]!.bullets).toHaveLength(2);
    expect(c.resume.skills.Empty).toBeUndefined();
    expect(c.resume.experience[0]!.period).toBe('Jun 2023 - Aug 2026');
  });

  it('safe HTML and DOCX runs', () => {
    expect(richToSafeHtml('a < b <strong>x</strong> "q"')).toBe('a &lt; b <strong>x</strong> &quot;q&quot;');
    expect(richToRuns('a <strong>b</strong> c')).toEqual([
      { text: 'a ', bold: false },
      { text: 'b', bold: true },
      { text: ' c', bold: false }
    ]);
  });
});

describe('contact override (T10-10)', () => {
  it('profile values win, empty profile values keep the JSON', () => {
    const v = validateResume(sample);
    if (!v.ok) throw new Error('invalid');
    const out = overrideContact(v.data, { name: 'Real Name', phone: '+1 555 999', email: '', location: null });
    expect(out.resume.contact.name).toBe('Real Name');
    expect(out.resume.contact.phone).toBe('+1 555 999');
    expect(out.resume.contact.email).toBe('jane.example@example.com');
  });
});

describe('fact check (T1-16 .. T1-18)', () => {
  const v = validateResume(sample);
  if (!v.ok) throw new Error('invalid');
  const data = cleanResume(v.data);
  const bank = [
    { company: 'Northwind Analytics LLC', title: 'Senior Program Analyst', period: 'June 2023 - August 2026' },
    { company: 'CONTOSO RESEARCH', title: 'Program Analyst', period: '12/2020 - 05/2023' }
  ];

  it('skips when the profile has no experience', () => {
    expect(checkFacts(data, [])).toEqual([]);
    expect(checkFacts(data, undefined)).toEqual([]);
  });

  it('treats company suffixes, case and month formats as equal', () => {
    expect(checkFacts(data, bank)).toEqual([]);
    expect(samePeriod('Jun 2023 - Present', 'June 2023 to present')).toBe(true);
    expect(samePeriod('2009 - 2013', '2009-2013')).toBe(true);
  });

  it('lists each difference', () => {
    const changed = structuredClone(data);
    changed.resume.experience[0]!.company = 'Invented Corp';
    changed.resume.experience[1]!.period = 'Dec 2019 - May 2023';
    const problems = checkFacts(changed, bank);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('Invented Corp');
    expect(problems[1]).toContain('Period');
  });
});

describe('extractResumeJson (T10-01 .. T10-06)', () => {
  const json = JSON.stringify(sample, null, 2);

  it('reads a fenced block', () => {
    const r = extractResumeJson('```json\n' + json + '\n```');
    expect(r.ok).toBe(true);
  });

  it('ignores text before and after', () => {
    const r = extractResumeJson(`Here is your resume {not json}.\n${json}\nGood luck! {"x": 1}`);
    expect(r.ok && (r.json.resume as { contact: { name: string } }).contact.name).toBe('Jane Example');
  });

  it('takes the last valid resume when there are two', () => {
    const example = JSON.stringify({ resume: { contact: { name: 'EXAMPLE' }, experience: [] } });
    const r = extractResumeJson(`Example:\n${example}\nReal:\n${json}`);
    expect(r.ok && (r.json.resume as { contact: { name: string } }).contact.name).toBe('Jane Example');
  });

  it('repairs trailing commas, missing commas and curly quotes', () => {
    const broken = json.replace('"degree"', '\n"degree"').replace(/("period": "2009 – 2013"),/, '$1').replace(/\]\n\s*\}\n\}$/, '],\n}\n}');
    const r = extractResumeJson(broken);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.repaired).toBe(true);
    const curly = '{“resume”: {“contact”: {“name”: “A”}, “experience”: []}}';
    expect(extractResumeJson(curly).ok).toBe(true);
  });

  it('reports a cut-off answer as JSON_TRUNCATED', () => {
    const r = extractResumeJson(json.slice(0, json.length - 200));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('JSON_TRUNCATED');
  });

  it('reports no JSON as JSON_NOT_FOUND', () => {
    const r = extractResumeJson('Sorry, I cannot do that.');
    expect(!r.ok && r.code).toBe('JSON_NOT_FOUND');
    const r2 = extractResumeJson('{"a": 1}');
    expect(!r2.ok && r2.code).toBe('JSON_NOT_FOUND');
  });

  it('prefers code blocks given by the runner', () => {
    const r = extractResumeJson('no json here', [json]);
    expect(r.ok).toBe(true);
  });

  it('accepts a bare resume body without the "resume" wrapper', () => {
    const r = extractResumeJson(JSON.stringify(sample.resume));
    expect(r.ok).toBe(true);
  });

  it('findObjects ignores braces inside strings', () => {
    const objs = findObjects('x {"a": "has } brace"} y');
    expect(objs).toHaveLength(1);
    expect(objs[0]!.complete).toBe(true);
  });
});
