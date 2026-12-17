/**
 * T8 — DeepSeek driver logic, with a simulated DeepSeek page and a virtual clock
 * (a 6-minute timeout test runs in milliseconds).
 */
import { describe, expect, it } from 'vitest';
import { AppError } from 'resume-helper-shared';
import type { PageState } from '../src/deepseek/dom';
import { runChat, type ChatOptions, type Clock } from '../src/deepseek/machine';
import type { Agent } from '../src/deepseek/protocol';

class FakeClock implements Clock {
  t = 0;
  now() {
    return this.t;
  }
  async sleep(ms: number) {
    this.t += ms;
  }
}

interface Phase {
  /** elapsed ms since the message was sent */
  at: number;
  text?: string;
  generating?: boolean;
  continueVisible?: boolean;
  busy?: boolean;
  limit?: boolean;
  refusal?: boolean;
  networkError?: boolean;
}

interface FakeOptions {
  /** state before sending, by absolute time */
  before?: (now: number) => Partial<PageState>;
  /** answer timeline after sending */
  timeline?: Phase[];
  fill?: 'ok' | 'fail' | 'notfound';
  /** which action really sends the message */
  sendsWith?: 'click' | 'enter' | 'nothing';
  existingAnswers?: number;
  throwAt?: { elapsed: number; code: ConstructorParameters<typeof AppError>[0] };
}

class FakeDeepSeek implements Agent {
  calls: string[] = [];
  sentAt: number | null = null;
  continuesClicked = 0;
  stopClicked = 0;
  modesSet = 0;
  input = '';
  constructor(private clock: FakeClock, private o: FakeOptions = {}) {}

  private phase(): Phase | null {
    if (this.sentAt === null || !this.o.timeline) return null;
    const elapsed = this.clock.now() - this.sentAt;
    let current: Phase | null = null;
    for (const p of this.o.timeline) if (p.at <= elapsed) current = p;
    return current;
  }

  async inspect(baseline: number): Promise<PageState> {
    this.calls.push('inspect');
    if (this.o.throwAt && this.sentAt !== null && this.clock.now() - this.sentAt >= this.o.throwAt.elapsed) {
      throw new AppError(this.o.throwAt.code);
    }
    const p = this.phase();
    const existing = this.o.existingAnswers ?? 0;
    const text = p?.text ?? '';
    const answers = existing + (p && (p.text || p.generating) ? 1 : 0);
    const before = this.o.before?.(this.clock.now()) ?? {};
    const visibleText = baseline <= existing ? text : '';
    return {
      url: 'https://chat.deepseek.com/',
      loggedOut: false,
      captcha: false,
      inputFound: true,
      inputLength: this.sentAt === null ? this.input.length : 0,
      sendFound: true,
      sendEnabled: this.input.length > 0,
      stopFound: !!p?.generating,
      generating: !!p?.generating,
      assistantCount: answers,
      lastLength: visibleText.length,
      lastHash: `${visibleText.length}:${visibleText.slice(-10)}`,
      lastPreview: visibleText.slice(0, 80),
      continueVisible: !!p?.continueVisible,
      busy: !!p?.busy,
      limit: !!p?.limit,
      networkError: !!p?.networkError,
      refusal: !!p?.refusal,
      modes: { thinking: false, search: false },
      ...before
    };
  }
  async setModes() {
    this.modesSet += 1;
    return { thinking: false, search: false, changed: [], unknown: [] };
  }
  async fillInput(text: string) {
    if (this.o.fill === 'fail') return { ok: false, length: 3, reason: 'INPUT_FAILED' };
    if (this.o.fill === 'notfound') return { ok: false, length: 0, reason: 'INPUT_NOT_FOUND' };
    this.input = text;
    return { ok: true, length: text.length };
  }
  async clickSend() {
    this.calls.push('clickSend');
    if ((this.o.sendsWith ?? 'click') === 'click') this.sentAt = this.clock.now();
    return { clicked: true };
  }
  async pressEnter() {
    this.calls.push('pressEnter');
    if (this.o.sendsWith === 'enter' && this.sentAt === null) this.sentAt = this.clock.now();
  }
  async clickStop() {
    this.stopClicked += 1;
    return true;
  }
  async clickContinue() {
    this.continuesClicked += 1;
    // the timeline handles the continued text
    return true;
  }
  async readAnswer() {
    const p = this.phase();
    return { text: p?.text ?? '', codeBlocks: [] };
  }
}

const base = (o: Partial<ChatOptions> = {}): ChatOptions => ({
  prompt: 'P'.repeat(1000),
  sameChat: false,
  timeoutMs: 6 * 60_000,
  modes: { thinking: false, search: false },
  ...o
});

/** text that grows from `from` ms to `to` ms after sending, then stops */
function stream(from: number, to: number, full: string, step = 1000): Phase[] {
  const phases: Phase[] = [{ at: 0, generating: false }];
  const n = Math.max(1, Math.floor((to - from) / step));
  for (let i = 0; i <= n; i += 1) {
    const at = from + i * step;
    phases.push({ at, text: full.slice(0, Math.ceil(((i + 1) / (n + 1)) * full.length)), generating: true });
  }
  phases.push({ at: to + 1, text: full, generating: false });
  return phases;
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code });
}

const FULL = '```json\n{"resume": {"contact": {"name": "A"}}}\n```';

describe('runChat happy paths', () => {
  it('T8-01 normal answer: returns the full text when streaming stops', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: stream(2000, 20000, FULL) });
    const steps: string[] = [];
    const r = await runChat(agent, base({ onStep: (s) => steps.push(s) }), clock);
    expect(r.text).toBe(FULL);
    expect(r.durationMs).toBeGreaterThanOrEqual(20000);
    expect(steps).toEqual(expect.arrayContaining(['check_page', 'set_modes', 'input', 'send', 'wait_start', 'streaming', 'read', 'done']));
    expect(agent.modesSet).toBe(1);
  });

  it('T8-14 a 5 s pause while still generating is not treated as done', async () => {
    const clock = new FakeClock();
    const half = FULL.slice(0, 20);
    const timeline: Phase[] = [
      { at: 0 },
      { at: 2000, text: half, generating: true },
      { at: 9000, text: FULL, generating: true }, // 7 s without new text, still generating
      { at: 10000, text: FULL, generating: false }
    ];
    const r = await runChat(new FakeDeepSeek(clock, { timeline }), base(), clock);
    expect(r.text).toBe(FULL);
  });

  it('T8-16 clicks Continue when the answer is cut off', async () => {
    const clock = new FakeClock();
    const timeline: Phase[] = [
      { at: 0 },
      { at: 2000, text: FULL.slice(0, 20), generating: true },
      { at: 6000, text: FULL.slice(0, 20), generating: false, continueVisible: true },
      { at: 8000, text: FULL, generating: true },
      { at: 12000, text: FULL, generating: false }
    ];
    const agent = new FakeDeepSeek(clock, { timeline });
    const r = await runChat(agent, base(), clock);
    expect(agent.continuesClicked).toBe(1);
    expect(r.continues).toBe(1);
    expect(r.text).toBe(FULL);
  });

  it('stuck stop button: finishes when the text is stable for 30 s, with a warning', async () => {
    const clock = new FakeClock();
    const timeline: Phase[] = [{ at: 0 }, { at: 2000, text: FULL, generating: true }];
    const warnings: string[] = [];
    const r = await runChat(new FakeDeepSeek(clock, { timeline }), base({ onStep: (s, m) => s === 'warning' && warnings.push(m) }), clock);
    expect(r.text).toBe(FULL);
    expect(warnings.join(' ')).toContain('stop button');
  });

  it('send button does nothing -> Enter is tried and works', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: stream(1000, 5000, FULL), sendsWith: 'enter' });
    const steps: string[] = [];
    await runChat(agent, base({ onStep: (_s, m) => steps.push(m) }), clock);
    expect(agent.calls).toContain('pressEnter');
    expect(steps.join(' ')).toContain('trying Enter');
  });

  it('fix round in the same chat: modes untouched, only the new answer is read', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: stream(1000, 4000, FULL), existingAnswers: 1 });
    const r = await runChat(agent, base({ sameChat: true }), clock);
    expect(agent.modesSet).toBe(0);
    expect(r.text).toBe(FULL);
  });
});

describe('runChat waiting for the user', () => {
  it('T8-08 logged out for 40 s, then logged in -> continues', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, {
      before: (now) => (now < 40_000 ? { loggedOut: true, inputFound: false } : {}),
      timeline: stream(1000, 4000, FULL)
    });
    const human: Array<string | null> = [];
    const r = await runChat(agent, base({ onNeedHuman: (k) => human.push(k) }), clock);
    expect(human).toEqual(['login', null]);
    expect(r.text).toBe(FULL);
  });

  it('T8-09 logged out longer than the wait -> LOGGED_OUT', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { before: () => ({ loggedOut: true, inputFound: false }) });
    await expectCode(runChat(agent, base({ timings: { loginWaitMs: 5000 } }), clock), 'LOGGED_OUT');
  });

  it('human check -> CAPTCHA after the wait', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { before: () => ({ captcha: true }) });
    await expectCode(runChat(agent, base({ timings: { loginWaitMs: 3000 } }), clock), 'CAPTCHA');
  });
});

describe('runChat errors (each ends with a clear code, never hangs)', () => {
  it('T8-10/11 "server busy" before the answer -> SERVER_BUSY', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: [{ at: 0 }, { at: 1000, busy: true }] });
    await expectCode(runChat(agent, base(), clock), 'SERVER_BUSY');
  });

  it('T8-13 answer never starts -> NO_RESPONSE_START', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: [{ at: 0 }] });
    await expectCode(runChat(agent, base({ timings: { noStartMs: 5000 } }), clock), 'NO_RESPONSE_START');
  });

  it('T8-15 answer longer than the limit -> TIMEOUT and DeepSeek is stopped', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: stream(1000, 10 * 60_000, FULL.repeat(50), 5000) });
    await expectCode(runChat(agent, base(), clock), 'TIMEOUT');
    expect(agent.stopClicked).toBe(1);
  });

  it('T8-25 refusal -> CONTENT_FILTERED', async () => {
    const clock = new FakeClock();
    const timeline: Phase[] = [{ at: 0 }, { at: 1000, text: 'Sorry, that is beyond my current scope.', generating: true }, { at: 3000, text: 'Sorry, that is beyond my current scope.', refusal: true }];
    await expectCode(runChat(new FakeDeepSeek(clock, { timeline }), base(), clock), 'CONTENT_FILTERED');
  });

  it('usage limit -> USAGE_LIMIT', async () => {
    const clock = new FakeClock();
    await expectCode(runChat(new FakeDeepSeek(clock, { timeline: [{ at: 0 }, { at: 500, limit: true }] }), base(), clock), 'USAGE_LIMIT');
  });

  it('T8-26 network error -> NETWORK', async () => {
    const clock = new FakeClock();
    const timeline: Phase[] = [{ at: 0 }, { at: 1000, text: 'abc', generating: true }, { at: 3000, text: 'abc', networkError: true }];
    await expectCode(runChat(new FakeDeepSeek(clock, { timeline }), base(), clock), 'NETWORK');
  });

  it('message never sent (click and Enter both fail) -> SEND_FAILED', async () => {
    const clock = new FakeClock();
    await expectCode(runChat(new FakeDeepSeek(clock, { sendsWith: 'nothing', timeline: [{ at: 0 }] }), base(), clock), 'SEND_FAILED');
  });

  it('prompt could not be typed -> INPUT_FAILED', async () => {
    const clock = new FakeClock();
    await expectCode(runChat(new FakeDeepSeek(clock, { fill: 'fail' }), base(), clock), 'INPUT_FAILED');
  });

  it('T8-27 chat box missing (page changed) -> SELECTOR_MISSING', async () => {
    const clock = new FakeClock();
    await expectCode(runChat(new FakeDeepSeek(clock, { before: () => ({ inputFound: false }) }), base(), clock), 'SELECTOR_MISSING');
  });

  it('T8-17 tab closed in the middle -> TAB_CLOSED right away', async () => {
    const clock = new FakeClock();
    const agent = new FakeDeepSeek(clock, { timeline: stream(1000, 60_000, FULL), throwAt: { elapsed: 5000, code: 'TAB_CLOSED' } });
    await expectCode(runChat(agent, base(), clock), 'TAB_CLOSED');
    expect(clock.now()).toBeLessThan(10_000);
  });

  it('T8-19 Stop clicked by the user -> ABORTED and DeepSeek stopped', async () => {
    const clock = new FakeClock();
    const ctrl = new AbortController();
    const agent = new FakeDeepSeek(clock, { timeline: stream(1000, 60_000, FULL) });
    const p = runChat(agent, base({ signal: ctrl.signal, onStep: (s) => s === 'streaming' && ctrl.abort() }), clock);
    await expectCode(p, 'ABORTED');
    expect(agent.stopClicked).toBe(1);
  });

  it('empty answer that never grows -> EMPTY_ANSWER', async () => {
    const clock = new FakeClock();
    const timeline: Phase[] = [{ at: 0 }, { at: 1000, generating: true }, { at: 2000, generating: false }];
    await expectCode(runChat(new FakeDeepSeek(clock, { timeline }), base(), clock), 'EMPTY_ANSWER');
  });
});
