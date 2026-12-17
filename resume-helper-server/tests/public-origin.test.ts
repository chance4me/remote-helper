/** V5-90 file links name the address the caller used (ngrok / a tunnel), never "localhost". */
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { publicOrigin } from '../src/server/http';

const app = new Hono().get('/o', (c) => c.text(publicOrigin(c)));
const ask = async (headers: Record<string, string>) => (await Promise.resolve(app.request('http://localhost:3000/o', { headers }))).text();

afterEach(() => {
  delete process.env.PUBLIC_URL;
});

describe('publicOrigin', () => {
  it('behind ngrok: the forwarded host and https', async () => {
    expect(await ask({ host: 'localhost:3000', 'x-forwarded-host': 'selection-stalling-disregard.ngrok-free.dev', 'x-forwarded-proto': 'https' })).toBe(
      'https://selection-stalling-disregard.ngrok-free.dev'
    );
  });
  it('no tunnel: the Host the caller used (a LAN address works too)', async () => {
    expect(await ask({ host: '192.168.1.20:3000' })).toBe('http://192.168.1.20:3000');
  });
  it('PUBLIC_URL wins when set', async () => {
    process.env.PUBLIC_URL = 'https://bid.example.com/';
    expect(await ask({ host: 'localhost:3000' })).toBe('https://bid.example.com');
  });
});
