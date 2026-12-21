/**
 * This computer's DeepSeek health, sent to the server when it changes, so the dashboard can say
 * "DeepSeek is broken" (pop-up + sound) and the user goes to fix it. The rules are in the shared
 * deepseek-health.ts: logged out / captcha / usage limit at once, page errors after 2 in a row,
 * a good answer clears it. Every DeepSeek chat reports here: resume tasks, autofill and Auto bid.
 */
import { HEALTH_START, nextHealth, type HealthEvent, type HealthState } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import { getRunnerId, getSettings } from '../common/settings';

const RETRY_MS = 60_000;

let state: HealthState = HEALTH_START;
/** The value the server has (null = not sent since the extension started). */
let sent: string | null = null;
let sending = false;
let retry: ReturnType<typeof setTimeout> | null = null;

/** A DeepSeek chat answered, failed, or DeepSeek asked for (or no longer needs) a person. */
export function noteDeepseek(e: HealthEvent): void {
  state = nextHealth(state, e);
  void report();
}

/** The current value ('ok', 'need_login', 'broken:TIMEOUT', …). */
export function deepseekHealth(): string {
  return state.value;
}

/** Sends the current value when the server does not have it yet; a failed send is tried again in a minute. */
async function report(): Promise<void> {
  if (sending) return; // the running send checks the value again when it ends
  const value = state.value;
  if (value === 'unknown' || value === sent) return;
  if (retry) {
    clearTimeout(retry);
    retry = null;
  }
  sending = true;
  try {
    const s = await getSettings();
    if (!s.token) return;
    await apiCall('/runner/deepseek', { body: { runnerId: await getRunnerId(), deepseek: value }, timeoutMs: 20_000 });
    sent = value;
  } catch {
    retry = setTimeout(() => {
      retry = null;
      void report();
    }, RETRY_MS);
  } finally {
    sending = false;
  }
  if (state.value !== sent && !retry) void report();
}

/** Tests only. */
export function resetDeepseekHealth(): void {
  state = HEALTH_START;
  sent = null;
  sending = false;
  if (retry) clearTimeout(retry);
  retry = null;
}
