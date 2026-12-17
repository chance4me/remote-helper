/**
 * DeepSeek chat state machine.
 *
 *   CHECK_PAGE -> SET_MODES -> INPUT -> SEND -> WAIT_START -> STREAMING (-> CONTINUE)* -> READ -> DONE
 *   any step   -> AppError(code)
 *
 * It runs in the extension background. Every tick it asks the page for its state (agent.inspect)
 * instead of using timers inside the page, because Chrome slows timers in hidden windows.
 * Clock and agent are injected, so every scenario can be tested without a browser.
 */
import { AppError } from 'resume-helper-shared';
import { DEFAULT_TIMINGS, type Timings } from './config';
import type { PageState } from './dom';
import type { Agent } from './protocol';

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

export type Step = 'check_page' | 'need_login' | 'need_captcha' | 'set_modes' | 'input' | 'send' | 'wait_start' | 'streaming' | 'continue' | 'read' | 'done' | 'warning';

export interface ChatOptions {
  prompt: string;
  /** true = fix round in the same chat (modes are not touched). */
  sameChat: boolean;
  /** Total time allowed from send to a finished answer. */
  timeoutMs: number;
  modes: { thinking: boolean; search: boolean };
  signal?: AbortSignal;
  timings?: Partial<Timings>;
  onStep?: (step: Step, message: string) => void;
  /** Called when a human must act in the DeepSeek window (null = resolved). */
  onNeedHuman?: (kind: 'login' | 'captcha' | null) => void;
}

export interface ChatResult {
  text: string;
  codeBlocks: string[];
  durationMs: number;
  continues: number;
}

export async function runChat(agent: Agent, opts: ChatOptions, clock: Clock = realClock): Promise<ChatResult> {
  const t: Timings = { ...DEFAULT_TIMINGS, ...(opts.timings ?? {}) };
  const step = (s: Step, message = '') => opts.onStep?.(s, message);

  const checkAbort = async () => {
    if (opts.signal?.aborted) {
      await agent.clickStop().catch(() => false);
      throw new AppError('ABORTED');
    }
  };

  // ------------------------------------------------------------ CHECK_PAGE
  step('check_page', 'Checking the DeepSeek page');
  let pageSince = clock.now();
  let humanSince: number | null = null;
  let humanKind: 'login' | 'captcha' | null = null;
  for (;;) {
    await checkAbort();
    const s = await agent.inspect(0);
    if (s.loggedOut || s.captcha) {
      const kind = s.captcha ? 'captcha' : 'login';
      if (humanKind !== kind) {
        humanKind = kind;
        humanSince ??= clock.now();
        opts.onNeedHuman?.(kind);
        step(kind === 'login' ? 'need_login' : 'need_captcha', kind === 'login' ? 'DeepSeek is logged out: log in inside the DeepSeek window.' : 'DeepSeek shows a human check: solve it inside the DeepSeek window.');
      }
      if (clock.now() - humanSince! > t.loginWaitMs) throw new AppError(kind === 'login' ? 'LOGGED_OUT' : 'CAPTCHA');
      await clock.sleep(t.tickMs);
      continue;
    }
    if (humanKind !== null) {
      humanKind = null;
      humanSince = null;
      opts.onNeedHuman?.(null);
      pageSince = clock.now();
    }
    if (s.limit) throw new AppError('USAGE_LIMIT');
    if (s.inputFound) break;
    if (clock.now() - pageSince > t.pageReadyMs) {
      throw new AppError('SELECTOR_MISSING', 'The DeepSeek chat box was not found (the page changed or did not load).');
    }
    await clock.sleep(t.tickMs);
  }

  // ------------------------------------------------------------ SET_MODES
  if (!opts.sameChat) {
    step('set_modes', `DeepThink ${opts.modes.thinking ? 'on' : 'off'}, Search ${opts.modes.search ? 'on' : 'off'}`);
    try {
      const m = await agent.setModes(opts.modes);
      if (m.changed.length) step('set_modes', `Changed: ${m.changed.join(', ')}`);
      if (m.unknown.length) step('warning', `Could not read the state of: ${m.unknown.join(', ')} (left as is)`);
    } catch (err) {
      step('warning', `Mode toggles: ${(err as Error).message}`);
    }
  }

  // remember the answers already on the page (old messages may still load / re-render)
  const marked = agent.mark ? await agent.mark().catch(() => null) : null;
  const baseline = marked ?? (await agent.inspect(0)).assistantCount;

  // ------------------------------------------------------------ INPUT
  await checkAbort();
  step('input', `Typing the prompt (${opts.prompt.length} characters)`);
  const fill = await agent.fillInput(opts.prompt);
  if (!fill.ok) {
    throw new AppError(fill.reason === 'INPUT_NOT_FOUND' ? 'INPUT_NOT_FOUND' : 'INPUT_FAILED', `The chat box has ${fill.length} of ${opts.prompt.length} characters.`);
  }

  // ------------------------------------------------------------ SEND
  step('send', 'Sending');
  {
    // Give the page a moment to enable the send button after the text changed.
    const until = clock.now() + 3000;
    while (clock.now() < until) {
      const s = await agent.inspect(baseline);
      if (s.sendEnabled) break;
      await clock.sleep(Math.min(t.tickMs, 300));
    }
  }
  const clicked = await agent.clickSend();
  let enterTried = false;
  if (!clicked.clicked) {
    await agent.pressEnter();
    enterTried = true;
  }
  const sentAt = clock.now();
  let confirmFrom = sentAt;
  for (;;) {
    await checkAbort();
    const s = await agent.inspect(baseline);
    if (s.inputLength === 0 || s.generating || s.assistantCount > baseline) break;
    if (s.busy) throw new AppError('SERVER_BUSY');
    if (clock.now() - confirmFrom > t.sendConfirmMs) {
      if (!enterTried) {
        step('send', 'Send button did not work, trying Enter');
        await agent.pressEnter();
        enterTried = true;
        confirmFrom = clock.now();
      } else {
        throw new AppError('SEND_FAILED', clicked.reason ? `Send: ${clicked.reason}.` : undefined);
      }
    }
    await clock.sleep(Math.min(t.tickMs, 500));
  }

  // ------------------------------------------------------------ WAIT_START
  step('wait_start', 'Waiting for DeepSeek to start answering');
  for (;;) {
    await checkAbort();
    const s = await agent.inspect(baseline);
    if (s.busy) throw new AppError('SERVER_BUSY');
    if (s.limit) throw new AppError('USAGE_LIMIT');
    if (s.loggedOut) throw new AppError('LOGGED_OUT');
    if (s.generating || ((marked !== null || s.assistantCount > baseline) && s.lastLength > 0)) break;
    if (s.networkError) throw new AppError('NETWORK');
    if (clock.now() - sentAt > t.noStartMs) throw new AppError('NO_RESPONSE_START');
    await clock.sleep(t.tickMs);
  }

  // ------------------------------------------------------------ STREAMING / SETTLE
  step('streaming', 'DeepSeek is answering');
  let lastHash = '';
  let lastChange = clock.now();
  let lastReport = 0;
  let continues = 0;
  let continueReadyAt = 0;
  let s: PageState;
  for (;;) {
    await checkAbort();
    if (clock.now() - sentAt > opts.timeoutMs) {
      await agent.clickStop().catch(() => false);
      throw new AppError('TIMEOUT', `No complete answer after ${Math.round(opts.timeoutMs / 1000)} seconds.`);
    }
    s = await agent.inspect(baseline);
    if (s.lastHash !== lastHash) {
      lastHash = s.lastHash;
      lastChange = clock.now();
    }
    if (!s.generating) {
      if (s.continueVisible && continues < t.maxContinues) {
        // Never call the answer finished while DeepSeek offers "Continue".
        // After a click, give the page up to 10 s to start again before clicking once more.
        if (clock.now() >= continueReadyAt) {
          continues += 1;
          continueReadyAt = clock.now() + 10_000;
          step('continue', `Answer was cut off: clicking Continue (${continues}/${t.maxContinues})`);
          await agent.clickContinue();
          lastChange = clock.now();
        }
        await clock.sleep(t.tickMs);
        continue;
      }
      if (s.limit) throw new AppError('USAGE_LIMIT');
      if (s.busy && s.lastLength < 400) throw new AppError('SERVER_BUSY');
      if (s.refusal) throw new AppError('CONTENT_FILTERED');
      if (s.networkError) throw new AppError('NETWORK');
      if (s.loggedOut) throw new AppError('LOGGED_OUT');
    }
    const stableFor = clock.now() - lastChange;
    if (s.lastLength > 0) {
      if (!s.generating && stableFor >= t.stableMs) break;
      if (s.generating && stableFor >= t.stuckDoneMs) {
        step('warning', 'The stop button stayed visible but the answer stopped changing; treating it as finished.');
        break;
      }
    } else if (!s.generating && stableFor >= t.stuckDoneMs) {
      throw new AppError('EMPTY_ANSWER');
    }
    if (clock.now() - lastReport >= 5000) {
      lastReport = clock.now();
      step('streaming', `${s.lastLength} characters so far`);
    }
    await clock.sleep(t.tickMs);
  }

  // ------------------------------------------------------------ READ
  step('read', 'Reading the answer');
  const answer = await agent.readAnswer(baseline);
  if (!answer.text.trim() && !answer.codeBlocks.length) throw new AppError('EMPTY_ANSWER');
  const durationMs = clock.now() - sentAt;
  step('done', `Answer: ${answer.text.length} characters in ${Math.round(durationMs / 1000)} s`);
  return { text: answer.text, codeBlocks: answer.codeBlocks, durationMs, continues };
}
