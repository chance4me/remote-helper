/** The DeepSeek runner window: its own Chrome window, never focused, reused between tasks. */
import { AppError } from 'resume-helper-shared';
import { DS_HOST_RE, DS_URL } from '../deepseek/config';
import type { AgentHub } from './agent-hub';

const KEY = 'runnerTab';

/**
 * A saved DeepSeek tab is only kept when it is still a DeepSeek page: Chrome numbers its tabs anew at every start,
 * so after a restart the saved number can belong to a job tab or Outlook (that tab was then used, or "closed").
 */
export function isDeepSeekTab(tab: chrome.tabs.Tab | null | undefined): boolean {
  const url = tab?.pendingUrl || tab?.url || '';
  try {
    return DS_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Does Chrome draw this page now? Not when its window is covered by other windows, minimized, or it is a hidden tab. */
export async function isDrawn(tabId: number): Promise<boolean> {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => document.visibilityState });
    return r?.result === 'visible';
  } catch {
    return true; // cannot tell: go on as before
  }
}

/**
 * Run a DeepSeek answer while Chrome really draws the DeepSeek page. A covered window (the job window lies over it)
 * is not drawn: DeepSeek then "answers" but its text never appears on the page (EMPTY_ANSWER after 30 s, also after
 * a reload). Such a window is brought to the front for the answer, and the window you were in gets the focus back.
 * `force`: to the front even when the page says it is drawn (a retry after an empty answer).
 */
export async function drawnWhile<T>(tabId: number, fn: () => Promise<T>, force = false): Promise<T> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return fn();
  await keepShown(tab.windowId);
  if (!tab.active) await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
  let back: number | undefined;
  if (force || !(await isDrawn(tabId))) {
    const prev = await chrome.windows.getLastFocused().catch(() => null);
    if (prev?.id !== undefined && prev.id !== tab.windowId) back = prev.id;
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
  }
  try {
    return await fn();
  } finally {
    // only when the DeepSeek window still has the focus (you did not click elsewhere meanwhile)
    if (back !== undefined) {
      const now = await chrome.windows.getLastFocused().catch(() => null);
      if (now?.id === tab.windowId) await chrome.windows.update(back, { focused: true }).catch(() => undefined);
    }
  }
}

/** A minimized DeepSeek window is shown again (not focused): Chrome hardly runs pages it cannot show. */
export async function keepShown(windowId: number): Promise<void> {
  const w = await chrome.windows.get(windowId).catch(() => null);
  if (w?.state === 'minimized') await chrome.windows.update(windowId, { state: 'normal' }).catch(() => undefined);
}

export interface RunnerTab {
  windowId: number;
  tabId: number;
}

export async function getRunnerTab(): Promise<RunnerTab | null> {
  const stored = (await chrome.storage.local.get(KEY))[KEY] as RunnerTab | undefined;
  if (!stored) return null;
  try {
    const tab = await chrome.tabs.get(stored.tabId);
    if (!isDeepSeekTab(tab)) throw new Error('not DeepSeek any more');
    if (tab.windowId === stored.windowId) return stored;
    const fixed = { windowId: tab.windowId, tabId: stored.tabId };
    await chrome.storage.local.set({ [KEY]: fixed });
    return fixed;
  } catch {
    await chrome.storage.local.remove(KEY);
    return null;
  }
}

async function createRunnerWindow(focused: boolean): Promise<RunnerTab> {
  const win = await chrome.windows.create({ url: DS_URL, focused, type: 'normal', width: 560, height: 860, left: 24, top: 24 });
  const tabId = win?.tabs?.[0]?.id;
  if (!win?.id || tabId === undefined) throw new AppError('AGENT_NOT_READY', 'Could not open the DeepSeek window.');
  const rt = { windowId: win.id, tabId };
  await chrome.storage.local.set({ [KEY]: rt });
  return rt;
}

/**
 * Make sure the DeepSeek tab exists and its page is connected.
 * fresh = load a new chat (https://chat.deepseek.com/). Not fresh = keep the same chat (fix round).
 */
export async function ensureRunnerTab(hub: AgentHub, fresh: boolean): Promise<RunnerTab> {
  let rt = await getRunnerTab();
  let created = false;
  if (!rt) {
    if (!fresh) throw new AppError('TAB_CLOSED');
    rt = await createRunnerWindow(false);
    created = true;
  }
  await chrome.tabs.update(rt.tabId, { autoDiscardable: false }).catch(() => undefined);
  await keepShown(rt.windowId);

  if (fresh && !created) {
    hub.forget(rt.tabId);
    const tab = await chrome.tabs.get(rt.tabId);
    if ((tab.url ?? '').replace(/\/+$/, '/') === DS_URL) await chrome.tabs.reload(rt.tabId);
    else await chrome.tabs.update(rt.tabId, { url: DS_URL });
  }
  if (!fresh && !hub.has(rt.tabId)) throw new AppError(await hub.classify(rt.tabId));
  await hub.waitFor(rt.tabId, 45_000);
  return rt;
}

/** Bring the DeepSeek window to the front (for login / checks), or open it. */
export async function showRunnerWindow(): Promise<void> {
  const rt = (await getRunnerTab()) ?? (await createRunnerWindow(true));
  await chrome.windows.update(rt.windowId, { focused: true, state: 'normal' });
  await chrome.tabs.update(rt.tabId, { active: true });
}
