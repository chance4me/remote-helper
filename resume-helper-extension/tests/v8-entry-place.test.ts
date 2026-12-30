// @vitest-environment happy-dom
/**
 * V8-32 / V8-33 — Dayforce (Golden 1), 2026-12-30.
 *
 * V8-32 "Questionnaire 4 of 5 — EEO" is a page of text with Cancel / Previous / Next and no questions at all.
 *   A step of an application flow with nothing to fill was "no form fields and no Apply button"; it is now a
 *   step like any other and its Next is pressed (the user: "in image 1 we should click next button").
 *
 * V8-33 The school's City and State/Province belong to the SCHOOL ("the university is Nanjing University … the
 *   city and state should be the place related to Nanjing university and real places on form options … if the
 *   university info changes location info such as state and city should be changed"). The resume carries no
 *   place for a school, so the question goes to DeepSeek — and it now carries the school's name and says the
 *   answer is that school's own place, never the home address.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyPage } from '../src/autofill/page-kind';
import type { PanelField } from '../src/autofill/protocol';

const at = (href: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(href);

describe('V8-32 a step with nothing to fill', () => {
  function questionnaire() {
    document.title = 'Apply | Dayforce Jobs';
    document.body.innerHTML = `<div>
      <ol class="steps"><li>Candidate Info</li><li>Questionnaire</li><li>Submit</li></ol>
      <h1>Questionnaire</h1>
      <p>Questionnaire 4 of 5</p>
      <h2>EEO</h2>
      <ol><li>Golden 1 is an Equal Opportunity-Affirmative Action Employer and Submission of the next question is
      voluntary and refusal to provide it will not impact your employment. The information is maintained separate
      from your application and will be kept confidential and will only be used in accordance with the provisions
      of the applicable laws and regulations.</li></ol>
      <p>Golden 1 is an Equal Opportunity Employer: Minorities/Women/Protected Veterans/Disabled</p>
      <button type="button">Cancel</button>
      <button type="button">Previous</button>
      <button type="button">Next</button>
    </div>`;
  }

  it('is a step of the application, not a page without a form', () => {
    at('https://jobs.dayforcehcm.com/golden1/CANDIDATEPORTAL/jobs/51158/apply/manualApplication?applicationSource=Manual');
    questionnaire();
    const info = classifyPage(document, { title: 'Senior Software Engineer' });
    expect(info.kind).toBe('form');
    expect(info.fields).toBe(0);
  });

  it('a job page with an Apply button is still a job page', () => {
    at('https://jobs.dayforcehcm.com/golden1/CANDIDATEPORTAL/jobs/51158/apply');
    document.title = 'Senior Software Engineer';
    document.body.innerHTML = `<div>
      <h1>Senior Software Engineer</h1>
      <p>Golden 1 is hiring a Senior Software Engineer for its digital banking team. You will work on the mobile
      and web applications our members use every day, and your application will be read by a human.</p>
      <button type="button">Apply</button>
      <button type="button">Continue reading</button>
    </div>`;
    expect(classifyPage(document, { title: 'Senior Software Engineer' }).kind).toBe('job');
  });
});

// ---------------------------------------------------------------- the school's own place

const on = { addListener: () => undefined };
vi.stubGlobal('chrome', {
  storage: { session: { get: async () => ({}), set: async () => undefined }, local: { get: async () => ({}), set: async () => undefined }, onChanged: on },
  tabs: { onUpdated: on, onRemoved: on, onCreated: on, query: async () => [] },
  runtime: { onMessage: on, getURL: (p: string) => p, id: 'test' },
  webNavigation: { onCommitted: on, onCompleted: on, onHistoryStateUpdated: on },
  alarms: { onAlarm: on },
  debugger: { onDetach: on, onEvent: on },
});
const { AutofillService } = await import('../src/autofill/service');

type Inside = {
  chat: { ask: (o: { question: string }) => Promise<{ reply: unknown }> };
  context: (link: unknown) => Promise<unknown>;
  memory: (id: string) => Promise<unknown[]>;
  answer(tabId: number, link: unknown, fields: PanelField[], signal: AbortSignal, page?: PanelField[]): Promise<Map<string, { status: string; text?: string; pick?: string[] }>>;
};

const RESUME = {
  experience: [{ company: 'Pinnacle Logic LLC', title: 'Senior Web Applications Engineer', location: 'Austin, Texas, United States', period: '2011 - 2015' }],
  education: [{ institution: 'Nanjing University', degree: 'Bachelor of Science in Computer Science', period: '2007 - 2011' }],
};

const field = (id: string, label: string, more: Partial<PanelField> = {}): PanelField =>
  ({ id, localId: id, frameId: 0, sig: id, kind: 'text', label, required: true, current: '', ...more }) as PanelField;

const PAGE = [
  field('0:f1', 'School', { meaning: undefined, section: 'Education' }),
  field('0:f2', 'Country', { meaning: 'country', kind: 'single_choice', section: 'Education', options: [{ k: 'o1', t: 'China' }, { k: 'o2', t: 'United States' }] }),
  field('0:f3', 'State/Province', { meaning: 'state', kind: 'single_choice', section: 'Education', options: [{ k: 'o1', t: 'Jiangsu Sheng' }, { k: 'o2', t: 'Beijing Shi' }] }),
  field('0:f4', 'City', { meaning: 'city', section: 'Education' }),
];

function service(ask: (o: { question: string }) => Promise<{ reply: unknown }>) {
  const svc = new AutofillService({ kick: () => undefined } as never);
  const inside = svc as unknown as Inside;
  inside.chat = { ask };
  inside.context = async () => ({
    job: { title: 'Senior Software Engineer' },
    company: {},
    profile: { name: 'Brian Carl Rogers', email: 'b@outlook.com', fields: { city: 'Longwood', state: 'FL', country: 'United States', zip: '32779' } },
    resume: { json: RESUME },
    coverLetter: null,
  });
  inside.memory = async () => [];
  return inside;
}

beforeEach(() => vi.useRealTimers());

describe('V8-33 the school\u2019s City and State belong to the school', () => {
  it('asks DeepSeek for the place of THAT school, and never fills the home town itself', async () => {
    let asked = '';
    const inside = service(async (o) => {
      asked = o.question;
      return { reply: { q1: 'o1', q2: 'o1', q3: 'Nanjing' } };
    });
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, PAGE, new AbortController().signal, PAGE);
    // the profile's "Longwood" / "FL" never land in the school's boxes
    expect(out.get('0:f4')).toMatchObject({ status: 'ok', text: 'Nanjing' });
    expect(out.get('0:f3')).toMatchObject({ status: 'ok', pick: ['o1'] });
    expect(out.get('0:f2')).toMatchObject({ status: 'ok', pick: ['o1'] });
    // the question says whose place it is
    expect(asked).toMatch(/School 1 of WORK HISTORY AND EDUCATION \(Nanjing University\)/);
    expect(asked).toMatch(/The real city of Nanjing University/);
    expect(asked).toMatch(/The real state \/ province \/ region of Nanjing University/);
    expect(asked).toMatch(/never my home address/);
  });

  it('a job\u2019s own City comes from the resume entry, with no DeepSeek at all', async () => {
    const work = [
      field('0:w1', 'Employer Name', { section: 'Work Experience' }),
      field('0:w2', 'Position Title', { section: 'Work Experience' }),
      field('0:w3', 'City', { meaning: 'city', section: 'Work Experience' }),
    ];
    let calls = 0;
    const inside = service(async () => {
      calls++;
      return { reply: {} };
    });
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, work, new AbortController().signal, work);
    expect(out.get('0:w3')).toMatchObject({ status: 'ok', text: 'Austin' });
    expect(calls).toBe(0);
  });

  it('the applicant\u2019s own address block still comes from the profile', async () => {
    const own = [field('0:a1', 'City', { meaning: 'city', section: 'Contact Information' })];
    const inside = service(async () => ({ reply: {} }));
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, own, new AbortController().signal, own);
    expect(out.get('0:a1')).toMatchObject({ status: 'ok', text: 'Longwood' });
  });
});
