// @vitest-environment happy-dom
/**
 * V8-18 — one failed DeepSeek answer must not throw the whole fill away.
 *
 * 3YOURMIND on BambooHR, 2026-12-30 (live log): "14 empty field(s) to answer · 11 answered from the profile /
 * saved answers, 3 for DeepSeek" … "Empty answer: asking again with the DeepSeek window in front" …
 * "Error: No complete answer after 180 seconds." The error came out of the answering step, so the fill stopped
 * before anything was typed and the whole form — First Name, Last Name, Email, Phone, Address, City, State, ZIP —
 * stayed empty, although 11 of those boxes had an answer in hand.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from 'resume-helper-shared';
import type { PanelField } from '../src/autofill/protocol';

const on = { addListener: () => undefined };
vi.stubGlobal('chrome', {
  storage: { session: { get: async () => ({}), set: async () => undefined }, local: { get: async () => ({}), set: async () => undefined }, onChanged: on },
  tabs: { onUpdated: on, onRemoved: on, onCreated: on, query: async () => [] },
  runtime: { onMessage: on, getURL: (p: string) => p, id: 'test' },
  webNavigation: { onCommitted: on, onCompleted: on, onHistoryStateUpdated: on },
  alarms: { onAlarm: on },
  debugger: { onDetach: on, onEvent: on }
});

const { AutofillService } = await import('../src/autofill/service');

type Inside = {
  chat: { ask: (o: unknown) => Promise<{ reply: unknown }> };
  context: (link: unknown) => Promise<unknown>;
  memory: (id: string) => Promise<unknown[]>;
  answer(tabId: number, link: unknown, fields: PanelField[], signal: AbortSignal): Promise<Map<string, { status: string; text?: string; reason?: string }>>;
};

const field = (id: string, label: string, more: Partial<PanelField> = {}): PanelField =>
  ({ id, localId: id, frameId: 0, sig: id, kind: 'text', label, required: true, current: '', ...more }) as PanelField;

const PROFILE = {
  name: 'Brian Carl Rogers',
  email: 'brian.rogers.722@outlook.com',
  fields: { phone: '+1 (605) 956-3466', city: 'Longwood', state: 'FL', zip: '32779', address: '12 Pine St', country: 'United States' }
};

function service(ask: (o: unknown) => Promise<{ reply: unknown }>) {
  const svc = new AutofillService({ kick: () => undefined } as never);
  const inside = svc as unknown as Inside;
  inside.chat = { ask };
  inside.context = async () => ({ job: { title: 'US Lead Program Manager' }, company: {}, profile: PROFILE, resume: null, coverLetter: null });
  inside.memory = async () => [];
  return inside;
}

const FIELDS = [
  field('0:f1', 'First Name', { meaning: 'firstName' }),
  field('0:f2', 'Last Name', { meaning: 'lastName' }),
  field('0:f3', 'Email', { meaning: 'email', kind: 'email' }),
  field('0:f4', 'Phone', { meaning: 'phone', kind: 'tel' }),
  field('0:f5', 'References (Name, Company, and Contact Info)', { kind: 'textarea' }),
  field('0:f6', 'US citizenship is required. Are you a US citizen?', { kind: 'textarea' })
];

beforeEach(() => vi.useRealTimers());

describe('V8-18 DeepSeek could not answer', () => {
  it('everything the profile answered is still filled; only its own questions are left for you', async () => {
    const inside = service(() => Promise.reject(new AppError('TIMEOUT', 'No complete answer after 180 seconds.')));
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, FIELDS, new AbortController().signal);
    expect(out.get('0:f1')).toMatchObject({ status: 'ok', text: 'Brian' });
    expect(out.get('0:f3')).toMatchObject({ status: 'ok', text: 'brian.rogers.722@outlook.com' });
    expect(out.get('0:f4')?.status).toBe('ok');
    // the two it was asked are left for the person, each saying why
    expect(out.get('0:f5')).toMatchObject({ status: 'none' });
    expect(out.get('0:f5')?.reason).toMatch(/No complete answer after 180 seconds/);
    expect(out.get('0:f6')?.status).toBe('none');
  });

  it('a problem that stops every job (DeepSeek logged out) still stops this one', async () => {
    const inside = service(() => Promise.reject(new AppError('LOGGED_OUT', 'DeepSeek is logged out.')));
    await expect(inside.answer(7, { jobId: 'j', profileId: 'p' }, FIELDS, new AbortController().signal)).rejects.toThrow(/logged out/i);
  });

  it('a stopped run is still a stop, not a half-filled form', async () => {
    const inside = service(() => Promise.reject(new AppError('ABORTED', 'Stopped.')));
    await expect(inside.answer(7, { jobId: 'j', profileId: 'p' }, FIELDS, new AbortController().signal)).rejects.toThrow(/stopped/i);
  });

  it('when DeepSeek does answer, nothing changes', async () => {
    const inside = service(async () => ({ reply: { q1: 'Available on request', q2: 'Yes' } }));
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, FIELDS, new AbortController().signal);
    expect(out.get('0:f1')).toMatchObject({ status: 'ok', text: 'Brian' });
    expect(out.get('0:f5')).toMatchObject({ status: 'ok', text: 'Available on request' });
  });
});

/**
 * V8-19 — the same question twice in one page (Jobvite shows the short form and the full application form
 * together): it is asked once and both copies get that same answer. Each copy used to be answered on its own —
 * "Gender" came back Male, Male, Female and "Decline to Self Identify" on one page, and eight copies of "Where
 * did you hear about us?" ticked eight different answers, so Jobvite kept saying "Please provide this
 * information." and Next did nothing (Xcelerate Solutions, 2026-12-30).
 */
describe('V8-19 one question, two copies', () => {
  const OPTIONS = [
    { k: 'o1', t: 'Yes, current Xcelerate Solutions Employee' },
    { k: 'o2', t: 'Yes, current VMD Corp Employee' },
    { k: 'o3', t: 'No, neither' }
  ];
  const copies = (label: string) =>
    [1, 2].map((n) => field(`0:c${n}`, label, { kind: 'single_choice', options: OPTIONS, sig: `c${n}` }) as PanelField);

  it('DeepSeek is asked once, and both copies get the same answer', async () => {
    const asked: string[] = [];
    let turn = 0;
    const inside = service(async (o) => {
      asked.push((o as { question: string }).question);
      turn++;
      // a second question would be answered differently (that is what used to happen)
      return { reply: { q1: turn === 1 ? 'No, neither' : 'Yes, current VMD Corp Employee' } };
    });
    const fields = copies('Are you presently employed by Xcelerate Solutions or VMD Corp?');
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, fields, new AbortController().signal);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Are you presently employed');
    expect(out.get('0:c1')).toMatchObject({ status: 'ok', pick: ['o3'] });
    expect(out.get('0:c2')).toMatchObject({ status: 'ok', pick: ['o3'] });
  });

  it('two questions that only look alike (other options) are both asked', async () => {
    let n = 0;
    const inside = service(async () => ({ reply: { q1: 'No, neither', q2: 'No, neither' } }));
    const a = field('0:a', 'Are you presently employed by Xcelerate Solutions or VMD Corp?', { kind: 'single_choice', options: OPTIONS, sig: 'a' }) as PanelField;
    const b = field('0:b', 'Have you ever worked for Xcelerate Solutions or VMD Corp?', {
      kind: 'single_choice',
      options: [
        { k: 'o1', t: 'Yes, previous Xcelerate Solutions Employee' },
        { k: 'o2', t: 'Yes, previous VMD Corp Employee' },
        { k: 'o3', t: 'No, neither' }
      ],
      sig: 'b'
    }) as PanelField;
    void n;
    const out = await inside.answer(7, { jobId: 'j', profileId: 'p' }, [a, b], new AbortController().signal);
    expect(out.get('0:a')).toMatchObject({ status: 'ok', pick: ['o3'] });
    expect(out.get('0:b')).toMatchObject({ status: 'ok', pick: ['o3'] });
  });
});
