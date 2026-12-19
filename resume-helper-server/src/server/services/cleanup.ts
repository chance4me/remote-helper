import { and, inArray, notInArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { applySessions, tasks } from '../../db/schema';

/**
 * Keeps the database small: only the data of jobs that can still be bid on is kept.
 *
 * Removed (a batch per run; runMaintenance runs it once an hour):
 *   - every task (and, by the foreign key, its task_events) of a job applied more than APPLIED_KEEP_HOURS ago
 *     with that profile. "Applied" = an application that is not in the trash and not just "saved".
 *     The first 24 h are kept: the Todo tab still lists a job applied in the last 24 h (so "Mark applied" can be undone).
 *   - the DeepSeek apply chat (apply_sessions) of such a job.
 *   - a finished task whose resume is gone (the Todo tab does not show it any more).
 *   - a failed task when a newer finished resume exists for the same job + profile.
 *
 * Never removed: queued / running tasks, Todo tasks (ready, needs review, failed, not applied), cancelled tasks,
 * "company applied" tasks. The resume itself (resume_versions: its JSON) and the application always stay.
 */
export const APPLIED_KEEP_HOURS = 24;
/** A finished task without a resume is removed after this long (a resume being deleted at that moment is left alone). */
const NO_RESUME_GRACE_MS = 3600_000;
export const CLEANUP_BATCH = 1000;

/** The job + profile was applied for before `cutoff` (an application not in the trash and not only "saved"). */
function appliedBefore(jobId: AnyColumn, profileId: AnyColumn, cutoff: Date): SQL {
  return sql`exists (select 1 from applications a where a.job_id = ${jobId} and a.profile_id = ${profileId}
    and a.deleted_at is null and a.status <> 'saved' and coalesce(a.applied_at, a.created_at) < ${cutoff.toISOString()}::timestamptz)`;
}

export async function cleanupFinishedData(now = new Date(), batch = CLEANUP_BATCH): Promise<{ tasksRemoved: number; applyChatsRemoved: number }> {
  const db = getDb();
  const appliedCutoff = new Date(now.getTime() - APPLIED_KEEP_HOURS * 3600_000);
  const noResumeCutoff = new Date(now.getTime() - NO_RESUME_GRACE_MS);

  const removable = sql`(
    ${appliedBefore(tasks.jobId, tasks.profileId, appliedCutoff)}
    or (${tasks.status} in ('ready', 'needs_review') and ${tasks.resumeVersionId} is null
        and coalesce(${tasks.finishedAt}, ${tasks.createdAt}) < ${noResumeCutoff.toISOString()}::timestamptz)
    or (${tasks.status} = 'failed' and exists (select 1 from tasks n where n.job_id = ${tasks.jobId} and n.profile_id = ${tasks.profileId}
        and n.status in ('ready', 'needs_review') and n.resume_version_id is not null and n.created_at > ${tasks.createdAt}))
  )`;
  const ids = db
    .select({ id: tasks.id })
    .from(tasks)
    // a task that is waiting or being made is never touched
    .where(and(notInArray(tasks.status, ['queued', 'running']), removable))
    .limit(batch);
  // task_events go with their task (ON DELETE CASCADE); resume_versions.task_id is set to null (the resume stays)
  const removedTasks = await db.delete(tasks).where(inArray(tasks.id, ids)).returning({ id: tasks.id });

  const chatIds = db
    .select({ id: applySessions.id })
    .from(applySessions)
    .where(appliedBefore(applySessions.jobId, applySessions.profileId, appliedCutoff))
    .limit(batch);
  const removedChats = await db.delete(applySessions).where(inArray(applySessions.id, chatIds)).returning({ id: applySessions.id });

  return { tasksRemoved: removedTasks.length, applyChatsRemoved: removedChats.length };
}
