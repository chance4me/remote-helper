/* Background worker (runs next to the Next.js server):
   every 30 s: tasks whose runner stopped reporting go back to the queue; old trash is deleted. */
import { loadEnv } from '../src/env';

loadEnv();

const { runMaintenance } = await import('../src/server/services/maintenance');
const { closeDb } = await import('../src/db/client');

const INTERVAL_MS = 30_000;
let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    const r = await runMaintenance();
    if (r.requeued || r.failed || r.purged || r.oldJobs || r.tasksRemoved || r.applyChatsRemoved) {
      console.log(
        `[worker] ${new Date().toLocaleTimeString()} requeued=${r.requeued} failed=${r.failed} purged=${r.purged} oldJobs=${r.oldJobs} tasksRemoved=${r.tasksRemoved} applyChatsRemoved=${r.applyChatsRemoved}`
      );
    }
  } catch (err) {
    console.error('[worker] maintenance failed:', (err as Error).message);
  } finally {
    running = false;
  }
}

console.log('[worker] started (every 30 s). Press Ctrl+C to stop.');
await tick();
const timer = setInterval(tick, INTERVAL_MS);

async function shutdown() {
  clearInterval(timer);
  await closeDb();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
