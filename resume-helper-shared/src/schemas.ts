import { z } from 'zod';
import { APP_STATUSES, LIMITS, USER_ROLES } from './statuses';

const email = z.string().trim().toLowerCase().email('Enter a valid email.');
const optStr = z.string().trim().optional().nullable();

// ---------------------------------------------------------------- auth

/*
 * Passwords never reach the server: the browser sends scrypt(password, salt) as `key` (src/password.ts).
 * The password rule (10+ characters) is checked in the browser.
 */
/** 16 random bytes, base64. */
const passwordSalt = z.string().regex(/^[A-Za-z0-9+/]{22}==$/, 'Invalid salt.');
/** scrypt output (64 bytes), base64. */
const passwordKey = z.string().regex(/^[A-Za-z0-9+/]{86}==$/, 'Invalid password key: update the dashboard / extension.');

export const saltInput = z.object({ email });

export const signupInput = z.object({
  email,
  name: z.string().trim().min(1, 'Name is required.').max(100),
  salt: passwordSalt,
  key: passwordKey
});

export const loginInput = z.object({
  email,
  key: passwordKey,
  device: z.boolean().optional(),
  deviceName: z.string().trim().max(100).optional()
});

export const approveInput = z.object({
  role: z.enum(USER_ROLES).default('bidder'),
  profileIds: z.array(z.string().uuid()).optional()
});

export const assignProfilesInput = z.object({ profileIds: z.array(z.string().uuid()) });

// ---------------------------------------------------------------- profiles

export const experienceFactInput = z.object({
  company: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  period: z.string().trim().max(100).default('')
});

export const profileInput = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(120),
  email: z.union([email, z.literal('')]).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  status: z.enum(['active', 'paused']).optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
  experience: z.array(experienceFactInput).max(30).optional(),
  prompt: z.string().max(100_000).optional(),
  /** Job-site password: "" clears it; leave out to keep it. Never returned by the API (only "hasSitePassword"). */
  sitePassword: z.union([z.literal(''), z.string().min(8, 'The job-site password needs at least 8 characters.').max(200)]).optional()
});
export const profilePatch = profileInput.partial();

// ---------------------------------------------------------------- jobs

export const companyInfoInput = z.object({
  name: z.string().trim().min(1).max(200),
  foundedYear: z.number().int().min(1700).max(2100).nullable().optional(),
  employeeMin: z.number().int().min(0).nullable().optional(),
  employeeMax: z.number().int().min(0).nullable().optional(),
  sizeRaw: optStr,
  fundingStage: optStr,
  industry: optStr,
  hqLocation: optStr,
  website: optStr,
  description: optStr
});

export const captureJobInput = z.object({
  source: z.enum(['jobright', 'hiringcafe', 'manual']),
  sourceJobId: optStr,
  url: z.string().trim().max(2000).optional().default(''),
  applyUrl: optStr,
  title: z.string().trim().min(1, 'Job title is required.').max(300),
  company: z.string().trim().max(200).optional().default(''),
  description: z.string().trim().min(1, 'Job description is required.').max(200_000),
  location: optStr,
  workModel: optStr,
  employmentType: optStr,
  seniority: optStr,
  salaryText: optStr,
  postedAt: optStr,
  companyInfo: companyInfoInput.nullable().optional()
});
export type CaptureJobInput = z.infer<typeof captureJobInput>;

export const jobPatch = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  company: z.string().trim().max(200).optional(),
  description: z.string().trim().min(1).max(200_000).optional(),
  applyUrl: optStr
});

// ---------------------------------------------------------------- tasks

export const createTasksInput = z.object({
  profileId: z.string().uuid(),
  jobIds: z.array(z.string().uuid()).min(1).max(LIMITS.batchMax, 'A batch can have at most 50 jobs.'),
  force: z.boolean().optional(),
  batchId: z.string().max(64).optional()
});

// ---------------------------------------------------------------- runner

export const runnerRegisterInput = z.object({
  runnerId: z.string().uuid(),
  name: z.string().trim().max(120).default('Chrome runner')
});

export const runnerEvent = z.object({
  at: z.number(),
  step: z.string().max(40),
  message: z.string().max(1000).default('')
});

/** A computer's DeepSeek health changed (see deepseek-health.ts). */
export const deepseekHealthInput = z.object({
  runnerId: z.string().uuid(),
  deepseek: z.string().max(40)
});

export const heartbeatInput = z.object({
  runnerId: z.string().uuid(),
  taskId: z.string().uuid().nullable().optional(),
  state: z.string().max(40).default('idle'),
  deepseek: z.string().max(40).optional(),
  events: z.array(runnerEvent).max(200).optional()
});

export const claimInput = z.object({ runnerId: z.string().uuid() });

export const answerInput = z.object({
  runnerId: z.string().uuid(),
  text: z.string().max(2_000_000),
  codeBlocks: z.array(z.string().max(2_000_000)).max(50).default([]),
  isFix: z.boolean().default(false),
  /** The resume format chosen in this extension (the PDF it prints for the page count). */
  format: z.string().max(20).optional(),
  durationMs: z.number().optional(),
  events: z.array(runnerEvent).max(200).optional()
});

/** The runner printed the resume PDF once: only its page count is sent (no file is stored on the server). */
export const pdfInput = z.object({
  runnerId: z.string().uuid(),
  pageCount: z.number().int().min(1).max(100)
});

export const failInput = z.object({
  runnerId: z.string().uuid(),
  code: z.string().max(60),
  message: z.string().max(2000).default(''),
  events: z.array(runnerEvent).max(200).optional()
});

// ---------------------------------------------------------------- applications

export const applicationInput = z.object({
  jobId: z.string().uuid(),
  profileId: z.string().uuid(),
  status: z.enum(APP_STATUSES).default('applied'),
  resumeVersionId: z.string().uuid().nullable().optional(),
  notes: z.string().max(20_000).optional(),
  overview: z.string().max(20_000).optional()
});

export const applicationPatch = z.object({
  status: z.enum(APP_STATUSES).optional(),
  notes: z.string().max(20_000).optional(),
  overview: z.string().max(20_000).optional(),
  salaryRange: z.string().max(200).optional(),
  contactName: z.string().max(200).optional(),
  contactEmail: z.string().max(200).optional(),
  contactPhone: z.string().max(100).optional(),
  statusNote: z.string().max(2000).optional()
});

/** "Cancel applied" from the extension: the job + profile whose application is undone. */
export const unapplyInput = z.object({ jobId: z.string().uuid(), profileId: z.string().uuid() });

// ---------------------------------------------------------------- autofill

export const applySessionInput = z.object({
  jobId: z.string().uuid(),
  profileId: z.string().uuid(),
  chatUrl: z.string().trim().url().max(500).refine((u) => /^https:\/\/chat\.deepseek\.com\//.test(u), 'Must be a DeepSeek chat link.')
});

const fieldKinds = ['text', 'textarea', 'email', 'tel', 'number', 'url', 'date', 'single_choice', 'multi_choice', 'checkbox', 'search_choice', 'file'] as const;

export const answerMemoryInput = z.object({
  profileId: z.string().uuid(),
  company: z.string().max(200).optional().default(''),
  answers: z
    .array(
      z.object({
        question: z.string().trim().min(2).max(1000),
        kind: z.enum(fieldKinds),
        answer: z.string().trim().min(1).max(5000)
      })
    )
    .min(1)
    .max(200)
});

/** A recipe = corrections for one site or platform, learned in Train mode. */
export const recipeData = z.object({
  /** Fields the reader missed: where they are and what they are. */
  add: z
    .array(z.object({ sig: z.string().max(2000), label: z.string().max(500), kind: z.enum(fieldKinds).optional() }))
    .max(300)
    .default([]),
  /** Fixes for detected fields (by element signature). */
  fix: z
    .array(z.object({ sig: z.string().max(2000), label: z.string().max(500).optional(), kind: z.enum(fieldKinds).optional() }))
    .max(300)
    .default([]),
  /** Elements to skip (search boxes, newsletter…). */
  ignore: z.array(z.string().max(2000)).max(300).default([]),
  /** Recorded clicks for a strange dropdown: open = what to click to show the list; option = selector of one option. */
  macros: z
    .array(z.object({ sig: z.string().max(2000), open: z.array(z.string().max(2000)).max(5), option: z.string().max(2000) }))
    .max(100)
    .default([])
});
export type RecipeData = z.infer<typeof recipeData>;

export const recipeInput = z.object({
  key: z.string().trim().regex(/^(host|platform):[a-z0-9.-]{2,200}$/, 'Key must be host:<host> or platform:<name>.'),
  name: z.string().trim().max(200).optional().default(''),
  data: recipeData,
  /** Version the editor started from; a newer saved version = conflict. */
  baseVersion: z.number().int().min(0).optional()
});

/** Profile JSON file (export / import). One file can hold one or many profiles. */
export const PROFILE_FILE_FORMAT = 'resume-helper-profile';
export const profileFileEntry = z.object({
  name: z.string().trim().min(1, 'Profile name is required.').max(120),
  email: z.union([email, z.literal('')]).optional().default(''),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  status: z.enum(['active', 'paused']).optional(),
  fields: z.record(z.string(), z.unknown()).optional().default({}),
  experience: z.array(experienceFactInput).max(30).optional().default([]),
  prompt: z.string().max(100_000).optional().default(''),
  /** Saved application answers (autofill memory). */
  answers: z
    .array(z.object({ question: z.string().trim().min(2).max(1000), kind: z.enum(fieldKinds), answer: z.string().trim().min(1).max(5000) }))
    .max(2000)
    .optional()
    .default([])
});
export const profileFile = z.object({
  format: z.literal(PROFILE_FILE_FORMAT, { message: 'Not a Resume Helper profile file (format must be "resume-helper-profile").' }),
  version: z.literal(1),
  exportedAt: z.string().optional(),
  profiles: z.array(profileFileEntry).min(1).max(50)
});
export type ProfileFile = z.infer<typeof profileFile>;
export const profileImportInput = z.object({
  file: profileFile,
  /** create = always new profiles; update = a profile with the same name is overwritten. */
  mode: z.enum(['create', 'update']).default('create')
});

export const coverLetterInput = z.object({
  jobId: z.string().uuid(),
  profileId: z.string().uuid(),
  text: z.string().trim().min(20, 'The cover letter is too short.').max(20_000)
});

/** Site host for job-site accounts: "acme.wd5.myworkdayjobs.com". */
export const siteHost = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Not a site host.')
  .max(253);

export const siteAccountInput = z.object({
  profileId: z.string().uuid(),
  host: siteHost,
  status: z.enum(['created', 'verified'])
});

export const bulkIdsInput = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

/** Delete jobs (admin). Jobs with a resume are kept unless `withResumes` is true. */
export const jobsDeleteInput = bulkIdsInput.extend({ withResumes: z.boolean().optional() });
