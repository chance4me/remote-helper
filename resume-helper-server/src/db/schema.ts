import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from 'drizzle-orm/pg-core';
import { APP_STATUSES, TASK_STATUSES, USER_ROLES, USER_STATUSES } from 'resume-helper-shared';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const created = () => ts('created_at').notNull().defaultNow();
const updated = () => ts('updated_at').notNull().defaultNow();

export const userRole = pgEnum('user_role', USER_ROLES);
export const userStatus = pgEnum('user_status', USER_STATUSES);
export const taskStatus = pgEnum('task_status', TASK_STATUSES);
export const appStatus = pgEnum('app_status', APP_STATUSES);

// ---------------------------------------------------------------- users & sessions

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull().default('bidder'),
  status: userStatus('status').notNull().default('pending'),
  approvedBy: uuid('approved_by'),
  approvedAt: ts('approved_at'),
  lastLoginAt: ts('last_login_at'),
  createdAt: created()
});

/** Web sessions (cookie) and device tokens (extension). `id` = sha256 of the token. */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // 'web' | 'device'
    name: text('name').notNull().default(''),
    createdAt: created(),
    lastUsedAt: ts('last_used_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at')
  },
  (t) => [index('sessions_user_idx').on(t.userId)]
);

export const auditLog = pgTable('audit_log', {
  id: serial('id').primaryKey(),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id'),
  data: jsonb('data'),
  at: ts('at').notNull().defaultNow()
});

// ---------------------------------------------------------------- profiles

export const profiles = pgTable('profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  email: text('email').notNull().default(''),
  color: text('color').notNull().default('#2563eb'),
  status: text('status').notNull().default('active'), // active | paused
  /** Encrypted JSON of all applicant fields (phone, address, EEO ...). */
  fieldsEnc: text('fields_enc').notNull().default(''),
  /** Encrypted job-site password (one per profile, used to sign up / sign in on job sites). */
  sitePasswordEnc: text('site_password_enc').notNull().default(''),
  /** Real employers/titles/periods used by the fact check. */
  experience: jsonb('experience').$type<Array<{ company: string; title: string; period: string }>>().notNull().default([]),
  prompt: text('prompt').notNull().default(''),
  promptVersion: integer('prompt_version').notNull().default(0),
  /** The Auto agent's applications a day for this profile (set by the admin); null = the default (app_settings). */
  dailyLimit: integer('daily_limit'),
  ownerUserId: uuid('owner_user_id'), // for developer logins later
  createdAt: created(),
  updatedAt: updated(),
  deletedAt: ts('deleted_at')
});

export const promptVersions = pgTable(
  'prompt_versions',
  {
    id: serial('id').primaryKey(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    body: text('body').notNull(),
    createdBy: uuid('created_by'),
    createdAt: created()
  },
  (t) => [uniqueIndex('prompt_versions_unique').on(t.profileId, t.version)]
);

export const profileAssignments = pgTable(
  'profile_assignments',
  {
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
  },
  (t) => [primaryKey({ columns: [t.profileId, t.userId] })]
);

// ---------------------------------------------------------------- companies & jobs

export const companies = pgTable('companies', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  nameNorm: text('name_norm').notNull().unique(),
  foundedYear: integer('founded_year'),
  employeeMin: integer('employee_min'),
  employeeMax: integer('employee_max'),
  sizeRaw: text('size_raw'),
  fundingStage: text('funding_stage'),
  industry: text('industry'),
  hqLocation: text('hq_location'),
  website: text('website'),
  description: text('description'),
  createdAt: created(),
  updatedAt: updated()
});

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: text('source').notNull(), // jobright | hiringcafe | manual
    sourceJobId: text('source_job_id').notNull(),
    url: text('url').notNull().default(''),
    applyUrl: text('apply_url'),
    companyId: uuid('company_id').references(() => companies.id),
    company: text('company').notNull().default(''),
    title: text('title').notNull(),
    description: text('description').notNull(),
    location: text('location'),
    workModel: text('work_model'),
    employmentType: text('employment_type'),
    seniority: text('seniority'),
    salaryText: text('salary_text'),
    postedAt: ts('posted_at'),
    capturedBy: uuid('captured_by'),
    createdAt: created(),
    updatedAt: updated()
  },
  (t) => [uniqueIndex('jobs_source_unique').on(t.source, t.sourceJobId), index('jobs_company_idx').on(t.companyId)]
);

/**
 * The same job seen on another board: that board's id for a job kept once (a Jobright job whose apply link is a
 * HiringCafe job's, or the other way round). A later fetch of that board knows it without reading its page again.
 */
export const jobAliases = pgTable(
  'job_aliases',
  {
    source: text('source').notNull(), // jobright | hiringcafe
    sourceJobId: text('source_job_id').notNull(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    createdAt: created()
  },
  (t) => [primaryKey({ columns: [t.source, t.sourceJobId] }), index('job_aliases_job_idx').on(t.jobId)]
);

// ---------------------------------------------------------------- runners & tasks

export const runners = pgTable('runners', {
  id: uuid('id').primaryKey(), // generated by the extension
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull().default('Chrome runner'),
  state: text('state').notNull().default('idle'),
  deepseek: text('deepseek').notNull().default('unknown'),
  currentTaskId: uuid('current_task_id'),
  lastError: text('last_error'),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  createdAt: created()
});

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull().default('resume.tailor'),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    batchId: text('batch_id'),
    status: taskStatus('status').notNull().default('queued'),
    priority: integer('priority').notNull().default(0),
    prompt: text('prompt').notNull(),
    promptVersion: integer('prompt_version').notNull().default(0),
    attempt: integer('attempt').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    fixUsed: boolean('fix_used').notNull().default(false),
    step: text('step').notNull().default('queued'),
    runnerId: uuid('runner_id'),
    /** The runner (Chrome) of the computer that queued it: only that computer's DeepSeek makes it (null = the dashboard). */
    originRunnerId: uuid('origin_runner_id'),
    leaseUntil: ts('lease_until'),
    lastErrorCode: text('last_error_code'),
    lastError: text('last_error'),
    lastAnswer: text('last_answer'),
    warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
    resumeVersionId: uuid('resume_version_id'),
    createdAt: created(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at')
  },
  (t) => [
    index('tasks_status_idx').on(t.status, t.priority, t.createdAt),
    index('tasks_job_profile_idx').on(t.jobId, t.profileId),
    index('tasks_batch_idx').on(t.batchId)
  ]
);

export const taskEvents = pgTable(
  'task_events',
  {
    id: serial('id').primaryKey(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    at: ts('at').notNull().defaultNow(),
    source: text('source').notNull().default('server'), // server | runner
    step: text('step').notNull(),
    message: text('message').notNull().default('')
  },
  (t) => [index('task_events_task_idx').on(t.taskId, t.at)]
);

// ---------------------------------------------------------------- files & resumes

export const files = pgTable('files', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(), // storage path
  fileName: text('file_name').notNull(),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  sha256: text('sha256').notNull(),
  profileId: uuid('profile_id').references(() => profiles.id),
  createdAt: created()
});

export const resumeVersions = pgTable(
  'resume_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id),
    json: jsonb('json').notNull(),
    html: text('html').notNull(),
    folder: text('folder').notNull().unique(),
    pdfFileId: uuid('pdf_file_id').references(() => files.id),
    docxFileId: uuid('docx_file_id').references(() => files.id),
    pageCount: integer('page_count'),
    warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
    needsReview: boolean('needs_review').notNull().default(false),
    promptVersion: integer('prompt_version').notNull().default(0),
    createdAt: created()
  },
  (t) => [index('resume_versions_job_profile_idx').on(t.jobId, t.profileId)]
);

// ---------------------------------------------------------------- applications

export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id),
    bidderId: uuid('bidder_id')
      .notNull()
      .references(() => users.id),
    resumeVersionId: uuid('resume_version_id').references(() => resumeVersions.id),
    status: appStatus('status').notNull().default('applied'),
    appliedAt: ts('applied_at'),
    overview: text('overview').notNull().default(''),
    notes: text('notes').notNull().default(''),
    salaryRange: text('salary_range').notNull().default(''),
    contactName: text('contact_name').notNull().default(''),
    contactEmail: text('contact_email').notNull().default(''),
    contactPhone: text('contact_phone').notNull().default(''),
    createdAt: created(),
    updatedAt: updated(),
    deletedAt: ts('deleted_at')
  },
  (t) => [
    uniqueIndex('applications_job_profile_unique').on(t.jobId, t.profileId).where(sql`${t.deletedAt} is null`),
    index('applications_applied_idx').on(t.appliedAt)
  ]
);

export const applicationEvents = pgTable(
  'application_events',
  {
    id: serial('id').primaryKey(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    fromStatus: appStatus('from_status'),
    toStatus: appStatus('to_status').notNull(),
    note: text('note').notNull().default(''),
    actorId: uuid('actor_id'),
    at: ts('at').notNull().defaultNow()
  },
  (t) => [index('application_events_app_idx').on(t.applicationId, t.at)]
);

export const snapshots = pgTable('snapshots', {
  id: serial('id').primaryKey(),
  userId: uuid('user_id'),
  label: text('label').notNull(),
  url: text('url').notNull().default(''),
  fileKey: text('file_key').notNull(),
  createdAt: created()
});

// ---------------------------------------------------------------- autofill (v3)

/** One DeepSeek "apply chat" per job + profile (reused for every question of that application). */
export const applySessions = pgTable(
  'apply_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id),
    chatUrl: text('chat_url').notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: created(),
    updatedAt: updated()
  },
  (t) => [uniqueIndex('apply_sessions_job_profile_unique').on(t.jobId, t.profileId)]
);

/** Answers a profile gave before (reused on other sites). The answer is encrypted. */
export const answerMemory = pgTable(
  'answer_memory',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id),
    questionKey: text('question_key').notNull(),
    question: text('question').notNull(),
    kind: text('kind').notNull(),
    answerEnc: text('answer_enc').notNull(),
    uses: integer('uses').notNull().default(1),
    updatedBy: uuid('updated_by').references(() => users.id),
    createdAt: created(),
    updatedAt: updated()
  },
  (t) => [uniqueIndex('answer_memory_profile_key_unique').on(t.profileId, t.questionKey)]
);

/** Train-mode corrections for a site ("host:…") or platform ("platform:workday"), shared by everyone. */
export const formRecipes = pgTable('form_recipes', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull().default(''),
  data: jsonb('data').notNull(),
  version: integer('version').notNull().default(1),
  createdBy: uuid('created_by').references(() => users.id),
  updatedBy: uuid('updated_by').references(() => users.id),
  createdAt: created(),
  updatedAt: updated()
});

/** Cover letter written for a job + profile (edited in the extension, attached as PDF). */
export const coverLetters = pgTable(
  'cover_letters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id),
    text: text('text').notNull(),
    updatedBy: uuid('updated_by').references(() => users.id),
    createdAt: created(),
    updatedAt: updated()
  },
  (t) => [uniqueIndex('cover_letters_job_profile_unique').on(t.jobId, t.profileId)]
);

/** Job-site accounts the extension created / used for a profile (one per site host, e.g. acme.wd5.myworkdayjobs.com). */
export const siteAccounts = pgTable(
  'site_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    host: text('host').notNull(),
    /** created = signed up, waiting for the email check; verified = sign-in works. */
    status: text('status').notNull().default('created'),
    createdBy: uuid('created_by').references(() => users.id),
    lastUsedAt: ts('last_used_at'),
    createdAt: created(),
    updatedAt: updated()
  },
  (t) => [uniqueIndex('site_accounts_profile_host_unique').on(t.profileId, t.host)]
);

/**
 * A job + profile whose resume was deleted (Resumes page, empty trash…). Lets the Jobs list hide
 * "resume deleted" jobs. Cleared when a new resume is queued for that job + profile.
 */
export const resumeDeletions = pgTable(
  'resume_deletions',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    deletedAt: created()
  },
  (t) => [uniqueIndex('resume_deletions_job_profile_unique').on(t.jobId, t.profileId)]
);

/**
 * What was ever done for a job with a profile: a resume made, an application sent. Never removed when the
 * resume or the application is deleted, so the Jobs list can keep hiding these jobs ("hide resumed", "hide applied").
 * Gone only with the job or the profile.
 */
export const jobHistory = pgTable(
  'job_history',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    resumedAt: timestamp('resumed_at', { withTimezone: true }),
    appliedAt: timestamp('applied_at', { withTimezone: true })
  },
  (t) => [uniqueIndex('job_history_job_profile_unique').on(t.jobId, t.profileId)]
);

// ---------------------------------------------------------------- Auto agent (Version 6, docs/PLAN-v6-agent.md)

/**
 * The sites the Auto agent may bid on: ONE list for everyone, edited by the admin. An apply link that CONTAINS an
 * allow pattern (and no block pattern) may be bid on. Filled at first with the finished platforms.
 */
export const autobidSites = pgTable('autobid_sites', {
  id: uuid('id').primaryKey().defaultRandom(),
  pattern: text('pattern').notNull().unique(),
  /** allow | block (block wins) */
  kind: text('kind').notNull().default('allow'),
  enabled: boolean('enabled').notNull().default(true),
  note: text('note').notNull().default(''),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: created(),
  updatedAt: updated()
});

/**
 * Settings the admin changes on the dashboard, one row per key (e.g. "agent.dailyLimit": the applications a day
 * of every profile that has no limit of its own).
 */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: updated()
});

/**
 * A job handed to one computer's Auto agent for a profile (two computers never bid the same job). A claim older
 * than 12 hours may be taken over (that computer stopped).
 */
export const agentClaims = pgTable(
  'agent_claims',
  {
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    runnerId: uuid('runner_id').notNull(),
    claimedAt: ts('claimed_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.profileId, t.jobId] })]
);
