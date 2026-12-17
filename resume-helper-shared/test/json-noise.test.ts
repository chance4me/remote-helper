import { describe, expect, it } from 'vitest';
import { extractJsonObject } from '../src/autofill';
import { extractResumeJson } from '../src/json';

const RESUME = { resume: { contact: { name: 'Jane Doe' }, summary: 'S', experience: [{ company: 'Acme', title: 'Analyst' }] } };

describe('DeepSeek answer with thinking text before and closing sentences after the JSON', () => {
  it('plain: thinking / JSON / ending', () => {
    const text = `Okay, let me think about the job description. I will match the skills.\n\n${JSON.stringify(RESUME, null, 2)}\n\nThis resume highlights the most relevant experience. Good luck!`;
    const r = extractResumeJson(text);
    expect(r.ok && (r.json.resume as any).contact.name).toBe('Jane Doe');
  });

  it('a stray "{" in the thinking text (used to hide the JSON)', () => {
    const text = `First I open the object with { and then fill each section.\nHere it is:\n${JSON.stringify(RESUME)}\nI closed it with } at the end.`;
    const r = extractResumeJson(text);
    expect(r.ok).toBe(true);
    expect(r.ok && (r.json.resume as any).experience[0].company).toBe('Acme');
  });

  it('a {placeholder} example before the real JSON, and ```json fences', () => {
    const text = 'The format is {"resume": {...}} as asked.\n```json\n' + JSON.stringify(RESUME) + '\n```\nDone.';
    const r = extractResumeJson(text);
    expect(r.ok && (r.json.resume as any).contact.name).toBe('Jane Doe');
  });

  it('still reports a cut-off answer as truncated', () => {
    const text = `Thinking…\n{"resume": {"contact": {"name": "Jane"}, "experience": [{"company": "Acme"`;
    const r = extractResumeJson(text);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe('JSON_TRUNCATED');
  });

  it('autofill answers: thinking / {"q1":"o5",...} / ending, with stray braces', () => {
    const text = 'Let me map each option {key} to the profile. Gender is Man so { Male.\n{"q1":"o5","q2":["o2"],"q3":"o3","q4":"o4"}\nThese answers follow the rules.';
    expect(extractJsonObject(text)).toEqual({ q1: 'o5', q2: ['o2'], q3: 'o3', q4: 'o4' });
  });
});
