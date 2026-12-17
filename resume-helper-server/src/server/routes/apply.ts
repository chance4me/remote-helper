import { Hono } from 'hono';
import { AppError, answerMemoryInput, applySessionInput, coverLetterInput, recipeInput, siteAccountInput, siteHost } from 'resume-helper-shared';
import { requireActive, type AppEnv } from '../auth';
import { readBody } from '../http';
import {
  applicationStatus,
  applyContext,
  getCoverLetter,
  saveCoverLetter,
  deleteMemory,
  deleteRecipe,
  getApplySession,
  getRecipes,
  listMemory,
  listRecipes,
  saveApplySession,
  saveMemory,
  saveRecipe,
  siteAccount,
  saveSiteAccount,
  listSiteAccounts,
  deleteSiteAccount
} from '../services/apply';

export const applyRoutes = new Hono<AppEnv>();
for (const p of ['/apply/*', '/recipes', '/recipes/*']) applyRoutes.use(p, requireActive);

const need = (v: string | undefined, name: string): string => {
  if (!v || !/^[0-9a-f-]{36}$/i.test(v)) throw new AppError('VALIDATION', `${name} is required.`);
  return v;
};

/** Job + company + profile data + resume made for this job + saved chat link. */
applyRoutes.get('/apply/context', async (c) => {
  const q = c.req.query();
  return c.json(await applyContext(c.get('user'), need(q.jobId, 'jobId'), need(q.profileId, 'profileId')));
});

applyRoutes.get('/apply/session', async (c) => {
  const q = c.req.query();
  return c.json({ session: await getApplySession(c.get('user'), need(q.jobId, 'jobId'), need(q.profileId, 'profileId')) });
});

applyRoutes.put('/apply/session', async (c) => c.json(await saveApplySession(c.get('user'), await readBody(c, applySessionInput))));

applyRoutes.get('/apply/application', async (c) => {
  const q = c.req.query();
  return c.json({ application: await applicationStatus(c.get('user'), need(q.jobId, 'jobId'), need(q.profileId, 'profileId')) });
});

applyRoutes.get('/apply/cover-letter', async (c) => {
  const q = c.req.query();
  return c.json({ coverLetter: await getCoverLetter(c.get('user'), need(q.jobId, 'jobId'), need(q.profileId, 'profileId')) });
});

applyRoutes.put('/apply/cover-letter', async (c) => c.json(await saveCoverLetter(c.get('user'), await readBody(c, coverLetterInput))));

applyRoutes.get('/apply/memory', async (c) => c.json({ memory: await listMemory(c.get('user'), need(c.req.query('profileId'), 'profileId')) }));

applyRoutes.post('/apply/memory', async (c) => c.json(await saveMemory(c.get('user'), await readBody(c, answerMemoryInput))));

applyRoutes.delete('/apply/memory/:id', async (c) =>
  c.json(await deleteMemory(c.get('user'), need(c.req.query('profileId'), 'profileId'), c.req.param('id')))
);

/** ?keys=host:boards.greenhouse.io,platform:greenhouse → matching recipes, most specific first. */
applyRoutes.get('/apply/account', async (c) => {
  const q = c.req.query();
  const host = siteHost.safeParse(q.host ?? '');
  if (!host.success) throw new AppError('VALIDATION', 'Not a site host.');
  return c.json(await siteAccount(c.get('user'), need(q.profileId, 'profileId'), host.data));
});
applyRoutes.put('/apply/account', async (c) => c.json(await saveSiteAccount(c.get('user'), await readBody(c, siteAccountInput))));
applyRoutes.get('/apply/accounts', async (c) => c.json({ accounts: await listSiteAccounts(c.get('user'), need(c.req.query('profileId'), 'profileId')) }));
applyRoutes.delete('/apply/account', async (c) => {
  const q = c.req.query();
  const host = siteHost.safeParse(q.host ?? '');
  if (!host.success) throw new AppError('VALIDATION', 'Not a site host.');
  return c.json(await deleteSiteAccount(c.get('user'), need(q.profileId, 'profileId'), host.data));
});

applyRoutes.get('/recipes', async (c) => {
  const keys = (c.req.query('keys') ?? '').split(',').map((k) => k.trim()).filter(Boolean);
  return c.json({ recipes: keys.length ? await getRecipes(keys) : await listRecipes() });
});

applyRoutes.put('/recipes', async (c) => c.json({ recipe: await saveRecipe(c.get('user'), await readBody(c, recipeInput)) }));

applyRoutes.delete('/recipes/:id', async (c) => c.json(await deleteRecipe(c.get('user'), c.req.param('id'))));
