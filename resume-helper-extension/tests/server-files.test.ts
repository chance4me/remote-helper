/**
 * V5-90 files from the server on another computer (ngrok / a tunnel): downloaded from the server address in
 * Settings with the login token (never from a "localhost" link), ngrok's warning page is never taken for the file,
 * and upload menus / autofill boxes are told apart from the real upload.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isAutofillUpload, isUploadButton, uploadPurpose } from '../src/autofill/rules';

let store: Record<string, unknown> = {};
const calls: Array<{ url: string; headers: Record<string, string> }> = [];
let answer: () => Response = () => new Response('');

vi.stubGlobal('chrome', {
  storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set: async (o: Record<string, unknown>) => void Object.assign(store, o) } },
  tabs: { create: vi.fn(async () => ({})) }
});
vi.stubGlobal('fetch', async (url: string, init: { headers?: Record<string, string> } = {}) => {
  calls.push({ url, headers: init.headers ?? {} });
  return answer();
});

const { apiCall, downloadServerFile, openServerFile } = await import('../src/common/api');
const NGROK = 'https://selection-stalling-disregard.ngrok-free.dev';

beforeEach(() => {
  store = { settings: { serverUrl: NGROK, token: 'tok' } }; // the key src/common/settings.ts uses
  calls.length = 0;
});

describe('V5-90 server files through a tunnel', () => {
  it('the resume is downloaded from the server address in Settings with the token and the ngrok header', async () => {
    answer = () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2]), { status: 200, headers: { 'content-type': 'application/pdf' } });
    const r = await downloadServerFile('f5253079');
    expect(calls[0]!.url).toBe(`${NGROK}/api/files/f5253079`);
    expect(calls[0]!.headers.authorization).toBe('Bearer tok');
    expect(calls[0]!.headers['ngrok-skip-browser-warning']).toBe('1');
    expect(r.mime).toBe('application/pdf');
  });

  it("a web page instead of the answer (tunnel hiccup) is asked again quietly; it is never taken for the file", async () => {
    let n = 0;
    answer = () => (n++ === 0 ? new Response('<html>ngrok</html>', { status: 200, headers: { 'content-type': 'text/html' } }) : new Response(JSON.stringify({ ok: 1 }), { headers: { 'content-type': 'application/json' } }));
    expect(await apiCall('/me')).toEqual({ ok: 1 });
    answer = () => new Response('<html>ngrok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    await expect(downloadServerFile('f1')).rejects.toMatchObject({ code: 'UNKNOWN' });
  }, 20_000);

  it('a link opened in a tab uses the server address in Settings, not the host the server wrote', async () => {
    answer = () => new Response(JSON.stringify({ url: 'https://localhost:3000/api/files/x?exp=1&sig=s', path: '/api/files/x?exp=1&sig=s' }), { headers: { 'content-type': 'application/json' } });
    await openServerFile('x');
    expect((chrome.tabs.create as unknown as { mock: { calls: Array<[{ url: string }]> } }).mock.calls[0]![0].url).toBe(`${NGROK}/api/files/x?exp=1&sig=s`);
  });
});

describe('V5-91 upload boxes, upload menus and autofill boxes', () => {
  it('"Add Resume" / "Select Cover Letter" menus open the upload: not questions', () => {
    expect(isUploadButton({ label: 'Add Resume', kind: 'search_choice' })).toBe(true);
    expect(isUploadButton({ label: 'Select Cover Letter', kind: 'search_choice' })).toBe(true);
    expect(isUploadButton({ label: 'Upload CV *', kind: 'single_choice' })).toBe(true);
    expect(isUploadButton({ label: 'Add Resume', kind: 'file' })).toBe(false);
    expect(isUploadButton({ label: 'Have you uploaded your resume to our portal before?', kind: 'single_choice' })).toBe(false);
  });

  it('"Autofill from resume" is a pre-fill box; "Resume" is the real upload', () => {
    expect(isAutofillUpload({ label: 'Autofill from resume Upload your resume here to autofill key application fields.' })).toBe(true);
    expect(isAutofillUpload({ label: "Apply with resume Upload your resume and we'll automatically fill out your application" })).toBe(true);
    expect(isAutofillUpload({ label: 'Resume', hint: '_systemfield_resume application/pdf' })).toBe(false);
    expect(uploadPurpose({ label: 'Resume' })).toBe('resume');
  });
});
