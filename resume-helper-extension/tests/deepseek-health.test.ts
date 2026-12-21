/**
 * src/deepseek/health.ts: the extension tells the server when this computer's DeepSeek breaks or works again
 * (dashboard alert). Only changes are sent; a failed send is tried again a minute later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/common/api', () => ({ apiCall: vi.fn() }));
vi.mock('../src/common/settings', () => ({ getSettings: vi.fn(), getRunnerId: vi.fn() }));

import { apiCall } from '../src/common/api';
import { getRunnerId, getSettings } from '../src/common/settings';
import { deepseekHealth, noteDeepseek, resetDeepseekHealth } from '../src/deepseek/health';

const api = vi.mocked(apiCall);
const flush = () => new Promise((r) => setTimeout(r, 0));
const sentValues = () => api.mock.calls.map((c) => (c[1] as { body: { deepseek: string } }).body.deepseek);

beforeEach(() => {
  resetDeepseekHealth();
  api.mockReset().mockResolvedValue({ ok: true });
  vi.mocked(getSettings).mockResolvedValue({ token: 't' } as never);
  vi.mocked(getRunnerId).mockResolvedValue('11111111-1111-4111-8111-111111111111');
});

afterEach(() => vi.useRealTimers());

describe('DeepSeek health report', () => {
  it('sends a problem at once, a page error only the 2nd time, and "ok" when it works again', async () => {
    noteDeepseek({ kind: 'error', code: 'TIMEOUT' });
    await flush();
    expect(api).not.toHaveBeenCalled(); // 1 failure: not broken yet ('unknown' is never sent)

    noteDeepseek({ kind: 'error', code: 'TIMEOUT' });
    await flush();
    expect(sentValues()).toEqual(['broken:TIMEOUT']);
    expect(api.mock.calls[0]![0]).toBe('/runner/deepseek');

    noteDeepseek({ kind: 'error', code: 'TIMEOUT' });
    await flush();
    expect(sentValues()).toEqual(['broken:TIMEOUT']); // same value: not sent again

    noteDeepseek({ kind: 'ok' });
    noteDeepseek({ kind: 'human', need: 'login' });
    await flush();
    await flush();
    expect(sentValues()).toEqual(['broken:TIMEOUT', 'ok', 'need_login']);
    expect(deepseekHealth()).toBe('need_login');
  });

  it('a failed send is tried again a minute later', async () => {
    vi.useFakeTimers();
    api.mockRejectedValueOnce(new Error('offline'));
    noteDeepseek({ kind: 'error', code: 'USAGE_LIMIT' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sentValues()).toEqual(['limit']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sentValues()).toEqual(['limit', 'limit']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sentValues()).toEqual(['limit', 'limit']); // sent: no more tries
  });

  it('logged out of the extension: nothing is sent', async () => {
    vi.mocked(getSettings).mockResolvedValue({ token: null } as never);
    noteDeepseek({ kind: 'human', need: 'captcha' });
    await flush();
    expect(api).not.toHaveBeenCalled();
  });
});
