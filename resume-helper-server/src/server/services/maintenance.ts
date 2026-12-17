import { purgeTrash } from './applications';
import { cleanupOldJobs } from './resumes';
import { expireLeases } from './tasks';

let lastJobCleanup = 0;
/** Jobs older than this (hours) with no resume and no application are removed. 0 = never. */
const jobMaxAgeHours = () => Number(process.env.JOB_MAX_AGE_HOURS ?? 24);

let lastPurge = 0;

/** Called every 30 s by the worker (and by /api/cron/tick later on Vercel). */
export async function runMaintenance(now = new Date()) {
  const leases = await expireLeases(now);
  let purged = 0;
  if (now.getTime() - lastPurge > 6 * 3600_000) {
    purged = await purgeTrash(now);
    lastPurge = now.getTime();
  }
  let oldJobs = 0;
  if (now.getTime() - lastJobCleanup > 15 * 60_000) {
    oldJobs = await cleanupOldJobs(jobMaxAgeHours(), now);
    lastJobCleanup = now.getTime();
  }
  return { ...leases, purged, oldJobs };
}
