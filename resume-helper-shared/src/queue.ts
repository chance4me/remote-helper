/** Result of POST /api/tasks (queue resumes). */
export type QueueSkipReason = 'ready' | 'applied' | 'company_applied';

export interface QueueSkip {
  jobId: string;
  title: string;
  /**
   * ready = a finished resume is already on the server (reused); applied = the profile already applied;
   * company_applied = the profile already applied to this job's company with another job (one application per
   * company): no resume is made ("Make again" = force makes it anyway).
   */
  reason: QueueSkipReason;
  taskId: string | null;
  resumeVersionId: string | null;
  /** company_applied: the company, and the title of the job applied to there. */
  company?: string;
  appliedTitle?: string;
}

export interface QueueResult {
  batchId?: string | null;
  created: Array<{ id: string; jobId: string; status: string }>;
  /** Waiting or being made right now: never queued twice. */
  duplicates: Array<{ jobId: string; title: string; taskId: string; status: string }>;
  /** Not queued because a resume is already made / the job or its company is applied ("Make again" = force). */
  skipped?: QueueSkip[];
}

/** "Queued 3 resume(s), 2 skipped: resume already made (reused), 1 skipped: already applied, 1 already in the queue." */
export function queueSummary(r: QueueResult): string {
  const count = (reason: QueueSkipReason) => (r.skipped ?? []).filter((s) => s.reason === reason).length;
  const ready = count('ready');
  const applied = count('applied');
  const company = count('company_applied');
  const parts = [`Queued ${r.created.length} resume(s)`];
  if (ready) parts.push(`${ready} skipped: resume already made (reused)`);
  if (applied) parts.push(`${applied} skipped: already applied`);
  if (company) parts.push(`${company} skipped: company already applied to (one application per company)`);
  if (r.duplicates.length) parts.push(`${r.duplicates.length} already in the queue`);
  return `${parts.join(', ')}.`;
}
