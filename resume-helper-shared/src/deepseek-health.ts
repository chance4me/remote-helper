/**
 * DeepSeek health of one computer (extension), for the dashboard alert "DeepSeek is broken".
 *
 * Stored as text in `runners.deepseek`:
 *   'ok' | 'unknown'            working / not known yet (no alert)
 *   'need_login' | 'captcha'    DeepSeek waits for a person (alert at once)
 *   'limit'                     DeepSeek says the usage limit is reached (alert at once)
 *   'broken:<ERROR_CODE>'       chats failed BROKEN_AFTER times in a row with a page/answer error
 *
 * A computer that is only offline is never an alert (Chrome closed, PC asleep): only a DeepSeek that broke.
 */
import { errorMessage, isErrorCode } from './errors';

export const BROKEN_AFTER = 2;

/** Errors that mean DeepSeek itself does not work (counted; BROKEN_AFTER in a row = broken). */
const PAGE_ERRORS = new Set<string>([
  'INPUT_NOT_FOUND',
  'INPUT_FAILED',
  'SEND_FAILED',
  'NO_RESPONSE_START',
  'TIMEOUT',
  'TAB_CLOSED',
  'NAVIGATED',
  'PAGE_RELOADED',
  'AGENT_NOT_READY',
  'AGENT_NOT_RESPONDING',
  'EMPTY_ANSWER',
  'NETWORK',
  'SELECTOR_MISSING',
  'SERVER_BUSY'
]);

/** Errors that need a person right away. */
const AT_ONCE: Record<string, string> = { LOGGED_OUT: 'need_login', CAPTCHA: 'captcha', USAGE_LIMIT: 'limit' };

export interface HealthState {
  value: string;
  /** Page errors in a row since the last good answer. */
  fails: number;
}

export type HealthEvent = { kind: 'ok' } | { kind: 'human'; need: 'login' | 'captcha' | null } | { kind: 'error'; code: string };

export const HEALTH_START: HealthState = { value: 'unknown', fails: 0 };

/** The next health after a chat finished, failed, or DeepSeek asked for (or stopped asking for) a person. */
export function nextHealth(prev: HealthState, e: HealthEvent): HealthState {
  if (e.kind === 'ok') return { value: 'ok', fails: 0 };
  if (e.kind === 'human') {
    if (e.need) return { value: e.need === 'login' ? 'need_login' : 'captcha', fails: prev.fails };
    // the person logged in / solved the check: only that alert ends (a broken page stays broken)
    return prev.value === 'need_login' || prev.value === 'captcha' ? { value: 'ok', fails: 0 } : prev;
  }
  if (AT_ONCE[e.code]) return { value: AT_ONCE[e.code]!, fails: prev.fails };
  if (!PAGE_ERRORS.has(e.code)) return prev; // stopped by the user, prompt refused, job site / internet problem, …
  const fails = prev.fails + 1;
  return { value: fails >= BROKEN_AFTER ? `broken:${e.code}` : prev.value, fails };
}

/** The dashboard text of a stored value, or null when it is no alert. */
export function healthProblem(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value === 'need_login') return 'DeepSeek is logged out: log in inside the DeepSeek window.';
  if (value === 'captcha') return 'DeepSeek shows a human check (captcha): solve it inside the DeepSeek window.';
  if (value === 'limit') return 'DeepSeek says the usage limit is reached.';
  if (value.startsWith('broken:')) {
    const code = value.slice('broken:'.length);
    const why = isErrorCode(code) ? errorMessage(code) : code;
    return `DeepSeek stopped working (${BROKEN_AFTER}+ failures in a row): ${why}`;
  }
  return null;
}

/** Short label for a stored value (Runners page). */
export function healthLabel(value: string | null | undefined): string {
  if (!value || value === 'unknown') return 'unknown';
  if (value === 'ok') return 'ok';
  if (value === 'need_login') return 'logged out';
  if (value === 'captcha') return 'human check';
  if (value === 'limit') return 'usage limit';
  if (value.startsWith('broken:')) return 'broken';
  return value;
}
