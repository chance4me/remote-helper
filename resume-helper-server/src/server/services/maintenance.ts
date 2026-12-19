import { purgeTrash } from './applications';
import { cleanupFinishedData } from './cleanup';
import { cleanupOldJobs } from './resumes';
import { expireLeases } from './tasks';

let lastJobCleanup = 0;
/** Jobs older than this (hours) with no resume and no application are removed. 0 = never. */
const jobMaxAgeHours = () => Number(process.env.JOB_MAX_AGE_HOURS ?? 24);

let lastPurge = 0;
let lastDataCleanup = 0;

/** Called every 30 s by the local worker, and every minute by the Cloudflare Cron Trigger (/api/cron/tick). */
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
  // tasks, task logs and apply chats of jobs applied more than a day ago (see cleanup.ts): once an hour
  let tasksRemoved = 0;
  let applyChatsRemoved = 0;
  if (now.getTime() - lastDataCleanup > 3600_000) {
    ({ tasksRemoved, applyChatsRemoved } = await cleanupFinishedData(now));
    lastDataCleanup = now.getTime();
  }
  return { ...leases, purged, oldJobs, tasksRemoved, applyChatsRemoved };
}
