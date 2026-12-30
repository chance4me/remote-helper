// @vitest-environment happy-dom
/**
 * V8-25 … V8-28 — Dayforce's manual application form (Golden 1,
 * jobs.dayforcehcm.com/en-US/golden1/CANDIDATEPORTAL/jobs/51158/apply/manualApplication), 2026-12-30. The run
 * ended with "Done: 21 filled ✓, 0 to check, 0 need you" and then
 * "The site shows a problem on step 1: 'Preferred Contact Method' is required. | 'How did you hear about this
 *  job?' is required. | 'State/Province' is required."
 *
 * V8-25 Those three never appear in the report at all: Dayforce draws an unanswered list as a bordered box with
 *   an arrow and NOTHING in it — not even "Please select" — and a dropdown box with no text was skipped.
 * V8-26 "Preferred Contact Method" (Email / Mobile Phone / Home Phone) is answered by rule: the e-mail.
 * V8-27 "How did you hear about this job?" is answered by rule, the same way every time, and never with
 *   "Employee Referral" or a school, which would not be true.
 * V8-28 The report shows City "Longwood" — the profile's home town — filled into all four jobs AND into the
 *   school (Nanjing University), and G.P.A. "3.6" from DeepSeek although the box is optional ("G.P.A." becomes
 *   "g p a" once the dots are stripped, so the GPA rule never saw it).
 */
import { describe, expect, it } from 'vitest';
import { classifyPage, pageAct } from '../src/autofill/page-kind';
import { readFormSync } from '../src/autofill/reader';
import { isContactMethodQuestion, ruleAnswer, sourceChoice, type RuleContext } from '../src/autofill/rules';
import { historyAnswers } from '../src/autofill/history';
import { historySlots, isGpaQuestion, type FormField } from 'resume-helper-shared';

const ctx: RuleContext = {
  profile: { name: 'Brian Rogers', email: 'b@outlook.com', fields: { phone: '+1 (605) 956-3466', city: 'Longwood', state: 'FL', country: 'United States' } },
  coverLetter: null,
};
const field = (patch: Partial<FormField>): FormField => ({ id: 'f1', kind: 'single_choice', label: 'x', required: true, ...patch });
const opts = (texts: string[]) => texts.map((t, i) => ({ k: `o${i + 1}`, t }));
const pickText = (f: FormField, a: ReturnType<typeof ruleAnswer>) => (a as { pick?: string[] } | null)?.pick?.map((k) => f.options?.find((o) => o.k === k)?.t).join(', ');

describe('V8-25 an empty list box is a question too', () => {
  it('reads a bordered list box that shows nothing at all', () => {
    document.body.innerHTML = `<form>
      <div class="form-row">
        <label id="l1">Preferred Contact Method <span class="required">*</span></label>
        <div class="k-dropdownlist k-picker" aria-labelledby="l1" tabindex="0">
          <span class="k-input-inner"><span class="k-input-value-text"></span></span>
          <span class="k-icon k-i-caret-alt-down"></span>
        </div>
      </div>
    </form>`;
    const read = readFormSync(document);
    expect(read).toHaveLength(1);
    expect(read[0]!.field.label).toBe('Preferred Contact Method');
    expect(read[0]!.field.required).toBe(true);
  });

  it('leaves an empty box that is no list alone', () => {
    document.body.innerHTML = `<form>
      <label>Something</label>
      <div class="row"><span class="icon"></span></div>
      <button type="button" class="k-button"><svg></svg></button>
    </form>`;
    expect(readFormSync(document)).toHaveLength(0);
  });
});

describe('V8-26 Preferred Contact Method', () => {
  it('knows the question and answers it with the e-mail', () => {
    expect(isContactMethodQuestion('Preferred Contact Method')).toBe(true);
    expect(isContactMethodQuestion('How would you like to be contacted?')).toBe(true);
    expect(isContactMethodQuestion('Contact Name')).toBe(false);
    const f = field({ label: 'Preferred Contact Method', options: opts(['Email', 'Mobile Phone', 'Home Phone']) });
    expect(pickText(f, ruleAnswer(f, ctx))).toBe('Email');
  });
});

describe('V8-27 How did you hear about this job?', () => {
  it('takes the job board, never a referral', () => {
    const f = field({
      label: 'How did you hear about this job?',
      options: opts(['Indeed', 'Employee Referral', 'Educational Institution', 'Unemployment Office', 'Zip Recruiter', 'CareerBuilder', 'Linked In', 'Job Board']),
    });
    expect(pickText(f, ruleAnswer(f, ctx))).toBe('Job Board');
  });

  it('falls back through the named boards, the company site and "Other"', () => {
    expect(sourceChoice(opts(['Employee Referral', 'Indeed', 'Recruiter']))).toBe('o2');
    expect(sourceChoice(opts(['Employee Referral', 'LinkedIn', 'Career Fair']))).toBe('o2');
    expect(sourceChoice(opts(['Employee Referral', 'Company Website', 'Career Fair']))).toBe('o2');
    expect(sourceChoice(opts(['Employee Referral', 'Career Fair', 'Other']))).toBe('o3');
    expect(sourceChoice(opts(['Select one', 'Career Fair', 'Walk-in']))).toBe('o2');
    expect(sourceChoice([])).toBeNull();
  });
});

describe('V8-28 an entry\u2019s own place and an optional G.P.A.', () => {
  const page = [
    { id: 'a', label: 'Employer Name', kind: 'text', required: true, section: 'Work Experience' },
    { id: 'b', label: 'Position Title', kind: 'text', required: true, section: 'Work Experience' },
    { id: 'c', label: 'City', kind: 'text', required: true, section: 'Work Experience' },
    { id: 'd', label: 'School', kind: 'text', required: true, section: 'Education' },
    { id: 'e', label: 'State/Province', kind: 'single_choice', required: true, section: 'Education' },
    { id: 'f', label: 'City', kind: 'text', required: true, section: 'Education' },
    { id: 'g', label: 'G.P.A.', kind: 'text', required: false, section: 'Education' },
  ] as unknown as FormField[];

  it('reads City / State inside an entry as part of that job or school', () => {
    const slots = historySlots(page as never);
    expect(slots.get('c')).toMatchObject({ kind: 'work', index: 0, part: 'city' });
    expect(slots.get('e')).toMatchObject({ kind: 'education', index: 0, part: 'state' });
    expect(slots.get('f')).toMatchObject({ kind: 'education', index: 0, part: 'city' });
  });

  it('takes the job\u2019s own city from the resume, and leaves the school\u2019s to DeepSeek', () => {
    const resume = {
      experience: [{ company: 'Pinnacle Logic LLC', title: 'Senior Web Applications Engineer', location: 'Austin, Texas, United States', period: '2011 - 2015' }],
      education: [{ institution: 'Nanjing University', degree: 'Bachelor of Science in Computer Science', period: '2007 - 2011' }],
    };
    const { answers } = historyAnswers(page, page, resume);
    expect(answers.get('c')).toMatchObject({ status: 'ok', text: 'Austin', source: 'resume' });
    // the resume says nothing about where the school is: left for DeepSeek, never the profile's home town
    expect(answers.get('e')).toBeUndefined();
    expect(answers.get('f')).toBeUndefined();
  });

  it('leaves an optional "G.P.A." empty, dots and all', () => {
    expect(isGpaQuestion('G.P.A.')).toBe(true);
    expect(isGpaQuestion('GPA')).toBe(true);
    expect(isGpaQuestion('Graduation Date')).toBe(false);
    const f = field({ label: 'G.P.A.', kind: 'text', required: false, options: undefined });
    expect(ruleAnswer(f, ctx)).toMatchObject({ status: 'none', optional: true });
  });
});

describe('V8-29 the flow page with one button', () => {
  it('reads "Use my profile" as the way on, and clicks it', async () => {
    (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(
      'https://jobs.dayforcehcm.com/en-US/golden1/CANDIDATEPORTAL/jobs/51158/apply?flowSelection=true',
    );
    document.title = 'Apply | Dayforce Jobs';
    document.body.innerHTML = `<div class="flow"><aside class="side"></aside>
      <main><button type="button" class="k-button">Use my profile</button></main></div>`;
    const info = classifyPage(document, { title: 'Senior Software Engineer' });
    expect(info.kind).toBe('choose_method');
    expect(info.label).toBe('Use my profile');
    let clicked = '';
    document.querySelector('button')!.addEventListener('click', () => (clicked = 'Use my profile'));
    const r = await pageAct(document, { act: 'manual' });
    expect(r.done).toBe(true);
    expect(clicked).toBe('Use my profile');
  });
});

describe('V8-25 (more) list boxes that carry no text, no role and no <select>', () => {
  const read = () => readFormSync(document).map((r) => r.field.label);

  it('a design system list tag (<kendo-dropdownlist>)', () => {
    document.body.innerHTML = `<form><div class="row">
      <label id="lb">Preferred Contact Method *</label>
      <kendo-dropdownlist class="k-picker" aria-labelledby="lb" tabindex="0"><span class="k-input-inner"></span><span class="k-icon k-i-caret-alt-down"></span></kendo-dropdownlist>
    </div></form>`;
    expect(read()).toEqual(['Preferred Contact Method']);
  });

  it('a plain box with its own label and an arrow', () => {
    document.body.innerHTML = `<form><div class="row">
      <label for="hdyh">How did you hear about this job? *</label>
      <div id="hdyh" class="form-control" tabindex="0"><span class="value"></span><svg class="chevron"></svg></div>
    </div></form>`;
    expect(read()).toEqual(['How did you hear about this job?']);
  });

  it('an icon button with no label of its own is still no question', () => {
    document.body.innerHTML = `<form><div class="row">
      <button type="button" class="icon-button" aria-label="Close"><svg></svg></button>
      <a href="/help" class="help" aria-label="Help"><svg></svg></a>
    </div></form>`;
    expect(read()).toEqual([]);
  });
});
