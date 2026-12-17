/**
 * ONE DeepSeek answer at a time in this browser.
 * The resume runner and the apply chat (autofill questions, cover letters) use separate DeepSeek tabs of
 * the same account. Generating in both at once gave EMPTY answers: DeepSeek does not render (or refuses)
 * a second answer while one is streaming, and a background tab is not painted. So every chat round
 * (and every PDF print, which opens a tab in the DeepSeek window) waits for this lock, and the tab that
 * generates is made the active tab of its window first.
 */
import { AppError } from 'resume-helper-shared';

let chain: Promise<unknown> = Promise.resolve();
let holder: string | null = null;
let waiting = 0;
/** Calls queued or running, and the label of the newest one (who a new call waits behind). */
let pending = 0;
let lastLabel = '';

export function deepseekHolder(): { holder: string | null; waiting: number } {
  return { holder, waiting };
}

/**
 * Run `fn` when DeepSeek is free (first come, first served).
 * `onWait` is told who is using it while this call waits. An abort while waiting rejects at once.
 */
export function withDeepSeek<T>(label: string, fn: () => Promise<T>, opts: { signal?: AbortSignal; onWait?: (holder: string) => void } = {}): Promise<T> {
  const prev = chain;
  waiting++;
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  chain = prev.then(() => mine);
  if (pending > 0) opts.onWait?.(holder ?? lastLabel);
  pending++;
  lastLabel = label;
  const done = () => {
    pending--;
  };
  return new Promise<T>((resolve, reject) => {
    let started = false;
    const onAbort = () => {
      if (started) return;
      waiting--;
      done();
      // keep the order: our turn passes straight on
      void prev.then(() => release());
      reject(new AppError('ABORTED'));
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.signal?.aborted) return onAbort();
    void prev.then(async () => {
      if (opts.signal?.aborted) return;
      started = true;
      opts.signal?.removeEventListener('abort', onAbort);
      waiting--;
      holder = label;
      try {
        resolve(await fn());
      } catch (e) {
        reject(e);
      } finally {
        holder = null;
        done();
        release();
      }
    });
  });
}

/** Make the DeepSeek tab the visible tab of its window (background tabs are not painted). */
export async function bringToFront(tabId: number): Promise<void> {
  await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 300));
}
