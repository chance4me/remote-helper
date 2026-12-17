import { Hono } from 'hono';
import {
  answerInput,
  claimInput,
  createTasksInput,
  failInput,
  heartbeatInput,
  pdfInput,
  runnerRegisterInput,
  snapshotInput
} from 'resume-helper-shared';
import { z } from 'zod';
import { getDb } from '../../db/client';
import { snapshots } from '../../db/schema';
import { requireActive, type AppEnv } from '../auth';
import { readBody } from '../http';
import { getStorage } from '../storage';
import {
  cancelBatch,
  cancelTask,
  claimTask,
  createTasks,
  failTask,
  getTaskDetail,
  heartbeat,
  listRunners,
  listTasks,
  processAnswer,
  registerRunner,
  retryTask,
  runnerQueue,
  uploadPdf
} from '../services/tasks';

export const taskRoutes = new Hono<AppEnv>();
for (const p of ['/tasks', '/tasks/*', '/runner/*', '/runners']) taskRoutes.use(p, requireActive);

taskRoutes.post('/tasks', async (c) => {
  const input = await readBody(c, createTasksInput);
  // the Chrome that asked (its runner makes the resume with its own DeepSeek)
  return c.json(await createTasks(c.get('user'), input, c.req.header('x-runner-id') ?? null), 201);
});

taskRoutes.get('/tasks', async (c) => {
  const q = c.req.query();
  const rows = await listTasks(c.get('user'), {
    status: q.status,
    profileId: q.profileId,
    batchId: q.batchId,
    mine: q.mine === '1',
    todo: q.todo === '1',
    limit: q.limit ? Number(q.limit) : undefined,
    offset: q.offset ? Number(q.offset) : undefined
  });
  return c.json({ tasks: rows });
});

taskRoutes.post('/tasks/cancel-batch', async (c) => {
  const { batchId } = await readBody(c, z.object({ batchId: z.string().min(1).max(64) }));
  return c.json({ cancelled: await cancelBatch(c.get('user'), batchId) });
});

taskRoutes.get('/tasks/:id', async (c) => c.json({ task: await getTaskDetail(c.get('user'), c.req.param('id')) }));

taskRoutes.post('/tasks/:id/cancel', async (c) => {
  await cancelTask(c.get('user'), c.req.param('id'));
  return c.json({ ok: true });
});

/** Todo tab "Delete": drop this job for this profile, with its resume (and the job if nobody else uses it). */
taskRoutes.post('/tasks/discard-bulk', async (c) => {
  const { ids } = await readBody(c, z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }));
  const { discardTodos } = await import('../services/resumes');
  return c.json(await discardTodos(c.get('user'), ids));
});

taskRoutes.post('/tasks/:id/discard', async (c) => {
  const { discardTodo } = await import('../services/resumes');
  return c.json(await discardTodo(c.get('user'), c.req.param('id')));
});

taskRoutes.post('/tasks/:id/retry', async (c) => {
  await retryTask(c.get('user'), c.req.param('id'));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- runner (extension)

taskRoutes.get('/runners', async (c) => c.json({ runners: await listRunners(c.get('user')) }));

taskRoutes.post('/runner/register', async (c) => c.json(await registerRunner(c.get('user'), await readBody(c, runnerRegisterInput))));

taskRoutes.get('/runner/queue', async (c) => c.json(await runnerQueue(c.get('user'), c.req.query('runnerId') ?? '')));

taskRoutes.post('/runner/claim', async (c) => {
  const { runnerId } = await readBody(c, claimInput);
  return c.json({ task: await claimTask(c.get('user'), runnerId) });
});

taskRoutes.post('/runner/heartbeat', async (c) => c.json(await heartbeat(c.get('user'), await readBody(c, heartbeatInput))));

taskRoutes.post('/runner/tasks/:id/answer', async (c) =>
  c.json(await processAnswer(c.get('user'), c.req.param('id'), await readBody(c, answerInput)))
);

taskRoutes.post('/runner/tasks/:id/pdf', async (c) => c.json(await uploadPdf(c.get('user'), c.req.param('id'), await readBody(c, pdfInput))));

taskRoutes.post('/runner/tasks/:id/fail', async (c) => c.json(await failTask(c.get('user'), c.req.param('id'), await readBody(c, failInput))));

/** Debug: save the DeepSeek page HTML so selectors can be checked against the real page. */
taskRoutes.post('/runner/snapshot', async (c) => {
  const input = await readBody(c, snapshotInput);
  const safeLabel = input.label.replace(/[^a-z0-9-]+/gi, '-').toLowerCase() || 'snapshot';
  const key = `snapshots/${new Date().toISOString().slice(0, 10)}/${safeLabel}-${Date.now()}.html`;
  const header = `<!-- url: ${input.url.replace(/--/g, '')}\n state: ${JSON.stringify(input.state ?? null).replace(/--/g, '')} -->\n`;
  await getStorage().put(key, Buffer.from(header + input.html, 'utf8'));
  await getDb().insert(snapshots).values({ userId: c.get('user').id, label: safeLabel, url: input.url, fileKey: key });
  return c.json({ ok: true, key });
});
