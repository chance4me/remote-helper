import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { jobHistory } from '../../db/schema';

/**
 * Remember for good that a resume was made / an application was sent for this job with this profile.
 * Deleting the resume or the application later does not undo it ("hide resumed" / "hide applied" keep hiding the job).
 */
export async function markHistory(jobId: string, profileId: string, kind: 'resumed' | 'applied'): Promise<void> {
  const now = new Date();
  const values = kind === 'resumed' ? { jobId, profileId, resumedAt: now } : { jobId, profileId, appliedAt: now };
  const set = kind === 'resumed' ? { resumedAt: sql`coalesce(${jobHistory.resumedAt}, ${now.toISOString()}::timestamptz)` } : { appliedAt: sql`coalesce(${jobHistory.appliedAt}, ${now.toISOString()}::timestamptz)` };
  await getDb().insert(jobHistory).values(values).onConflictDoUpdate({ target: [jobHistory.jobId, jobHistory.profileId], set });
}
