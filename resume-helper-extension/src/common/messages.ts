import type { CapturedJob, ErrorCode } from 'resume-helper-shared';

/** Messages from the side panel to the background. */
export type PanelMessage =
  | { type: 'runner-status' }
  | { type: 'runner-kick' }
  | { type: 'runner-stop-current' }
  | { type: 'runner-show-window' }
  | { type: 'runner-snapshot'; label: string }
  | { type: 'runner-register' }
  | { type: 'capture-active' }
  | { type: 'list-jobright-tabs' }
  | { type: 'batch-start'; urls: string[]; profileId: string }
  | { type: 'import-from-active'; max: number }
  | { type: 'jobright-snapshot-active' }
  | { type: 'active-tab-url' }
  | { type: 'auto-fetch-now' }
  | { type: 'batch-stop' }
  /** From the Jobright content script while scrolling: which of these job links are already saved. */
  | { type: 'jobs-known'; urls: string[] };

export type Result<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode; message: string };

/** Messages to the Jobright content script. */
export type JobrightMessage =
  | { type: 'jobright-capture' }
  | { type: 'jobright-links' }
  | { type: 'jobright-snapshot' }
  | { type: 'jobright-scroll-links'; max?: number; autofillOnly?: boolean; mostRecent?: boolean; skipKnown?: boolean };
export type JobrightCaptureResult = Result<{ job: CapturedJob }>;

/** To the HiringCafe content script (src/capture/hiringcafe-page.ts). */
export type HiringCafeMessage =
  | { type: 'hc-page' }
  | { type: 'hc-search-page'; searchUrl: string; page: number }
  | { type: 'hc-job'; key: string; id: string }
  | { type: 'hc-snapshot' };

export interface RunnerEvent {
  at: number;
  step: string;
  message: string;
}

export interface RunnerStatus {
  enabled: boolean;
  loggedIn: boolean;
  phase: 'idle' | 'working' | 'waiting_human' | 'busy_wait' | 'error' | 'disabled' | 'logged_out';
  deepseek: 'unknown' | 'ok' | 'need_login' | 'captcha';
  task: { id: string; title: string; company: string; profileName: string; attempt: number; maxAttempts: number } | null;
  step: string;
  message: string;
  lastError: string | null;
  events: RunnerEvent[];
  windowOpen: boolean;
}

export interface BatchItem {
  url: string;
  status: 'pending' | 'capturing' | 'captured' | 'error' | 'skipped';
  /** why it was skipped (e.g. unknown company data) */
  note?: string;
  jobId?: string;
  title?: string;
  company?: string;
  error?: string;
}

export interface BatchProgress {
  /** batch = capture + generate resumes; import = capture only (job pool). */
  mode: 'batch' | 'import';
  running: boolean;
  profileId: string | null;
  skippedKnown: number;
  skippedUnknown?: number;
  auto?: boolean;
  startedAt: number;
  items: BatchItem[];
  batchId: string | null;
  message: string;
  duplicates: number;
  /** Stopped after 3 captures in a row failed (Jobright logged out, or its daily limit). */
  failStop?: boolean;
}
