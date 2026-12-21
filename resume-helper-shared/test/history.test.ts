/**
 * Work history and education entries of application forms (src/history.ts): which entry and part each question is,
 * the resume's entries and dates, the lines for the apply chat, and what never goes to / comes from the answer memory.
 * Real cases: Greenhouse "Employment" (Dropbox 2026-12-20: Start date year 2026 for "Oct 2023 - Sep 2026"), saved
 * answers reused on other jobs ("Company Name", "Start Date" = 07/2015, "Year" = 2026).
 */
import { describe, expect, it } from 'vitest';
import {
  buildApplyContext,
  degreeField,
  degreeOnly,
  findMemory,
  historyForChat,
  historyLabel,
  historySlots,
  isDateQuestion,
  isHistoryQuestion,
  isJobSpecific,
  monthNumber,
  resumeHistory,
  schoolName,
  sectionInfo,
  type FieldKind,
  type FieldOption,
  type HistoryQuestion,
  type MemoryEntry
} from '../src';

const MONTHS: FieldOption[] = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((t, i) => ({ k: `o${i + 1}`, t }));
let n = 0;
const q = (label: string, kind: FieldKind = 'text', more: Partial<HistoryQuestion> = {}): HistoryQuestion => ({ id: `f${++n}`, label, kind, ...more });
const slotsOf = (fields: HistoryQuestion[]) => {
  const s = historySlots(fields);
  return fields.map((f) => {
    const x = s.get(f.id);
    return x ? `${f.label}=${x.kind}#${x.index}:${x.part}${x.unit ? `/${x.unit}` : ''}` : `${f.label}=-`;
  });
};

const RESUME = {
  resume: {
    contact: { name: 'Brian Carl Rogers' },
    experience: [
      { title: 'Senior Corporate Enterprise Platform Engineer, Windows', period: 'Oct 2023 - Sep 2026', company: 'Keystone Endpoint Systems', location: 'Tampa, FL', bullets: ['x'] },
      { title: 'Endpoint Automation Engineer', period: 'Jan 2021 – Sep 2023', company: 'Ridgeline IT Solutions', location: 'Orlando, FL', bullets: ['x'] },
      { title: 'Systems Engineer', period: 'Jun 2018 - Present', company: 'Corvid Systems Group', location: 'Austin, TX', bullets: ['x'] }
    ],
    education: [
      { degree: 'Bachelor of Science in Computer Science', period: '2011 - 2015', institution: 'Nanjing University - Nanjing, Jiangsu Province, China' },
      { degree: 'MBA', period: '2019', institution: 'University of Florida (Gainesville, FL)' }
    ]
  }
};

describe('V7-H1 what a question asks of a work / education entry', () => {
  it('Greenhouse "Employment" and "Education" labels', () => {
    expect(historyLabel(q('Company name'))).toEqual({ part: 'company', kind: 'work', strong: true });
    expect(historyLabel(q('Title'))).toEqual({ part: 'title', kind: 'work', strong: false });
    expect(historyLabel(q('Start date month', 'single_choice', { options: MONTHS }))).toMatchObject({ part: 'start', unit: 'month', strong: false });
    expect(historyLabel(q('Start date year'))).toMatchObject({ part: 'start', unit: 'year' });
    expect(historyLabel(q('End date month', 'single_choice', { options: MONTHS }))).toMatchObject({ part: 'end', unit: 'month' });
    expect(historyLabel(q('End date year', 'number'))).toMatchObject({ part: 'end', unit: 'year' });
    expect(historyLabel(q('Current role', 'checkbox'))).toEqual({ part: 'current', kind: 'work', strong: false });
    expect(historyLabel(q('School', 'search_choice'))).toEqual({ part: 'school', kind: 'education', strong: true });
    expect(historyLabel(q('Degree', 'single_choice'))).toEqual({ part: 'degree', kind: 'education', strong: true });
    expect(historyLabel(q('Discipline', 'single_choice'))).toEqual({ part: 'discipline', kind: 'education', strong: true });
  });

  it('Workday, Workable, iCIMS and others', () => {
    expect(historyLabel(q('Job Title'))).toMatchObject({ part: 'title', strong: true });
    expect(historyLabel(q('Company'))).toMatchObject({ part: 'company', strong: true });
    expect(historyLabel(q('I currently work here', 'checkbox'))).toMatchObject({ part: 'current', kind: 'work' });
    expect(historyLabel(q('From', 'date'))).toMatchObject({ part: 'start', unit: 'date' });
    expect(historyLabel(q('To (Actual or Expected)', 'date'))).toMatchObject({ part: 'end', unit: 'date' });
    expect(historyLabel(q('Role Description', 'textarea'))).toMatchObject({ part: 'description' });
    expect(historyLabel(q('School or University', 'search_choice'))).toMatchObject({ part: 'school' });
    expect(historyLabel(q('Field of Study', 'search_choice'))).toMatchObject({ part: 'discipline', strong: true });
    expect(historyLabel(q('Overall Result (GPA)'))).toMatchObject({ part: 'gpa' });
    expect(historyLabel(q('Employer Name'))).toMatchObject({ part: 'company' });
    expect(historyLabel(q('Start Date', 'date', { hint: 'MM/YYYY' }))).toMatchObject({ part: 'start', unit: 'date' });
    expect(historyLabel(q('Start Date', 'text', { hint: 'MM' }))).toMatchObject({ part: 'start', unit: 'month' });
    expect(historyLabel(q('Start Date', 'text', { hint: 'YYYY' }))).toMatchObject({ part: 'start', unit: 'year' });
    expect(historyLabel(q('Graduation Date', 'date'))).toEqual({ part: 'end', unit: 'date', kind: 'education', strong: true });
    expect(historyLabel(q('Year of graduation'))).toMatchObject({ part: 'end', unit: 'year', kind: 'education', strong: true });
    expect(historyLabel(q('What is your highest level of education?', 'single_choice'))).toMatchObject({ part: 'degree', strong: true });
    expect(historyLabel(q('College/University'))).toMatchObject({ part: 'school' });
    expect(historyLabel(q('Major/Field of Study'))).toMatchObject({ part: 'discipline' });
  });

  it('not an entry question: availability, Yes / No questions, salutations, long questions', () => {
    for (const label of ['Desired start date', 'Available start date', 'When can you start?', 'Reason for leaving', 'Did you graduate?', 'Are you 18 years of age or older?', 'Years of experience', 'Why do you want to work here?']) {
      expect(historyLabel(q(label, label === 'Did you graduate?' ? 'single_choice' : 'text', label === 'Did you graduate?' ? { options: [{ k: 'o1', t: 'Yes' }, { k: 'o2', t: 'No' }] } : {})), label).toBeNull();
    }
    expect(historyLabel(q('Title', 'single_choice', { options: [{ k: 'o1', t: 'Mr.' }, { k: 'o2', t: 'Ms.' }] }))).toBeNull();
    expect(historyLabel(q('I agree to the privacy policy', 'checkbox'))).toBeNull();
    expect(historyLabel(q('Resume', 'file'))).toBeNull();
  });

  it('months in any form', () => {
    expect(['October', 'Oct', '10', '10 - October', 'Sept', 'sep'].map(monthNumber)).toEqual([10, 10, 10, 10, 9, 9]);
    expect(['', 'Select...', '13', '2023'].map(monthNumber)).toEqual([null, null, null, null]);
  });

  it('headings: work, education, references (not the applicant), numbered entries', () => {
    expect(sectionInfo('Employment')).toEqual({ kind: 'work', key: 'employment', number: null });
    expect(sectionInfo('Work Experience 2')).toEqual({ kind: 'work', key: 'work experience', number: 2 });
    expect(sectionInfo('Education 1')).toEqual({ kind: 'education', key: 'education', number: 1 });
    expect(sectionInfo('Professional References').kind).toBe('other');
    expect(sectionInfo('Equal Employment Opportunity').kind).toBeNull();
    expect(sectionInfo('Voluntary Self-Identification').kind).toBeNull();
    expect(sectionInfo(undefined)).toEqual({ kind: null, key: '', number: null });
  });
});

describe('V7-H2 which entry each question belongs to', () => {
  it('Greenhouse: Employment then Education; a second "Company name" starts the second job', () => {
    const page = [
      q('First Name', 'text', { section: 'Apply for this job' }),
      q('Company name', 'text', { section: 'Employment' }),
      q('Title', 'text', { section: 'Employment' }),
      q('Start date month', 'single_choice', { section: 'Employment', options: MONTHS }),
      q('Start date year', 'text', { section: 'Employment' }),
      q('End date month', 'single_choice', { section: 'Employment', options: MONTHS }),
      q('End date year', 'text', { section: 'Employment' }),
      q('Current role', 'checkbox', { section: 'Employment' }),
      q('Company name', 'text', { section: 'Employment' }),
      q('Start date year', 'text', { section: 'Employment' }),
      q('School', 'search_choice', { section: 'Education' }),
      q('Degree', 'single_choice', { section: 'Education' }),
      q('Discipline', 'single_choice', { section: 'Education' }),
      q('Start date year', 'text', { section: 'Education' }),
      q('End date year', 'text', { section: 'Education' }),
      q('LinkedIn Profile', 'text', { section: 'Apply for this job' })
    ];
    expect(slotsOf(page)).toEqual([
      'First Name=-',
      'Company name=work#0:company',
      'Title=work#0:title',
      'Start date month=work#0:start/month',
      'Start date year=work#0:start/year',
      'End date month=work#0:end/month',
      'End date year=work#0:end/year',
      'Current role=work#0:current',
      'Company name=work#1:company',
      'Start date year=work#1:start/year',
      'School=education#0:school',
      'Degree=education#0:degree',
      'Discipline=education#0:discipline',
      'Start date year=education#0:start/year',
      'End date year=education#0:end/year',
      'LinkedIn Profile=-'
    ]);
  });

  it('the same with no headings read: the questions next to "Company name" / "School" make the entry', () => {
    const page = [q('Email'), q('Company name'), q('Title'), q('Start date month', 'single_choice', { options: MONTHS }), q('Start date year'), q('Current role', 'checkbox'), q('School'), q('Start date year'), q('Phone')];
    expect(slotsOf(page)).toEqual([
      'Email=-',
      'Company name=work#0:company',
      'Title=work#0:title',
      'Start date month=work#0:start/month',
      'Start date year=work#0:start/year',
      'Current role=work#0:current',
      'School=education#0:school',
      'Start date year=education#0:start/year',
      'Phone=-'
    ]);
  });

  it('Workday: numbered headings give the entry; "Location" and "Role Description" belong to it', () => {
    const page = [
      q('Job Title', 'text', { section: 'Work Experience 1' }),
      q('Company', 'text', { section: 'Work Experience 1' }),
      q('Location', 'text', { section: 'Work Experience 1' }),
      q('I currently work here', 'checkbox', { section: 'Work Experience 1' }),
      q('From', 'date', { section: 'Work Experience 1', hint: 'MM' }),
      q('To', 'date', { section: 'Work Experience 1' }),
      q('Role Description', 'textarea', { section: 'Work Experience 1' }),
      q('Job Title', 'text', { section: 'Work Experience 2' }),
      q('From', 'date', { section: 'Work Experience 2' }),
      q('School or University', 'search_choice', { section: 'Education 1' }),
      q('Degree', 'single_choice', { section: 'Education 1' }),
      q('From', 'text', { section: 'Education 1', hint: 'YYYY' })
    ];
    expect(slotsOf(page)).toEqual([
      'Job Title=work#0:title',
      'Company=work#0:company',
      'Location=work#0:location',
      'I currently work here=work#0:current',
      'From=work#0:start/date',
      'To=work#0:end/date',
      'Role Description=work#0:description',
      'Job Title=work#1:title',
      'From=work#1:start/date',
      'School or University=education#0:school',
      'Degree=education#0:degree',
      'From=education#0:start/year'
    ]);
  });

  it('Workable: a question of another kind under the same heading ("Industry") does not end the entry; "Title" before "Company"', () => {
    const page = [
      q('Title', 'text', { section: 'Experience' }),
      q('Company', 'text', { section: 'Experience' }),
      q('Industry', 'text', { section: 'Experience' }),
      q('Start date', 'date', { section: 'Experience', hint: 'MM/YYYY' }),
      q('End date', 'date', { section: 'Experience', hint: 'MM/YYYY' })
    ];
    expect(slotsOf(page)).toEqual(['Title=work#0:title', 'Company=work#0:company', 'Industry=-', 'Start date=work#0:start/date', 'End date=work#0:end/date']);
  });

  it('never a job date: "Start date" alone, or under a work heading with no employer asked, or a reference\'s company', () => {
    expect(slotsOf([q('First name'), q('Start date', 'date'), q('Salary')])).toEqual(['First name=-', 'Start date=-', 'Salary=-']);
    expect(slotsOf([q('Desired salary', 'text', { section: 'Employment information' }), q('Start date', 'date', { section: 'Employment information' })])).toEqual(['Desired salary=-', 'Start date=-']);
    expect(slotsOf([q('Reference name', 'text', { section: 'References' }), q('Company', 'text', { section: 'References' }), q('Title', 'text', { section: 'References' })])).toEqual([
      'Reference name=-',
      'Company=-',
      'Title=-'
    ]);
    // "Current company" alone (Lever): the newest job's employer
    expect(slotsOf([q('Full name'), q('Current company'), q('Phone')])).toEqual(['Full name=-', 'Current company=work#0:company', 'Phone=-']);
  });
});

describe('V7-H3 the resume\'s entries and dates', () => {
  it('jobs and schools with their start and end, newest first', () => {
    const h = resumeHistory(RESUME);
    expect(h.work.map((e) => [e.company, e.title, e.start, e.end])).toEqual([
      ['Keystone Endpoint Systems', 'Senior Corporate Enterprise Platform Engineer, Windows', { year: 2023, month: 10 }, { year: 2026, month: 9 }],
      ['Ridgeline IT Solutions', 'Endpoint Automation Engineer', { year: 2021, month: 1 }, { year: 2023, month: 9 }],
      ['Corvid Systems Group', 'Systems Engineer', { year: 2018, month: 6 }, 'present']
    ]);
    expect(h.education).toEqual([
      { school: 'Nanjing University', institution: 'Nanjing University - Nanjing, Jiangsu Province, China', degree: 'Bachelor of Science in Computer Science', field: 'Computer Science', period: '2011 - 2015', start: { year: 2011, month: null }, end: { year: 2015, month: null } },
      // one date: when it was finished
      { school: 'University of Florida', institution: 'University of Florida (Gainesville, FL)', degree: 'MBA', field: '', period: '2019', start: null, end: { year: 2019, month: null } }
    ]);
    expect(resumeHistory(RESUME.resume).work).toHaveLength(3);
    expect(resumeHistory(null)).toEqual({ work: [], education: [] });
  });

  it('school, degree and field of study', () => {
    expect(schoolName('Nanjing University - Nanjing, Jiangsu Province, China')).toBe('Nanjing University');
    expect(schoolName('University of California, Berkeley')).toBe('University of California, Berkeley');
    expect(degreeField('Bachelor of Science in Computer Science')).toBe('Computer Science');
    expect(degreeField('B.S., Mathematics')).toBe('Mathematics');
    expect(degreeField('BS Computer Engineering')).toBe('Computer Engineering');
    expect(degreeField('Bachelor of Science (B.S.)')).toBe('');
    expect(degreeField('MBA')).toBe('');
    expect(degreeOnly('Bachelor of Science in Computer Science')).toBe('Bachelor of Science');
    expect(degreeOnly('MBA')).toBe('MBA');
  });

  it('the apply chat gets every entry with its start and end written out', () => {
    const t = historyForChat(RESUME);
    expect(t).toContain('Job 1: Senior Corporate Enterprise Platform Engineer, Windows at Keystone Endpoint Systems (Tampa, FL). Start: October 2023 (month 10, year 2023). End: September 2026 (month 9, year 2026).');
    expect(t).toContain('Job 3: Systems Engineer at Corvid Systems Group (Austin, TX). Start: June 2018 (month 6, year 2018). End: Present (my current job: no end date).');
    expect(t).toContain('School 1: Bachelor of Science in Computer Science, Nanjing University. Start: 2011 (year 2011, month not given). End: 2015 (year 2015, month not given).');
    const ctx = buildApplyContext({ job: { title: 'Engineer', company: 'Dropbox', description: 'x' }, profile: { name: 'Brian', email: 'b@x.com', fields: {} }, resume: RESUME });
    expect(ctx).toContain('WORK HISTORY AND EDUCATION');
    expect(ctx).toMatch(/never mix them/);
    expect(historyForChat({})).toBe('');
  });
});

describe('V7-H4 the answer memory never keeps an entry\'s answer or a date', () => {
  it('employer, title, school, degree, field of study, dates, "Current role": job specific', () => {
    for (const label of ['Company Name', 'Company name', 'Job Title', 'Title', 'School Name', 'School or University', 'Degree', 'Degree Obtained', 'Discipline', 'Start Date', 'End Date', 'Graduation Date', 'Start date year', 'Year', 'Month', 'Current role', 'What date can you start?', 'What is your availability every week for the next three weeks? Please provide a date/time for each week.']) {
      expect(isJobSpecific(label), label).toBe(true);
    }
    for (const label of ['Did you Graduate?', 'School Type', 'How many years of relevant professional experience do you have?', 'Do you need visa sponsorship?', 'What is your current location (City, State)?']) {
      expect(isJobSpecific(label), label).toBe(false);
    }
    expect(isHistoryQuestion('Current role')).toBe(true);
    expect(isDateQuestion('Graduation Date')).toBe(true);
    expect(isDateQuestion('Years of experience')).toBe(false);
  });

  it('answers saved before this rule are not used any more', () => {
    const memory: MemoryEntry[] = [
      { questionKey: 'company name', question: 'Company Name', kind: 'text', answer: 'Captivation Software, LLC' },
      { questionKey: 'start date', question: 'Start Date', kind: 'date', answer: '07/2015' },
      { questionKey: 'year', question: 'Year', kind: 'text', answer: '2026' },
      { questionKey: 'did you graduate', question: 'Did you Graduate?', kind: 'single_choice', answer: 'Yes' }
    ];
    expect(findMemory('Company name', memory)).toBeNull();
    expect(findMemory('Start Date', memory)).toBeNull();
    expect(findMemory('Year', memory)).toBeNull();
    expect(findMemory('Did you graduate?', memory)?.answer).toBe('Yes');
  });
});
