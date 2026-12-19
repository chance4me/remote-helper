import { Hono } from 'hono';
import { captureJobInput, jobPatch } from 'resume-helper-shared';
import { requireActive, type AppEnv } from '../auth';
import { readBody } from '../http';
import { z } from 'zod';
import { captureJob, getJob, knownHiringCafe, knownJobUrls, listJobs, updateJob } from '../services/jobs';
import { deleteJobs, dismissJob, dismissJobs, restoreJobs } from '../services/resumes';
import { jobsDeleteInput } from 'resume-helper-shared';

export const jobRoutes = new Hono<AppEnv>();
jobRoutes.use('/jobs', requireActive);
jobRoutes.use('/jobs/*', requireActive);

const num = (v: string | undefined) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));

jobRoutes.post('/jobs/capture', async (c) => {
  const input = await readBody(c, captureJobInput);
  const { job, created, merged } = await captureJob(c.get('user'), input);
  return c.json({ job, created, merged: !!merged }, created ? 201 : 200);
});

jobRoutes.get('/jobs', async (c) => {
  const q = c.req.query();
  const rows = await listJobs({
    q: q.q,
    site: q.site,
    company: q.company,
    from: q.from,
    to: q.to,
    workModel: q.workModel,
    foundedMin: num(q.foundedMin),
    foundedMax: num(q.foundedMax),
    employeesMin: num(q.employeesMin),
    employeesMax: num(q.employeesMax),
    includeUnknown: q.includeUnknown === '1' || q.includeUnknown === 'true',
    profileId: q.profileId || undefined,
    postedWithinDays: num(q.postedWithinDays),
    hideApplied: q.hideApplied === '1',
    hideGenerated: q.hideGenerated === '1',
    hideResumeDeleted: q.hideResumeDeleted === '1',
    onlyDeleted: q.onlyDeleted === '1',
    hideAppliedCompany: q.hideAppliedCompany === '1',
    hideQueued: q.hideQueued === '1',
    limit: num(q.limit),
    offset: num(q.offset)
  });
  return c.json({ jobs: rows });
});

jobRoutes.post('/jobs/known', async (c) => {
  const body = await readBody(
    c,
    z.object({
      urls: z.array(z.string().max(2000)).max(1000).optional().default([]),
      /** HiringCafe: its job ids and their apply links (the same job saved from Jobright counts) */
      hiringCafeIds: z.array(z.string().max(300)).max(1000).optional().default([]),
      applyUrls: z.array(z.string().max(2000)).max(1000).optional().default([])
    })
  );
  const hc = body.hiringCafeIds.length || body.applyUrls.length ? await knownHiringCafe(body.hiringCafeIds, body.applyUrls) : { knownIds: [], knownApply: [] };
  return c.json({ known: await knownJobUrls(body.urls), ...hc });
});

jobRoutes.post('/jobs/bulk-delete', async (c) => {
  const { ids, withResumes } = await readBody(c, jobsDeleteInput);
  return c.json(await deleteJobs(c.get('user'), ids, { withResumes }));
});

jobRoutes.get('/jobs/:id', async (c) => c.json({ job: await getJob(c.req.param('id')) }));

const jobIdsForProfile = z.object({ profileId: z.string().uuid(), ids: z.array(z.string().uuid()).min(1).max(500) });

/** Jobs tab "Delete": the selected jobs are marked deleted for this profile (like the Todo tab's Delete). */
jobRoutes.post('/jobs/dismiss-bulk', async (c) => {
  const { profileId, ids } = await readBody(c, jobIdsForProfile);
  return c.json(await dismissJobs(c.get('user'), ids, profileId));
});

/** Jobs tab "Show again": deleted jobs lose their mark for this profile and are listed again. */
jobRoutes.post('/jobs/restore-bulk', async (c) => {
  const { profileId, ids } = await readBody(c, jobIdsForProfile);
  return c.json(await restoreJobs(c.get('user'), ids, profileId));
});

/** Not bidding this job with this profile: its resumes / tasks go, the job stays marked deleted (hidden with "hide resume deleted"). */
jobRoutes.post('/jobs/:id/dismiss', async (c) => {
  const { profileId } = await readBody(c, z.object({ profileId: z.string().uuid() }));
  return c.json(await dismissJob(c.get('user'), c.req.param('id'), profileId));
});

jobRoutes.patch('/jobs/:id', async (c) => {
  const input = await readBody(c, jobPatch);
  return c.json({ job: await updateJob(c.req.param('id'), input) });
});
