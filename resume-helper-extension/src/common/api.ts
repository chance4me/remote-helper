import { AppError, isErrorCode } from 'resume-helper-shared';
import { getRunnerId, getSettings, saveSettings } from './settings';

/**
 * Headers for every request to the server. `ngrok-skip-browser-warning`: ngrok's free plan answers requests from
 * a browser with its "You are about to visit…" page instead of the server; this header skips it (other servers
 * ignore it).
 */
function serverHeaders(token: string | null | undefined): Record<string, string> {
  const h: Record<string, string> = { 'ngrok-skip-browser-warning': '1' };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

/** A web page instead of the server's answer (a tunnel hiccup, the server restarting): asked again, quietly. */
const isPage = (res: Response) => /text\/html/i.test(res.headers.get('content-type') ?? '');
const PAGE_RETRIES = 2;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Call the Resume Helper server. Throws AppError with a clear code. */
export async function apiCall<T = any>(
  path: string,
  opts: { method?: string; body?: unknown; timeoutMs?: number; token?: string | null } = {}
): Promise<T> {
  const s = await getSettings();
  const token = opts.token === undefined ? s.token : opts.token;
  if (!s.serverUrl) throw new AppError('SERVER_OFFLINE', 'Set the server URL in Settings.');
  const headers = serverHeaders(token);
  // which Chrome asks: a resume queued here is made by THIS computer's DeepSeek (two computers, one login)
  headers['x-runner-id'] = await getRunnerId();
  if (opts.body !== undefined) headers['content-type'] = 'application/json';

  let res!: Response;
  for (let tryNo = 0; tryNo <= PAGE_RETRIES; tryNo++) {
    try {
      res = await fetch(`${s.serverUrl}/api${path}`, {
        method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000)
      });
    } catch {
      throw new AppError('SERVER_OFFLINE', `Can't reach the server at ${s.serverUrl}. Is it running?`);
    }
    // a web page instead of the answer (the tunnel or the server for a moment): once more, no message
    if (!isPage(res) || tryNo === PAGE_RETRIES) break;
    await pause(1500 * (tryNo + 1));
  }
  const json = (isPage(res) ? null : await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) {
    const code = isErrorCode(json?.error?.code) ? json!.error!.code : res.status === 401 ? 'UNAUTHORIZED' : 'UNKNOWN';
    if (res.status === 401 && token && !path.startsWith('/auth/')) {
      await saveSettings({ token: null, user: null });
    }
    throw new AppError(code as never, json?.error?.message || `Server error ${res.status}`);
  }
  return json as T;
}

/**
 * Download a server file (resume / cover letter) with the login token, from the server address in Settings
 * (never from an address the server writes into a link: behind ngrok that said "localhost").
 */
export async function downloadServerFile(fileId: string, timeoutMs = 90_000): Promise<{ bytes: Uint8Array; mime: string }> {
  const s = await getSettings();
  if (!s.serverUrl) throw new AppError('SERVER_OFFLINE', 'Set the server URL in Settings.');
  let res!: Response;
  for (let tryNo = 0; tryNo <= PAGE_RETRIES; tryNo++) {
    try {
      res = await fetch(`${s.serverUrl}/api/files/${encodeURIComponent(fileId)}`, { headers: serverHeaders(s.token), signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new AppError('SERVER_OFFLINE', `Can't reach the server at ${s.serverUrl} to download the file. Is it running?`);
    }
    if (!isPage(res) || tryNo === PAGE_RETRIES) break;
    await pause(1500 * (tryNo + 1));
  }
  const mime = res.headers.get('content-type') ?? '';
  // still a web page: never taken for the file (the upload is marked failed, the job goes on)
  if (isPage(res)) throw new AppError('UNKNOWN', 'Could not download the file from the server (try again).');
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    const code = isErrorCode(json?.error?.code) ? json!.error!.code : res.status === 401 ? 'UNAUTHORIZED' : res.status === 404 ? 'NOT_FOUND' : 'UNKNOWN';
    throw new AppError(code as never, json?.error?.message || `Could not download the file (server error ${res.status}).`);
  }
  return { bytes: new Uint8Array(await res.arrayBuffer()), mime };
}

/** Open a saved snapshot / screenshot page (Auto bid "Before Submit") in a normal tab, with a short-lived signed link. */
export async function openSnapshot(key: string): Promise<void> {
  const s = await getSettings();
  const { url, path } = await apiCall<{ url: string; path?: string }>(`/snapshots/link?key=${encodeURIComponent(key)}`);
  await chrome.tabs.create({ url: path ? `${s.serverUrl}${path}` : url, active: true });
}

/** Open a server file (PDF/DOCX) in a normal tab using a short-lived signed link (on the server address in Settings). */
export async function openServerFile(fileId: string): Promise<void> {
  const s = await getSettings();
  const { url, path } = await apiCall<{ url: string; path?: string }>(`/files/${fileId}/link`);
  await chrome.tabs.create({ url: path ? `${s.serverUrl}${path}` : url, active: true });
}
