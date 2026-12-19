import { Hono } from 'hono';
import { AppError } from 'resume-helper-shared';
import type { AppEnv } from './auth';
import { handleError } from './http';
import { adminRoutes } from './routes/admin';
import { agentRoutes } from './routes/agent';
import { applicationRoutes } from './routes/applications';
import { applyRoutes } from './routes/apply';
import { authRoutes } from './routes/auth';
import { deviceRoutes } from './routes/devices';
import { resumeRoutes } from './routes/resumes';
import { jobRoutes } from './routes/jobs';
import { profileRoutes } from './routes/profiles';
import { taskRoutes } from './routes/tasks';
import { runMaintenance } from './services/maintenance';

export const app = new Hono<AppEnv>().basePath('/api');

// The extension calls the API from chrome-extension:// pages; allow that (and same-origin dashboard).
app.use('*', async (c, next) => {
  const origin = c.req.header('origin');
  if (origin?.startsWith('chrome-extension://')) {
    c.header('access-control-allow-origin', origin);
    c.header('access-control-allow-headers', 'authorization, content-type');
    c.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    c.header('vary', 'origin');
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
  }
  await next();
});

app.get('/health', (c) => c.json({ ok: true, time: new Date().toISOString() }));

app.route('/', authRoutes);
app.route('/', adminRoutes);
app.route('/', deviceRoutes);
app.route('/', profileRoutes);
app.route('/', jobRoutes);
app.route('/', taskRoutes);
app.route('/', resumeRoutes);
app.route('/', applicationRoutes);
app.route('/', applyRoutes);
app.route('/', agentRoutes);

/** For Vercel Schedules later. Locally the worker calls runMaintenance() directly. */
app.post('/cron/tick', async (c) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || c.req.header('x-cron-secret') !== secret) throw new AppError('UNAUTHORIZED');
  return c.json(await runMaintenance());
});

app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'API route not found.' } }, 404));
app.onError(handleError);
