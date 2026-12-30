/*
 * The dashboard <-> extension bridge, for the dashboard's PDF button.
 * - Page (dashboard) -> content script: window.postMessage({ source: 'rh-dashboard', type: 'resume-pdf', reqId, resumeId })
 * - Content script -> page: window.postMessage({ source: 'rh-extension', reqId, ok, message? })
 * - The resume format chosen in the side panel (for the dashboard's DOCX): { type: 'resume-format', reqId } ->
 *   { source: 'rh-extension', reqId, ok: true, format }
 * The content script marks the page with <html data-rh-extension="1"> so the dashboard knows the extension is there.
 * It runs only on the server address in Settings, and the background checks the sender's address again.
 */
import { getSettings } from './settings';

export const DASHBOARD_SCRIPT_ID = 'rh-dashboard';
const SCRIPT_FILE = 'content-scripts/dashboard.js';

/** Page side of the bridge (content script, isolated world). */
export function startDashboardBridge(): void {
  const w = window as unknown as { __rhDashboardBridge?: boolean };
  if (w.__rhDashboardBridge) return; // injected twice (registered + injected into an open tab)
  w.__rhDashboardBridge = true;
  document.documentElement.dataset.rhExtension = '1';
  window.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { source?: string; type?: string; reqId?: string; resumeId?: string } | null;
    if (e.source !== window || d?.source !== 'rh-dashboard' || !d.reqId) return;
    if (!chrome.runtime?.id) return; // the extension was reloaded: this old copy stays quiet
    if (d.type === 'resume-format') {
      void getSettings().then((s) => window.postMessage({ source: 'rh-extension', reqId: d.reqId, ok: true, format: s.resumeFormat }, location.origin));
      return;
    }
    if (d.type !== 'resume-pdf' || !d.resumeId) return;
    const reply = (ok: boolean, message?: string) => window.postMessage({ source: 'rh-extension', reqId: d.reqId, ok, message }, location.origin);
    chrome.runtime.sendMessage({ type: 'dash-resume-pdf', resumeId: d.resumeId }).then(
      (res: { ok?: boolean; message?: string } | undefined) => reply(!!res?.ok, res?.message ?? (res ? undefined : 'No answer from the extension.')),
      (err: unknown) => reply(false, err instanceof Error ? err.message : String(err))
    );
  });
}

/** The server address as an origin ("https://host:port"), or null when it is not a web address. */
export function serverOrigin(serverUrl: string | null | undefined): string | null {
  try {
    const u = new URL(serverUrl ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** Background: run the bridge on the dashboard (the server address in Settings), also in its tabs open now. */
export async function syncDashboardScript(serverUrl?: string): Promise<void> {
  const origin = serverOrigin(serverUrl ?? (await getSettings()).serverUrl);
  const old = await chrome.scripting.getRegisteredContentScripts({ ids: [DASHBOARD_SCRIPT_ID] }).catch(() => []);
  // match patterns have no port: the content script itself only works when it is on the server's exact origin
  const matches = origin ? [`${new URL(origin).protocol}//${new URL(origin).hostname}/*`] : [];
  if (old.length && JSON.stringify(old[0]!.matches) === JSON.stringify(matches)) return;
  if (old.length) await chrome.scripting.unregisterContentScripts({ ids: [DASHBOARD_SCRIPT_ID] }).catch(() => undefined);
  if (!origin) return;
  await chrome.scripting.registerContentScripts([{ id: DASHBOARD_SCRIPT_ID, js: [SCRIPT_FILE], matches, runAt: 'document_start', persistAcrossSessions: true }]);
  const tabs = await chrome.tabs.query({ url: matches });
  for (const t of tabs) {
    if (t.id === undefined || !t.url || new URL(t.url).origin !== origin) continue;
    await chrome.scripting.executeScript({ target: { tabId: t.id }, files: [SCRIPT_FILE] }).catch(() => undefined);
  }
}
