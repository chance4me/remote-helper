export const USER_ROLES = ['admin', 'bidder'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ['pending', 'active', 'suspended', 'rejected'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const TASK_STATUSES = ['queued', 'running', 'ready', 'needs_review', 'failed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_OPEN_STATUSES: readonly TaskStatus[] = ['queued', 'running'];
export const TASK_DONE_STATUSES: readonly TaskStatus[] = ['ready', 'needs_review'];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  ready: 'Ready',
  needs_review: 'Needs review',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

export const APP_STATUSES = [
  'saved',
  'applied',
  'message',
  'screening',
  'technical',
  'final',
  'offer',
  'rejected',
  'no_response',
  'withdrawn'
] as const;
export type AppStatus = (typeof APP_STATUSES)[number];

export const APP_STATUS_LABELS: Record<AppStatus, string> = {
  saved: 'Saved',
  applied: 'Applied',
  message: 'Message',
  screening: 'Screening interview',
  technical: 'Technical interview',
  final: 'Final interview',
  offer: 'Offer',
  rejected: 'Rejected',
  no_response: 'No response',
  withdrawn: 'Withdrawn'
};

export const JOB_SOURCES = ['jobright', 'hiringcafe', 'manual'] as const;
export type JobSource = (typeof JOB_SOURCES)[number];

/** Limits shared by server and extension. */
export const LIMITS = {
  batchMax: 50,
  descriptionWarnChars: 15000,
  maxAttempts: 3,
  leaseMs: 5 * 60 * 1000,
  runnerOfflineMs: 60 * 1000,
  resumeTimeoutMs: 6 * 60 * 1000,
  trashDays: 30
} as const;
