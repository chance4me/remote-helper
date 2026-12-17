/**
 * Every error shown to a user has a code and a plain-English message.
 * `retryable` = the task may be tried again automatically.
 * `http` = status code the API uses when it returns this error.
 */
export const ERRORS = {
  // ---- generic / API
  UNKNOWN: { message: 'Something went wrong.', retryable: true, http: 500 },
  VALIDATION: { message: 'Some fields are not valid.', retryable: false, http: 400 },
  UNAUTHORIZED: { message: 'Please log in.', retryable: false, http: 401 },
  FORBIDDEN: { message: 'You do not have access to this.', retryable: false, http: 403 },
  NOT_FOUND: { message: 'Not found.', retryable: false, http: 404 },
  CONFLICT: { message: 'This item was changed by someone else or is not in the right state.', retryable: false, http: 409 },
  RATE_LIMITED: { message: 'Too many attempts. Wait a minute and try again.', retryable: false, http: 429 },
  SERVER_OFFLINE: { message: "Can't reach the server. Check the server URL and that the server is running.", retryable: true, http: 503 },

  // ---- auth
  INVALID_LOGIN: { message: 'Wrong email or password.', retryable: false, http: 401 },
  EMAIL_TAKEN: { message: 'An account with this email already exists.', retryable: false, http: 409 },
  ACCOUNT_PENDING: { message: 'Your account is waiting for admin approval.', retryable: false, http: 403 },
  ACCOUNT_REJECTED: { message: 'Your account request was rejected.', retryable: false, http: 403 },
  ACCOUNT_SUSPENDED: { message: 'Your account is suspended.', retryable: false, http: 403 },

  // ---- data
  PROMPT_MISSING: { message: 'This profile has no prompt. Add one in the dashboard (Profiles).', retryable: false, http: 400 },
  JOB_TITLE_REQUIRED: { message: 'Job title is required.', retryable: false, http: 400 },
  JOB_DESCRIPTION_REQUIRED: { message: 'Job description is required.', retryable: false, http: 400 },
  DUPLICATE: { message: 'A resume for this job and profile already exists or is being made.', retryable: false, http: 409 },
  BATCH_TOO_LARGE: { message: 'A batch can have at most 50 jobs.', retryable: false, http: 400 },
  JOBRIGHT_LOGIN_OR_LIMIT: { message: 'Jobright did not show the job data. Log in to Jobright, or the free-account limit may be reached.', retryable: false, http: 400 },
  NOT_A_JOB_PAGE: { message: 'Open a Jobright job page (jobright.ai/jobs/info/...) or paste the job by hand.', retryable: false, http: 400 },

  // ---- DeepSeek driver
  LOGGED_OUT: { message: 'DeepSeek is logged out. Log in inside the DeepSeek window.', retryable: true, http: 409 },
  CAPTCHA: { message: 'DeepSeek shows a human check. Solve it inside the DeepSeek window.', retryable: true, http: 409 },
  USAGE_LIMIT: { message: 'DeepSeek says the usage limit is reached. Try again later.', retryable: false, http: 409 },
  SERVER_BUSY: { message: 'DeepSeek says the server is busy.', retryable: true, http: 409 },
  INPUT_NOT_FOUND: { message: 'Could not find the DeepSeek chat box. The page may have changed.', retryable: true, http: 409 },
  INPUT_FAILED: { message: 'Could not put the prompt into the DeepSeek chat box.', retryable: true, http: 409 },
  SEND_FAILED: { message: 'The prompt was not sent to DeepSeek.', retryable: true, http: 409 },
  NO_RESPONSE_START: { message: 'DeepSeek did not start answering.', retryable: true, http: 409 },
  TIMEOUT: { message: 'DeepSeek took too long to answer.', retryable: true, http: 409 },
  TAB_CLOSED: { message: 'The DeepSeek tab was closed.', retryable: true, http: 409 },
  NAVIGATED: { message: 'The DeepSeek tab was moved to another page.', retryable: true, http: 409 },
  PAGE_RELOADED: { message: 'The DeepSeek page reloaded during the answer.', retryable: true, http: 409 },
  AGENT_NOT_READY: { message: 'The DeepSeek page did not finish loading.', retryable: true, http: 409 },
  AGENT_NOT_RESPONDING: { message: 'The DeepSeek page stopped responding.', retryable: true, http: 409 },
  ABORTED: { message: 'Stopped by the user.', retryable: false, http: 409 },
  MAIL_LOGIN: { message: 'Outlook is not logged in.', retryable: false, http: 409 },
  CONTENT_FILTERED: { message: 'DeepSeek refused to answer this prompt.', retryable: false, http: 409 },
  EMPTY_ANSWER: { message: 'DeepSeek returned an empty answer.', retryable: true, http: 409 },
  NETWORK: { message: 'DeepSeek reported a network error.', retryable: true, http: 409 },
  CONNECTION_FAILED: { message: 'The internet connection (or the proxy / VPN) is not working: pages do not load.', retryable: true, http: 409 },
  SITE_DOWN: { message: 'The job site does not load.', retryable: true, http: 409 },
  SELECTOR_MISSING: { message: 'A part of the DeepSeek page was not found. The page may have changed.', retryable: true, http: 409 },
  RUNNER_RESTARTED: { message: 'The extension restarted while working on this task.', retryable: true, http: 409 },
  PRINT_FAILED: { message: 'Could not print the PDF.', retryable: true, http: 409 },
  UPLOAD_FAILED: { message: 'Could not upload the PDF to the server.', retryable: true, http: 409 },
  LEASE_EXPIRED: { message: 'The runner stopped reporting progress.', retryable: true, http: 409 },

  // ---- resume pipeline
  JSON_NOT_FOUND: { message: 'No resume JSON was found in the DeepSeek answer.', retryable: true, http: 422 },
  JSON_TRUNCATED: { message: 'The resume JSON in the answer is cut off.', retryable: true, http: 422 },
  SCHEMA_INVALID: { message: 'The resume JSON is missing required parts.', retryable: true, http: 422 },
  FACTS_MISMATCH: { message: "Employers, titles or dates differ from the profile's experience.", retryable: true, http: 422 }
} as const satisfies Record<string, { message: string; retryable: boolean; http: number }>;

export type ErrorCode = keyof typeof ERRORS;

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ERRORS, value);
}

export function errorMessage(code: ErrorCode): string {
  return ERRORS[code].message;
}

export function isRetryable(code: ErrorCode): boolean {
  return ERRORS[code].retryable;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly detail?: unknown;

  constructor(code: ErrorCode, message?: string, detail?: unknown) {
    super(message || ERRORS[code].message);
    this.name = 'AppError';
    this.code = code;
    this.detail = detail;
  }

  get http(): number {
    return ERRORS[this.code].http;
  }
}

/** Turn anything thrown into { code, message }. */
export function toErrorInfo(err: unknown): { code: ErrorCode; message: string; detail?: unknown } {
  if (err instanceof AppError) return { code: err.code, message: err.message, detail: err.detail };
  const maybe = err as { code?: unknown; message?: unknown } | null;
  if (maybe && isErrorCode(maybe.code)) {
    return { code: maybe.code, message: String(maybe.message || errorMessage(maybe.code)) };
  }
  return { code: 'UNKNOWN', message: String((maybe && maybe.message) || err || 'Unknown error') };
}
