import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('chrome', { storage: { local: { get: async () => ({}) } } });
const { serverOrigin } = await import('../src/common/dashboard-bridge');

describe('dashboard PDF bridge: only on the server address in Settings', () => {
  it('the server address as an origin (port kept, path dropped)', () => {
    expect(serverOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(serverOrigin('https://resume-helper.example.workers.dev/')).toBe('https://resume-helper.example.workers.dev');
    expect(serverOrigin('https://x.ngrok-free.dev/api')).toBe('https://x.ngrok-free.dev');
  });
  it('no origin for an empty or non-web address', () => {
    expect(serverOrigin('')).toBeNull();
    expect(serverOrigin(undefined)).toBeNull();
    expect(serverOrigin('not a url')).toBeNull();
    expect(serverOrigin('file:///C:/x')).toBeNull();
  });
});
