/**
 * DeepSeek health of a computer (src/deepseek-health.ts): when the dashboard says "DeepSeek is broken".
 */
import { describe, expect, it } from 'vitest';
import { HEALTH_START, healthLabel, healthProblem, nextHealth, type HealthEvent, type HealthState } from '../src';

const run = (events: HealthEvent[], from: HealthState = HEALTH_START) => events.reduce(nextHealth, from);
const err = (code: string): HealthEvent => ({ kind: 'error', code });

describe('nextHealth', () => {
  it('logged out, captcha and usage limit are an alert at once', () => {
    expect(run([{ kind: 'human', need: 'login' }]).value).toBe('need_login');
    expect(run([{ kind: 'human', need: 'captcha' }]).value).toBe('captcha');
    expect(run([err('LOGGED_OUT')]).value).toBe('need_login');
    expect(run([err('USAGE_LIMIT')]).value).toBe('limit');
  });

  it('a page error is broken only the 2nd time in a row', () => {
    expect(run([err('TIMEOUT')]).value).toBe('unknown');
    expect(run([{ kind: 'ok' }, err('TIMEOUT')]).value).toBe('ok');
    expect(run([err('TIMEOUT'), err('INPUT_NOT_FOUND')]).value).toBe('broken:INPUT_NOT_FOUND');
    expect(run([err('TIMEOUT'), { kind: 'ok' }, err('TIMEOUT')]).value).toBe('ok');
  });

  it('a good answer ends every alert', () => {
    expect(run([err('NETWORK'), err('NETWORK'), { kind: 'ok' }])).toEqual({ value: 'ok', fails: 0 });
    expect(run([err('USAGE_LIMIT'), { kind: 'ok' }]).value).toBe('ok');
  });

  it('logging in ends only the login alert, not a broken page', () => {
    expect(run([{ kind: 'human', need: 'login' }, { kind: 'human', need: null }]).value).toBe('ok');
    expect(run([err('TIMEOUT'), err('TIMEOUT'), { kind: 'human', need: null }]).value).toBe('broken:TIMEOUT');
  });

  it('not DeepSeek problems change nothing (stopped, refused prompt, internet / job site, server)', () => {
    for (const code of ['ABORTED', 'CONTENT_FILTERED', 'CONNECTION_FAILED', 'SITE_DOWN', 'SERVER_OFFLINE', 'CONFLICT']) {
      expect(run([err('TIMEOUT'), err(code), err(code)])).toEqual({ value: 'unknown', fails: 1 });
    }
  });
});

describe('healthProblem / healthLabel', () => {
  it('only problems are alerts', () => {
    expect(healthProblem('ok')).toBeNull();
    expect(healthProblem('unknown')).toBeNull();
    expect(healthProblem(null)).toBeNull();
    expect(healthProblem('need_login')).toMatch(/logged out/);
    expect(healthProblem('captcha')).toMatch(/human check/);
    expect(healthProblem('limit')).toMatch(/usage limit/);
    expect(healthProblem('broken:AGENT_NOT_RESPONDING')).toMatch(/stopped working.*stopped responding/);
    expect(healthProblem('broken:SOMETHING_NEW')).toMatch(/SOMETHING_NEW/);
  });

  it('labels', () => {
    expect(healthLabel('broken:TIMEOUT')).toBe('broken');
    expect(healthLabel('need_login')).toBe('logged out');
    expect(healthLabel('ok')).toBe('ok');
  });
});
