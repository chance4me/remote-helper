import { Hono } from 'hono';
import { AppError, agentClaimInput, agentDefaultLimitInput, agentProfileLimitInput, autobidSiteInput, autobidSitePatch } from 'resume-helper-shared';
import { requireActive, requireAdmin, type AppEnv } from '../auth';
import { readBody } from '../http';
import {
  appliedSince,
  claimJobs,
  createSite,
  deleteSite,
  listLimits,
  listSites,
  setDefaultDailyLimit,
  setProfileDailyLimit,
  updateSite
} from '../services/agent';

/**
 * The Auto agent (docs/PLAN-v6-agent.md): the site list (admin edits, everyone reads), job claims, today's count,
 * the daily limit (admin sets a default and a profile's own; everyone reads the ones of their profiles).
 */
export const agentRoutes = new Hono<AppEnv>();
for (const p of ['/autobid-sites', '/autobid-sites/*', '/agent/*']) agentRoutes.use(p, requireActive);

agentRoutes.get('/autobid-sites', async (c) => c.json(await listSites(c.req.query('stats') === '1')));
agentRoutes.post('/autobid-sites', requireAdmin, async (c) => c.json({ site: await createSite(c.get('user'), await readBody(c, autobidSiteInput)) }, 201));
agentRoutes.patch('/autobid-sites/:id', requireAdmin, async (c) => c.json({ site: await updateSite(c.get('user'), c.req.param('id'), await readBody(c, autobidSitePatch)) }));
agentRoutes.delete('/autobid-sites/:id', requireAdmin, async (c) => c.json(await deleteSite(c.get('user'), c.req.param('id'))));

agentRoutes.post('/agent/claim', async (c) => c.json(await claimJobs(c.get('user'), c.req.header('x-runner-id') ?? '', await readBody(c, agentClaimInput))));
agentRoutes.get('/agent/today', async (c) => {
  const profileId = c.req.query('profileId');
  if (!profileId || !/^[0-9a-f-]{36}$/i.test(profileId)) throw new AppError('VALIDATION', 'profileId is required.');
  return c.json(await appliedSince(c.get('user'), profileId, c.req.query('since')));
});

agentRoutes.get('/agent/limits', async (c) => c.json(await listLimits(c.get('user'), c.req.query('since'))));
agentRoutes.put('/agent/limits', requireAdmin, async (c) => c.json(await setDefaultDailyLimit(c.get('user'), await readBody(c, agentDefaultLimitInput))));
agentRoutes.put('/agent/limits/:profileId', requireAdmin, async (c) =>
  c.json(await setProfileDailyLimit(c.get('user'), c.req.param('profileId'), await readBody(c, agentProfileLimitInput)))
);
