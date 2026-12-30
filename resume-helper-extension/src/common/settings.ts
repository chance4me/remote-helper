import { DEFAULT_RESUME_FORMAT, type ResumeFormat } from 'resume-helper-shared';
export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'bidder';
}

export interface Settings {
  serverUrl: string;
  token: string | null;
  user: SessionUser | null;
  profileId: string | null;
  /** The look of the resume PDF / DOCX made here (side panel, next to the profile). */
  resumeFormat: ResumeFormat;
  /** DeepSeek "DeepThink" mode. Off = much faster. */
  thinking: boolean;
  /** Job import options (manual and automatic). */
  importOptions: { skipUnknownCompany: boolean };
  /** tooltip = hybrid autofill on linked tabs; trusted = real clicks/typing via Chrome when normal events fail. */
  autofill: { tooltip: boolean; trusted: boolean; autoSteps: boolean };
  /**
   * Auto bid: minutes to wait for a verification email in total, minutes to wait in place before pressing
   * "Resend" and setting the job aside, most bid tabs open at once, seconds without progress before a job stops,
   * whether a filled form is submitted by Auto bid (then the site's answer is checked and the job marked applied),
   * and minutes to wait for a CAPTCHA to be solved (by a captcha helper or by you) before and after Submit.
   */
  bid: { waitMin: number; resendMin: number; maxTabs: number; stallSec: number; autoSubmit: boolean; captchaMin: number };
  /**
   * Job fetching (Fetch now and the timer; the Auto agent uses the jobs it brings): the Jobright list page `url` (when `jobright` is on) and
   * your HiringCafe search link `hcUrl` (its filters, when `hcOn`), fetched one after the other.
   */
  autoFetch: {
    enabled: boolean;
    url: string;
    everyMin: number;
    max: number;
    lastRunAt: number | null;
    lastResult: string;
    jobright: boolean;
    hcUrl: string;
    hcOn: boolean;
  };
  /** The Auto agent: minutes between its looks at the Jobs list (the auto fetch brings the jobs). */
  agent: { everyMin: number };
}

/** The job boards to fetch from, in order (Jobright, then HiringCafe), each with its link. */
export function fetchSources(s: Pick<Settings, 'autoFetch'>): Array<{ name: 'Jobright' | 'HiringCafe'; url: string }> {
  const out: Array<{ name: 'Jobright' | 'HiringCafe'; url: string }> = [];
  if (s.autoFetch.jobright !== false && s.autoFetch.url) out.push({ name: 'Jobright', url: s.autoFetch.url });
  if (s.autoFetch.hcOn && s.autoFetch.hcUrl) out.push({ name: 'HiringCafe', url: s.autoFetch.hcUrl });
  return out;
}

/** Jobright recommendations (uses the filters saved in your Jobright account). */
export const DEFAULT_SOURCE_URL = 'https://jobright.ai/jobs/recommend';

/** Auto-fetch choices: every N minutes, and how many jobs per fetch. */
export const AUTO_FETCH_EVERY_MIN = [5, 15, 30, 60];
export const AUTO_FETCH_MAX = [20, 30, 50, 100];
/** Auto agent choices: look at the Jobs list every N minutes. */
export const AGENT_EVERY_MIN = [5, 10, 15, 30, 60];

/**
 * Server address for a fresh install. Set at build time: WXT_SERVER_URL in resume-helper-extension/.env.production
 * (`pnpm ext:build:prod`, e.g. your Cloudflare Workers address); local builds keep http://localhost:3000.
 * An address already saved in Settings is kept; it can always be changed in the Settings tab.
 */
export const DEFAULT_SERVER_URL = ((import.meta.env?.WXT_SERVER_URL as string | undefined) ?? '').trim().replace(/\/+$/, '') || 'http://localhost:3000';

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: DEFAULT_SERVER_URL,
  token: null,
  user: null,
  profileId: null,
  resumeFormat: DEFAULT_RESUME_FORMAT,
  thinking: false,
  importOptions: { skipUnknownCompany: true },
  autofill: { tooltip: true, trusted: true, autoSteps: true },
  bid: { waitMin: 5, resendMin: 1, maxTabs: 25, stallSec: 60, autoSubmit: true, captchaMin: 3 },
  autoFetch: { enabled: false, url: DEFAULT_SOURCE_URL, everyMin: 30, max: 100, lastRunAt: null, lastResult: '', jobright: true, hcUrl: '', hcOn: false },
  agent: { everyMin: 10 }
};

const KEY = 'settings';

export async function getSettings(): Promise<Settings> {
  const stored = (await chrome.storage.local.get(KEY))[KEY] as Partial<Settings> | undefined;
  const s = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
  s.autoFetch = { ...DEFAULT_SETTINGS.autoFetch, ...(stored?.autoFetch ?? {}) };
  if (!s.autoFetch.url) s.autoFetch.url = DEFAULT_SOURCE_URL;
  // "every 120 min" is no longer offered: the nearest choice
  if (!AUTO_FETCH_EVERY_MIN.includes(s.autoFetch.everyMin)) s.autoFetch.everyMin = AUTO_FETCH_EVERY_MIN.reduce((b, m) => (Math.abs(m - s.autoFetch.everyMin) < Math.abs(b - s.autoFetch.everyMin) ? m : b));
  s.importOptions = { ...DEFAULT_SETTINGS.importOptions, ...(stored?.importOptions ?? {}) };
  s.autofill = { ...DEFAULT_SETTINGS.autofill, ...(stored?.autofill ?? {}) };
  s.bid = { ...DEFAULT_SETTINGS.bid, ...(stored?.bid ?? {}) };
  s.agent = { ...DEFAULT_SETTINGS.agent, ...(stored?.agent ?? {}) };
  if (!AGENT_EVERY_MIN.includes(s.agent.everyMin)) s.agent.everyMin = DEFAULT_SETTINGS.agent.everyMin;
  return s;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  if (next.serverUrl) next.serverUrl = next.serverUrl.trim().replace(/\/+$/, '');
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[KEY]) cb({ ...DEFAULT_SETTINGS, ...(changes[KEY].newValue as Partial<Settings>) });
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** One stable id per browser: the server knows this browser as a "runner". */
export async function getRunnerId(): Promise<string> {
  const { runnerId } = (await chrome.storage.local.get('runnerId')) as { runnerId?: string };
  if (runnerId) return runnerId;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ runnerId: id });
  return id;
}
