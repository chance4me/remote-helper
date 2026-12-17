import { Hono } from 'hono';
import { AppError, PROFILE_FILE_FORMAT, joinPrompt, profileImportInput, profileInput, profilePatch, slugify, type ProfileFile } from 'resume-helper-shared';
import { z } from 'zod';
import { audit, requireActive, requireAdmin, type AppEnv } from '../auth';
import { listMemory, saveMemory } from '../services/apply';
import { parse, readBody } from '../http';
import {
  assertProfileAccess,
  createProfile,
  deleteProfile,
  listProfiles,
  listPromptVersions,
  profileFull,
  profileSummary,
  restorePromptVersion,
  updateProfile
} from '../services/profiles';

export const profileRoutes = new Hono<AppEnv>();
profileRoutes.use('/profiles', requireActive);
profileRoutes.use('/profiles/*', requireActive);

profileRoutes.get('/profiles', async (c) => {
  const rows = await listProfiles(c.get('user'));
  return c.json({ profiles: rows.map(profileSummary) });
});

profileRoutes.post('/profiles', requireAdmin, async (c) => {
  const input = await readBody(c, profileInput);
  const row = await createProfile(c.get('user'), { ...input, email: input.email ?? '' });
  return c.json({ profile: profileFull(row) }, 201);
});

/** Export profiles as a JSON file (admin): all profiles, or ?ids=a,b. Includes saved application answers. */
profileRoutes.get('/profiles/export', requireAdmin, async (c) => {
  const ids = (c.req.query('ids') ?? '').split(',').filter(Boolean);
  const all = await listProfiles(c.get('user'));
  const chosen = ids.length ? all.filter((p) => ids.includes(p.id)) : all;
  if (!chosen.length) throw new AppError('NOT_FOUND', 'No profiles to export.');
  const profiles = [];
  for (const p of chosen) {
    const full = profileFull(p);
    const answers = (await listMemory(c.get('user'), p.id)).map((m) => ({ question: m.question, kind: m.kind, answer: m.answer }));
    profiles.push({ name: full.name, email: full.email, color: full.color, status: full.status as 'active' | 'paused', fields: full.fields, experience: full.experience, prompt: full.prompt, answers });
  }
  const file: ProfileFile = { format: PROFILE_FILE_FORMAT, version: 1, exportedAt: new Date().toISOString(), profiles };
  const name = chosen.length === 1 ? slugify(chosen[0]!.name, 40) || 'profile' : `profiles-${chosen.length}`;
  await audit(c.get('user').id, 'profile.export', 'profile', null, { count: chosen.length });
  c.header('content-disposition', `attachment; filename="${name}.json"`);
  return c.json(file);
});

/** Import a profile JSON file (made by Export). mode=update overwrites a profile with the same name. */
profileRoutes.post('/profiles/import', requireAdmin, async (c) => {
  const { file, mode } = await readBody(c, profileImportInput);
  const user = c.get('user');
  const existing = await listProfiles(user);
  const results: Array<{ name: string; ok: boolean; id?: string; action?: 'created' | 'updated'; answers?: number; error?: string }> = [];
  for (const entry of file.profiles) {
    try {
      const { answers, ...data } = entry;
      const same = mode === 'update' ? existing.find((p) => p.name.trim().toLowerCase() === entry.name.trim().toLowerCase()) : undefined;
      const row = same ? await updateProfile(user, same.id, data) : await createProfile(user, data);
      const saved = answers.length ? (await saveMemory(user, { profileId: row.id, company: '', answers })).saved : 0;
      results.push({ name: entry.name, ok: true, id: row.id, action: same ? 'updated' : 'created', answers: saved });
    } catch (err) {
      results.push({ name: entry.name, ok: false, error: (err as Error).message });
    }
  }
  return c.json({ results });
});

profileRoutes.get('/profiles/:id', async (c) => {
  const p = await assertProfileAccess(c.get('user'), c.req.param('id'));
  return c.json({ profile: profileFull(p) });
});

profileRoutes.patch('/profiles/:id', requireAdmin, async (c) => {
  const input = await readBody(c, profilePatch);
  const row = await updateProfile(c.get('user'), c.req.param('id'), input);
  return c.json({ profile: profileFull(row) });
});

profileRoutes.delete('/profiles/:id', requireAdmin, async (c) => {
  await deleteProfile(c.get('user'), c.req.param('id'));
  return c.json({ ok: true });
});

profileRoutes.get('/profiles/:id/prompt-versions', async (c) => {
  await assertProfileAccess(c.get('user'), c.req.param('id'));
  return c.json({ versions: await listPromptVersions(c.req.param('id')) });
});

profileRoutes.post('/profiles/:id/prompt-versions/:version/restore', requireAdmin, async (c) => {
  const version = Number(c.req.param('version'));
  if (!Number.isInteger(version)) throw new AppError('VALIDATION', 'Bad version.');
  const row = await restorePromptVersion(c.get('user'), c.req.param('id'), version);
  return c.json({ profile: profileFull(row) });
});

const previewInput = z.object({
  title: z.string().default('Sample Job Title'),
  company: z.string().default('Sample Company'),
  description: z.string().default('Sample job description.'),
  url: z.string().default(''),
  /** Optional: preview an edited prompt before saving it. */
  prompt: z.string().optional()
});

/** Shows exactly what will be sent to DeepSeek (same function as real tasks). */
profileRoutes.post('/profiles/:id/prompt-preview', async (c) => {
  const p = await assertProfileAccess(c.get('user'), c.req.param('id'));
  const input = parse(previewInput, await c.req.json().catch(() => ({})));
  return c.json({ text: joinPrompt(input.prompt ?? p.prompt, input) });
});
