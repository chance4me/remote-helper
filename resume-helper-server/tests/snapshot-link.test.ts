/** V5-118 Auto bid "Before Submit": a saved screenshot page opens from the extension with a short-lived signed link. */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, setupTest, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await setupTest();
});

describe('V5-118 /snapshots/link and /snapshots/view', () => {
  it('your snapshot: a signed link that opens without a session, in a sandbox; others cannot get a link', async () => {
    const me = await makeUser(ctx);
    const html = '<!doctype html><h3>Engineer · Acme</h3><p><b>Right before Submit was pressed</b></p><img src="data:image/jpeg;base64,AAAA">';
    const saved = await ctx.call('POST', '/api/runner/snapshot', { token: me.token, body: { label: 'bid-before-submit', url: 'https://acme.example/apply', html } });
    expect(saved.status).toBe(200);
    const key: string = saved.json.key;
    expect(key).toMatch(/^snapshots\/\d{4}-\d{2}-\d{2}\/bid-before-submit-\d+\.html$/);

    const link = await ctx.call('GET', `/api/snapshots/link?key=${encodeURIComponent(key)}`, { token: me.token });
    expect(link.status).toBe(200);
    expect(link.json.path).toMatch(/^\/api\/snapshots\/view\?key=.+&exp=\d+&sig=/);

    const view = await ctx.call('GET', link.json.path);
    expect(view.status).toBe(200);
    expect(String(view.json)).toContain('Right before Submit was pressed');
    expect(view.headers.get('content-type')).toContain('text/html');
    expect(view.headers.get('content-security-policy')).toContain('sandbox');

    // a changed signature, or another key with this signature: refused
    expect((await ctx.call('GET', link.json.path.replace(/sig=[^&]+/, 'sig=AAAA'))).status).toBe(401);
    const other = await makeUser(ctx);
    expect((await ctx.call('GET', `/api/snapshots/link?key=${encodeURIComponent(key)}`, { token: other.token })).status).toBe(403);
    expect((await ctx.call('GET', `/api/snapshots/link?key=${encodeURIComponent(key)}`)).status).toBe(401);
    expect((await ctx.call('GET', '/api/snapshots/view?key=../../.env.local&exp=9999999999&sig=x')).status).toBe(404);
  });
});
