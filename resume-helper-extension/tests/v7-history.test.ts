// @vitest-environment happy-dom
/**
 * V7-H5 … V7-H9: work history and education questions answered from the resume made for the job
 * (src/autofill/history.ts). The real case: Greenhouse "Employment" for Dropbox (2026-12-20). The resume says
 * "Keystone Endpoint Systems, Oct 2023 - Sep 2026"; the form got Company name "Captivation Software, LLC" (an old
 * saved answer), Start date year 2026 (DeepSeek mixed the two years) and "Current role" ticked.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { FieldAnswer, FieldKind, FieldOption, FormField } from 'resume-helper-shared';
import { fillField } from '../src/autofill/filler';
import { finalCount } from '../src/autofill/final-check';
import { degreeOption, historyAnswers, showsAnswer, type HistoryField } from '../src/autofill/history';
import type { PanelField } from '../src/autofill/protocol';
import { readForm } from '../src/autofill/reader';
import { fillAnswer } from '../src/autofill/service';

const MONTHS: FieldOption[] = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((t, i) => ({ k: `m${i + 1}`, t }));
const DEGREES: FieldOption[] = ["Associate's Degree", "Bachelor's Degree", "Master's Degree", 'Master of Business Administration (M.B.A.)', 'Doctor of Philosophy (Ph.D.)', 'High School', 'Other'].map((t, i) => ({
  k: `d${i + 1}`,
  t
}));
let n = 0;
const q = (label: string, kind: FieldKind = 'text', more: Partial<HistoryField> = {}): HistoryField => ({ id: `f${++n}`, label, kind, required: true, ...more });
const TODAY = new Date(2026, 11, 20);

const job = (title: string, company: string, period: string, location = 'Tampa, FL') => ({ title, company, period, location, remote_text: '(remote)', bullets: ['x'] });
const RESUME = {
  resume: {
    contact: { name: 'Brian Carl Rogers' },
    experience: [
      job('Senior Corporate Enterprise Platform Engineer, Windows', 'Keystone Endpoint Systems', 'Oct 2023 - Sep 2026'),
      job('Endpoint Automation Engineer', 'Ridgeline IT Solutions', 'Jan 2021 - Sep 2023', 'Orlando, FL')
    ],
    education: [{ degree: 'Bachelor of Science in Computer Science', period: '2011 - 2015', institution: 'Nanjing University - Nanjing, Jiangsu Province, China' }]
  }
};
const CURRENT = { resume: { ...RESUME.resume, experience: [job('Staff Engineer', 'Acme', 'Mar 2022 - Present'), ...RESUME.resume.experience] } };

/** "label: answer" of each question (picks as their option texts). */
function shown(page: HistoryField[], resume: unknown = RESUME, ask = page) {
  const { answers } = historyAnswers(page, ask, resume, TODAY);
  return ask.map((f) => {
    const a = answers.get(f.id);
    if (!a) return `${f.label}: -`;
    if (a.status !== 'ok') return `${f.label}: (empty${a.optional ? ', on purpose' : ''})`;
    const opts = f.kind === 'checkbox' ? [{ k: 'on', t: 'on' }, { k: 'off', t: 'off' }] : (f.options ?? []);
    return `${f.label}: ${a.pick ? a.pick.map((k) => opts.find((o) => o.k === k)?.t ?? k).join(', ') : a.text}`;
  });
}

const greenhouse = () => [
  q('First Name', 'text', { section: 'Apply for this job' }),
  q('Company name', 'text', { section: 'Employment' }),
  q('Title', 'text', { section: 'Employment' }),
  q('Start date month', 'single_choice', { section: 'Employment', options: MONTHS }),
  q('Start date year', 'text', { section: 'Employment' }),
  q('End date month', 'single_choice', { section: 'Employment', options: MONTHS }),
  q('End date year', 'text', { section: 'Employment' }),
  q('Current role', 'checkbox', { section: 'Employment', required: false }),
  q('School', 'search_choice', { section: 'Education' }),
  q('Degree', 'single_choice', { section: 'Education', options: DEGREES }),
  q('Discipline', 'single_choice', { section: 'Education', options: [{ k: 'c1', t: 'Business' }, { k: 'c2', t: 'Computer Science' }, { k: 'c3', t: 'Mathematics' }] }),
  q('Start date month', 'single_choice', { section: 'Education', options: MONTHS, required: false }),
  q('Start date year', 'text', { section: 'Education' }),
  q('End date month', 'single_choice', { section: 'Education', options: MONTHS }),
  q('End date year', 'text', { section: 'Education' })
];

describe('V7-H5 Greenhouse "Employment" / "Education": the resume made for this job, both dates from the right end', () => {
  it('Dropbox 2026-12-20: the employer and title of job 1, Start October 2023, End September 2026, not the current role', () => {
    expect(shown(greenhouse())).toEqual([
      'First Name: -',
      'Company name: Keystone Endpoint Systems',
      'Title: Senior Corporate Enterprise Platform Engineer, Windows',
      'Start date month: October',
      'Start date year: 2023',
      'End date month: September',
      'End date year: 2026',
      'Current role: off',
      'School: Nanjing University',
      "Degree: Bachelor's Degree",
      'Discipline: Computer Science',
      // the resume gives only years: an optional month is left empty, a required one gets when schools end
      'Start date month: (empty, on purpose)',
      'Start date year: 2011',
      'End date month: May',
      'End date year: 2015'
    ]);
  });

  it('a second entry gets the second job; an entry the resume does not have is never made up', () => {
    const page = [
      q('Company name', 'text', { section: 'Employment' }),
      q('Start date year', 'text', { section: 'Employment' }),
      q('Company name', 'text', { section: 'Employment' }),
      q('Start date month', 'single_choice', { section: 'Employment', options: MONTHS }),
      q('Start date year', 'text', { section: 'Employment' }),
      q('End date year', 'text', { section: 'Employment' }),
      q('Company name', 'text', { section: 'Employment' })
    ];
    expect(shown(page)).toEqual([
      'Company name: Keystone Endpoint Systems',
      'Start date year: 2023',
      'Company name: Ridgeline IT Solutions',
      'Start date month: January',
      'Start date year: 2021',
      'End date year: 2023',
      'Company name: (empty)'
    ]);
  });

  it('only the questions asked now are answered, with their entry read from the whole page', () => {
    const page = greenhouse();
    // round 2: only the year boxes are still empty
    const ask = [page[4]!, page[6]!];
    expect(shown(page, RESUME, ask)).toEqual(['Start date year: 2023', 'End date year: 2026']);
  });
});

describe('V7-H6 a current job (Present)', () => {
  it('"Current role" ticked, no end date (the site greys it out); a required end date with no such box: this month', () => {
    expect(shown(greenhouse().slice(1, 8), CURRENT)).toEqual([
      'Company name: Acme',
      'Title: Staff Engineer',
      'Start date month: March',
      'Start date year: 2022',
      'End date month: (empty, on purpose)',
      'End date year: (empty, on purpose)',
      'Current role: on'
    ]);
    const noBox = [q('Company name', 'text', { section: 'Employment' }), q('End date', 'date', { section: 'Employment', hint: 'MM/YYYY' }), q('End year', 'text', { section: 'Employment', required: false })];
    expect(shown(noBox, CURRENT)).toEqual(['Company name: Acme', 'End date: 12/2026', 'End year: (empty, on purpose)']);
  });

  it('a required end date left empty on purpose does not count as "needs you" at the end', () => {
    const pf = (label: string, answer: FieldAnswer, fill?: PanelField['fill']): PanelField =>
      ({ id: label, localId: label, frameId: 0, sig: label, label, kind: 'text', required: true, answer, fill }) as PanelField;
    const fields = [
      pf('End date year', { id: 'a', status: 'none', reason: 'Current job', optional: true }),
      pf('Start date year', { id: 'b', status: 'ok', text: '2022', source: 'resume' }, { id: 'b', status: 'filled' }),
      pf('Phone', { id: 'c', status: 'none', reason: 'x' })
    ];
    expect(finalCount(fields)).toEqual({ done: 1, check: 0, need: 1 });
  });
});

describe('V7-H7 other forms: Workday, date boxes, year lists, degree lists', () => {
  it('Workday "Work Experience 1": From / To as MM / YYYY boxes, the location of the job', () => {
    const page = [
      q('Job Title', 'text', { section: 'Work Experience 1' }),
      q('Company', 'text', { section: 'Work Experience 1' }),
      q('Location', 'text', { section: 'Work Experience 1', required: false }),
      q('I currently work here', 'checkbox', { section: 'Work Experience 1', required: false }),
      q('From', 'date', { section: 'Work Experience 1', hint: 'MM' }),
      q('To', 'date', { section: 'Work Experience 1', hint: 'MM' }),
      q('Role Description', 'textarea', { section: 'Work Experience 1', required: false }),
      q('School or University', 'search_choice', { section: 'Education 1' }),
      q('Field of Study', 'search_choice', { section: 'Education 1' }),
      q('From', 'text', { section: 'Education 1', hint: 'YYYY' }),
      q('To (Actual or Expected)', 'text', { section: 'Education 1', hint: 'YYYY' })
    ];
    expect(shown(page)).toEqual([
      'Job Title: Senior Corporate Enterprise Platform Engineer, Windows',
      'Company: Keystone Endpoint Systems',
      'Location: Tampa, FL',
      'I currently work here: off',
      'From: 10/2023',
      'To: 09/2026',
      // DeepSeek writes the role description (from the same resume)
      'Role Description: -',
      'School or University: Nanjing University',
      'Field of Study: Computer Science',
      'From: 2011',
      'To (Actual or Expected): 2015'
    ]);
  });

  it('a date box in its own format; month boxes as numbers; year lists; a year missing from the list is not guessed', () => {
    const page = [
      q('Employer', 'text', { section: 'Work History' }),
      q('Start Date', 'date', { section: 'Work History', hint: 'MM/DD/YYYY' }),
      q('End Date', 'text', { section: 'Work History', hint: 'MM' }),
      q('End Date', 'text', { section: 'Work History', hint: 'YYYY' }),
      q('Start year', 'single_choice', { section: 'Work History', options: ['2026', '2025', '2024', '2023', '2022'].map((t, i) => ({ k: `y${i}`, t })) }),
      q('Employer', 'text', { section: 'Work History' }),
      q('Start year', 'single_choice', { section: 'Work History', options: ['2026', '2025', '2024', '2023', '2022'].map((t, i) => ({ k: `y${i}`, t })) })
    ];
    expect(shown(page)).toEqual([
      'Employer: Keystone Endpoint Systems',
      'Start Date: 10/01/2023',
      'End Date: 09',
      'End Date: 2026',
      'Start year: 2023',
      'Employer: Ridgeline IT Solutions',
      'Start year: (empty)'
    ]);
  });

  it('degree lists: the same level, Science over Arts; a degree the list does not have is left for you', () => {
    const bs = 'Bachelor of Science in Computer Science';
    expect(degreeOption(DEGREES, bs)).toBe('d2');
    const flavors: FieldOption[] = [{ k: 'a', t: 'Bachelor of Arts (B.A.)' }, { k: 's', t: 'Bachelor of Science (B.S.)' }, { k: 'm', t: 'Master of Science (M.S.)' }];
    expect(degreeOption(flavors, bs)).toBe('s');
    expect(degreeOption(flavors, 'M.S. Data Science')).toBe('m');
    expect(degreeOption(DEGREES, 'MBA')).toBe('d4');
    expect(degreeOption(DEGREES, 'Ph.D. in Physics')).toBe('d5');
    expect(degreeOption([{ k: 'x', t: 'Bachelor of Science in Computer Science' }, ...DEGREES], bs)).toBe('x');
    const page = [q('School', 'text', { section: 'Education' }), q('Degree', 'single_choice', { section: 'Education', options: [{ k: 'h', t: 'High School' }, { k: 'g', t: 'GED' }] })];
    expect(shown(page)).toEqual(['School: Nanjing University', 'Degree: (empty)']);
    // a "Degree" box with a "Major" box next to it: the degree without its field
    expect(shown([q('School'), q('Degree'), q('Major')])).toEqual(['School: Nanjing University', 'Degree: Bachelor of Science', 'Major: Computer Science']);
    expect(shown([q('School'), q('Degree')])).toEqual(['School: Nanjing University', 'Degree: Bachelor of Science in Computer Science']);
  });

  it('no resume for the job: nothing from here (DeepSeek answers, never the memory)', () => {
    const page = greenhouse();
    const r = historyAnswers(page, page, null, TODAY);
    expect(r.answers.size).toBe(0);
    expect(r.slots.size).toBe(14);
  });
});

describe('V7-H9 a page already filled wrong (the screenshot, or the site\'s own reading of the resume): put right', () => {
  it('only the boxes that differ from the resume for this job', () => {
    const page = greenhouse().slice(1, 8);
    const now = ['Captivation Software, LLC', 'Senior Corporate Enterprise Platform Engineer, Windows', 'October', '2026', 'September', '2026', 'Checked'];
    page.forEach((f, i) => Object.assign(f, { current: now[i] }));
    const { answers } = historyAnswers(page, page, RESUME, TODAY);
    expect(page.map((f) => `${f.label}: ${showsAnswer(f, answers.get(f.id)) ? 'ok' : 'put right'}`)).toEqual([
      'Company name: put right',
      'Title: ok',
      'Start date month: ok',
      'Start date year: put right',
      'End date month: ok',
      'End date year: ok',
      'Current role: put right'
    ]);
  });

  it('a month the resume does not give ("2011 - 2015") is never put right, only its year', () => {
    const page = [
      { ...q('School', 'text', { section: 'Education' }), current: 'Nanjing University' },
      { ...q('End date month', 'single_choice', { section: 'Education', options: MONTHS }), current: 'June' },
      { ...q('End date', 'date', { section: 'Education' }), current: '06/2015' },
      { ...q('Start date', 'date', { section: 'Education' }), current: '09/2012' }
    ];
    const r = historyAnswers(page, page, RESUME, TODAY);
    expect([...r.guessed].length).toBe(3);
    expect(page.map((f) => `${f.label}: ${showsAnswer(f, r.answers.get(f.id), r.guessed.has(f.id)) ? 'ok' : 'put right'}`)).toEqual([
      'School: ok',
      'End date month: ok',
      'End date: ok',
      'Start date: put right' // 2012 is not the resume's 2011
    ]);
  });

  it('the same value written another way is fine', () => {
    const ok = (current: string, a: Partial<FieldAnswer>, kind: FieldKind = 'text', options?: FieldOption[]) => showsAnswer({ kind, current, options }, { id: 'x', status: 'ok', source: 'resume', ...a } as FieldAnswer);
    expect(ok('10/01/2023', { text: '10/2023' }, 'date')).toBe(true);
    expect(ok('10/2023', { text: '10/2023' }, 'date')).toBe(true);
    expect(ok('11/2023', { text: '10/2023' }, 'date')).toBe(false);
    expect(ok('10', { text: '10' })).toBe(true);
    expect(ok('Oct', { pick: ['m10'] }, 'single_choice', MONTHS)).toBe(true);
    expect(ok('Keystone Endpoint Systems, Inc.', { text: 'Keystone Endpoint Systems' })).toBe(true);
    expect(ok('', { pick: ['off'] }, 'checkbox')).toBe(true);
    expect(ok('anything', undefined as never)).toBe(true);
    expect(showsAnswer({ kind: 'text', current: 'x' }, { id: 'x', status: 'none', reason: 'r' })).toBe(true);
  });
});

describe('V7-H8 on a Greenhouse-like page: read, answered from the resume, filled', () => {
  beforeEach(() => {
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((m) => `<option>${m}</option>`).join('');
    const entry = `
      <div class="employment--form">
        <div class="input-wrapper"><label for="company-name-0">Company name<span>*</span></label><input id="company-name-0" aria-required="true"></div>
        <div class="input-wrapper"><label for="title-0">Title<span>*</span></label><input id="title-0" aria-required="true"></div>
        <div class="date"><div class="select"><label for="start-month-0">Start date month<span>*</span></label><select id="start-month-0" required><option value="">Select...</option>${months}</select></div>
          <div class="input-wrapper"><label for="start-year-0">Start date year<span>*</span></label><input id="start-year-0" aria-required="true"></div></div>
        <div class="date"><div class="select"><label for="end-month-0">End date month<span>*</span></label><select id="end-month-0" required><option value="">Select...</option>${months}</select></div>
          <div class="input-wrapper"><label for="end-year-0">End date year<span>*</span></label><input id="end-year-0" aria-required="true"></div></div>
        <div class="checkbox"><input type="checkbox" id="current-role-0" checked><label for="current-role-0">Current role</label></div>
      </div>`;
    document.body.innerHTML = `
      <form>
        <h2>Apply for this job</h2>
        <div class="input-wrapper"><label for="first_name">First Name*</label><input id="first_name" required></div>
        <div class="employment"><h3>Employment</h3>${entry}<button type="button">Add another</button></div>
      </form>`;
  });

  it('the page gets the resume\'s job 1: Keystone Endpoint Systems, October 2023 to September 2026, "Current role" unticked', async () => {
    const { fields, refs } = await readForm(document);
    expect(fields.map((f) => `${f.label}|${f.kind}|${f.section ?? ''}`)).toEqual([
      'First Name|text|Apply for this job',
      'Company name|text|Employment',
      'Title|text|Employment',
      'Start date month|single_choice|Employment',
      'Start date year|text|Employment',
      'End date month|single_choice|Employment',
      'End date year|text|Employment',
      'Current role|checkbox|Employment'
    ]);
    const { answers } = historyAnswers(fields, fields, RESUME, TODAY);
    for (const f of fields) {
      const a = answers.get(f.id);
      if (a?.status === 'ok') expect((await fillField(refs.get(f.id)!, fillAnswer({ ...f, localId: f.id } as FormField & { localId: string }, a))).status, f.label).toBe('filled');
    }
    const v = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    expect([v('company-name-0'), v('title-0'), v('start-month-0'), v('start-year-0'), v('end-month-0'), v('end-year-0')]).toEqual([
      'Keystone Endpoint Systems',
      'Senior Corporate Enterprise Platform Engineer, Windows',
      'October',
      '2023',
      'September',
      '2026'
    ]);
    expect((document.getElementById('current-role-0') as HTMLInputElement).checked).toBe(false);
    expect((document.getElementById('first_name') as HTMLInputElement).value).toBe('');
  });
});
