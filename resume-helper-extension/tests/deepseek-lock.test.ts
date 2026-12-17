import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('chrome', { tabs: { update: vi.fn(async () => ({})) }, storage: { local: { get: vi.fn(async () => ({})) }, session: { get: vi.fn(async () => ({})) } } });

describe('V41-01 one DeepSeek answer at a time (resume runner + apply chat)', () => {
  it('calls never overlap, run in order; a waiting call hears who is busy; abort while waiting lets the next go', async () => {
    const { withDeepSeek } = await import('../src/deepseek/lock');
    const order: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const job = (name: string, ms: number) => async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      order.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end ${name}`);
      running--;
      return name;
    };
    const heard: string[] = [];
    const ctrl = new AbortController();
    const a = withDeepSeek('resume: A', job('A', 40));
    const b = withDeepSeek('autofill', job('B', 10), { onWait: (h) => heard.push(h) });
    const c = withDeepSeek('cancelled', job('C', 10), { signal: ctrl.signal });
    const d = withDeepSeek('printing', job('D', 5));
    ctrl.abort();
    await expect(c).rejects.toMatchObject({ code: 'ABORTED' });
    expect(await Promise.all([a, b, d])).toEqual(['A', 'B', 'D']);
    expect(maxRunning).toBe(1);
    expect(order).toEqual(['start A', 'end A', 'start B', 'end B', 'start D', 'end D']);
    expect(heard).toEqual(['resume: A']);
  });

  it('an error frees the lock', async () => {
    const { withDeepSeek } = await import('../src/deepseek/lock');
    await expect(withDeepSeek('x', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await withDeepSeek('y', async () => 'ok')).toBe('ok');
  });
});

describe('V41-02 links are never made up', () => {
  it('a link answer must be in the profile or resume', async () => {
    const { knownLink } = await import('../src/autofill/service');
    const ctx = { profile: { fields: { linkedin: 'https://www.linkedin.com/in/brian-rogers/' } }, resume: { json: { links: ['github.com/brianr'] } } };
    expect(knownLink(ctx, 'linkedin.com/in/brian-rogers')).toBe(true);
    expect(knownLink(ctx, 'https://github.com/brianr')).toBe(true);
    expect(knownLink(ctx, 'https://twitter.com/brian')).toBe(false);
    expect(knownLink(ctx, 'https://linkedin.com/brian')).toBe(false);
  });
});
