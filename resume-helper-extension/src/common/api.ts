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
