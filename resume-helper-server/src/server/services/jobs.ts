import { and, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { AppError, applyUrlKey, applyUrlNeedle, jobrightJobId, normalizeCompany, normalizeJobUrl, siteTerms, type CaptureJobInput } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { agentClaims, applications, companies, jobAliases, jobHistory, jobs, resumeDeletions, tasks } from '../../db/schema';
import type { UserRow } from '../auth';
import { sha256 } from '../crypto';
import { CLAIM_HOURS } from './agent';
import { companyHits, hitKey, type CompanyHit } from './company-applied';

export type JobRow = typeof jobs.$inferSelect;

/** The job applied to at the same company, as the Jobs list sends it (null = none). */
const companyAppliedOf = (h: CompanyHit | undefined) =>
  h ? { jobId: h.jobId, title: h.title, status: h.status, appliedAt: h.appliedAt?.toISOString() ?? null, count: h.count } : null;

async function upsertCompany(name: string, info: CaptureJobInput['companyInfo']): Promise<string | null> {
  const clean = name.trim();
  if (!clean || /^unknown company$/i.test(clean)) return null;
  const db = getDb();
  const nameNorm = normalizeCompany(clean) || clean.toLowerCase();
  const values = {
    name: clean,
    nameNorm,
    foundedYear: info?.foundedYear ?? null,
    employeeMin: info?.employeeMin ?? null,
    employeeMax: info?.employeeMax ?? null,
    sizeRaw: info?.sizeRaw ?? null,
    fundingStage: info?.fundingStage ?? null,
    industry: info?.industry ?? null,
    hqLocation: info?.hqLocation ?? null,
    website: info?.website ?? null,
    description: info?.description ?? null
  };
  const [existing] = await db.select().from(companies).where(eq(companies.nameNorm, nameNorm));
  if (!existing) {
    const [row] = await db.insert(companies).values(values).onConflictDoNothing().returning();
    if (row) return row.id;
    const [again] = await db.select().from(companies).where(eq(companies.nameNorm, nameNorm));
    return again?.id ?? null;
  }
  // Only fill/refresh fields we actually got; never erase known data with null.
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  for (const [k, v] of Object.entries(values)) {
    if (k === 'nameNorm' || k === 'name') continue;
    if (v !== null && v !== undefined && v !== '') patch[k] = v;
  }
  await db.update(companies).set(patch).where(eq(companies.id, existing.id));
  return existing.id;
}

function sourceIdFor(input: CaptureJobInput): string {
  if (input.source === 'jobright') {
    const id = input.sourceJobId || jobrightJobId(input.url);
    if (id) return id;
  }
  // HiringCafe's own job id (its job page address can change its words, the id does not)
  if (input.source === 'hiringcafe' && input.sourceJobId) return input.sourceJobId;
  if (input.url) return `url:${sha256(normalizeJobUrl(input.url).toLowerCase()).slice(0, 32)}`;
  return `manual:${sha256(`${input.title}|${input.company}|${input.description.slice(0, 4000)}`).slice(0, 32)}`;
}

/** `%`, `_` and `\` taken literally in an ILIKE pattern. */
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Jobs (of any source but `notSource`) whose apply link is the same job as this one (applyUrlKey: tracking parameters,
 * board hosts and "…/apply" do not count). The same Greenhouse / Lever / Workday job is on Jobright and HiringCafe.
 */
async function jobsWithApplyUrl(applyUrls: string[], notSource?: string): Promise<Array<{ row: Pick<JobRow, 'id' | 'applyUrl' | 'source'>; key: string }>> {
  const needles = [...new Set(applyUrls.map((u) => applyUrlNeedle(u)).filter((n): n is string => !!n))];
  if (!needles.length) return [];
  const where: SQL[] = [or(...needles.map((n) => ilike(jobs.applyUrl, `%${likeText(n)}%`)))!];
  if (notSource) where.push(sql`${jobs.source} <> ${notSource}`);
  const rows = await getDb()
    .select({ id: jobs.id, applyUrl: jobs.applyUrl, source: jobs.source })
    .from(jobs)
    .where(and(...where))
    .limit(2000);
  return rows.map((row) => ({ row, key: applyUrlKey(row.applyUrl) ?? '' })).filter((r) => r.key);
}

/** Create or update a job (same source + id = same row; the same apply link from another board = that row). */
export async function captureJob(user: UserRow, input: CaptureJobInput): Promise<{ job: JobRow; created: boolean; merged?: boolean }> {
  const db = getDb();
  const company = (input.company || input.companyInfo?.name || '').trim() || 'Unknown company';
  const companyId = await upsertCompany(company, input.companyInfo ? { ...input.companyInfo, name: company } : null);
  const sourceJobId = sourceIdFor(input);
  const values = {
    source: input.source,
    sourceJobId,
    url: input.url ? normalizeJobUrl(input.url) : '',
    applyUrl: input.applyUrl ?? null,
    companyId,
    company,
    title: input.title.trim(),
    description: input.description.replace(/\r\n?/g, '\n').trim(),
    location: input.location ?? null,
    workModel: input.workModel ?? null,
    employmentType: input.employmentType ?? null,
    seniority: input.seniority ?? null,
    salaryText: input.salaryText ?? null,
    postedAt: input.postedAt ? new Date(input.postedAt) : null,
    capturedBy: user.id
  };
  const [existing] = await db.select().from(jobs).where(and(eq(jobs.source, input.source), eq(jobs.sourceJobId, sourceJobId)));
  if (existing) {
    const { capturedBy: _ignored, ...rest } = values;
    const [row] = await db
      .update(jobs)
      .set({ ...rest, updatedAt: new Date() })
      .where(eq(jobs.id, existing.id))
      .returning();
    return { job: row!, created: false };
  }
  // the same job saved from another board (Jobright / HiringCafe): kept once; only what it lacks is added. This
  // board's id is remembered for it (job_aliases): its next fetch knows the job without reading its page again
  if (input.source !== 'manual') {
    const [alias] = await db
      .select({ jobId: jobAliases.jobId })
      .from(jobAliases)
      .where(and(eq(jobAliases.source, input.source), eq(jobAliases.sourceJobId, sourceJobId)));
    const key = applyUrlKey(input.applyUrl);
    const twinId = alias?.jobId ?? (key ? (await jobsWithApplyUrl([input.applyUrl!], input.source)).find((r) => r.key === key)?.row.id : undefined);
    const [old] = twinId ? await db.select().from(jobs).where(eq(jobs.id, twinId)) : [];
    if (old) {
      if (!alias) await db.insert(jobAliases).values({ source: input.source, sourceJobId, jobId: old.id }).onConflictDoNothing();
      const fill: Record<string, unknown> = {};
      for (const k of ['location', 'workModel', 'employmentType', 'seniority', 'salaryText', 'postedAt', 'companyId'] as const) {
        if ((old[k] === null || old[k] === '') && values[k] !== null && values[k] !== undefined) fill[k] = values[k];
      }
      // a description much longer than the saved one (a search card's few lines) is the better one
      if (values.description.length > (old.description?.length ?? 0) * 2 && values.description.length > 400) fill.description = values.description;
      if (!Object.keys(fill).length) return { job: old, created: false, merged: true };
      const [row] = await db
        .update(jobs)
        .set({ ...fill, updatedAt: new Date() })
        .where(eq(jobs.id, old.id))
        .returning();
      return { job: row!, created: false, merged: true };
    }
  }
  const [row] = await db.insert(jobs).values(values).returning();
  return { job: row!, created: true };
}

export async function getJob(id: string) {
  const [row] = await getDb()
    .select({ job: jobs, companyInfo: companies })
    .from(jobs)
    .leftJoin(companies, eq(companies.id, jobs.companyId))
    .where(eq(jobs.id, id));
  if (!row) throw new AppError('NOT_FOUND', 'Job not found.');
  return { ...row.job, companyInfo: row.companyInfo };
}

export async function updateJob(id: string, patch: { title?: string; company?: string; description?: string; applyUrl?: string | null }) {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.title !== undefined) set.title = patch.title.trim();
  if (patch.company !== undefined) {
    set.company = patch.company.trim() || 'Unknown company';
    // the company row follows the name (its founded year / size, and "the same company" checks)
    set.companyId = await upsertCompany(set.company as string, null);
  }
  if (patch.description !== undefined) set.description = patch.description.replace(/\r\n?/g, '\n').trim();
  if (patch.applyUrl !== undefined) set.applyUrl = patch.applyUrl;
  const [row] = await getDb().update(jobs).set(set).where(eq(jobs.id, id)).returning();
  if (!row) throw new AppError('NOT_FOUND', 'Job not found.');
  return row;
}

export interface JobFilters {
  q?: string;
  /** Application site: "greenhouse", "ashby"… or any part of the apply link's address. */
  site?: string;
  company?: string;
  from?: string;
  to?: string;
  foundedMin?: number;
  foundedMax?: number;
  employeesMin?: number;
  employeesMax?: number;
  includeUnknown?: boolean;
  workModel?: string;
  /** Per-profile view: status columns + hide filters need a profile. */
  profileId?: string;
  postedWithinDays?: number;
  hideApplied?: boolean;
  hideGenerated?: boolean;
  /** Hide jobs whose resume for this profile was deleted (and no new one was made). */
  hideResumeDeleted?: boolean;
  /** Only the jobs deleted for this profile (the Jobs tab's "Show deleted"). */
  onlyDeleted?: boolean;
  /** Hide every job of a company this profile already applied to. */
  hideAppliedCompany?: boolean;
  /** Hide the jobs in an Auto bid line for this profile (they are in the Auto bid tab: claimed, not given up). */
  hideQueued?: boolean;
  limit?: number;
  offset?: number;
}

export async function listJobs(f: JobFilters) {
  const where: SQL[] = [];
  if (f.q) {
    const like = `%${f.q.trim()}%`;
    where.push(or(ilike(jobs.title, like), ilike(jobs.company, like), ilike(jobs.description, like), ilike(jobs.applyUrl, like))!);
  }
  if (f.site?.trim()) where.push(or(...siteTerms(f.site).map((t) => ilike(jobs.applyUrl, `%${t}%`)))!);
  if (f.company) where.push(ilike(jobs.company, `%${f.company.trim()}%`));
  if (f.from) where.push(gte(jobs.createdAt, new Date(f.from)));
  if (f.to) where.push(lte(jobs.createdAt, new Date(f.to)));
  if (f.workModel) where.push(ilike(jobs.workModel, `%${f.workModel}%`));
  const unknownOk = (col: AnyPgColumn) => (f.includeUnknown ? sql`(${col} is null) or ` : sql``);
  if (f.foundedMin !== undefined) where.push(sql`(${unknownOk(companies.foundedYear)}${companies.foundedYear} >= ${f.foundedMin})`);
  if (f.foundedMax !== undefined) where.push(sql`(${unknownOk(companies.foundedYear)}${companies.foundedYear} <= ${f.foundedMax})`);
  if (f.employeesMin !== undefined) where.push(sql`(${unknownOk(companies.employeeMin)}${companies.employeeMin} >= ${f.employeesMin})`);
  if (f.employeesMax !== undefined) where.push(sql`(${unknownOk(companies.employeeMax)}${companies.employeeMax} <= ${f.employeesMax})`);
  if (f.postedWithinDays !== undefined && f.postedWithinDays > 0) {
    where.push(sql`coalesce(${jobs.postedAt}, ${jobs.createdAt}) >= now() - (${f.postedWithinDays} * interval '1 day')`);
  }
  if (f.profileId && f.hideApplied) {
    where.push(sql`not exists (select 1 from ${applications} a where a.job_id = ${jobs.id} and a.profile_id = ${f.profileId} and a.deleted_at is null)`);
    // applied before, even when that application was deleted later
    where.push(sql`not exists (select 1 from ${jobHistory} h where h.job_id = ${jobs.id} and h.profile_id = ${f.profileId} and h.applied_at is not null)`);
  }
  if (f.profileId && f.hideAppliedCompany) {
    where.push(
      sql`not exists (select 1 from ${applications} a join ${jobs} j2 on j2.id = a.job_id
        where a.profile_id = ${f.profileId} and a.deleted_at is null and lower(trim(j2.company)) = lower(trim(${jobs.company})))`
    );
  }
  if (f.profileId && f.hideGenerated) {
    where.push(
      sql`not exists (select 1 from ${tasks} t where t.job_id = ${jobs.id} and t.profile_id = ${f.profileId} and (t.status in ('queued','running') or (t.status in ('ready','needs_review') and t.resume_version_id is not null)))`
    );
    // a resume was made before, even when it was deleted later
    where.push(sql`not exists (select 1 from ${jobHistory} h where h.job_id = ${jobs.id} and h.profile_id = ${f.profileId} and h.resumed_at is not null)`);
  }

  if (f.profileId && f.hideQueued) {
    where.push(
      sql`not exists (select 1 from ${agentClaims} c where c.job_id = ${jobs.id} and c.profile_id = ${f.profileId}
        and c.gave_up_at is null and c.claimed_at >= now() - (${CLAIM_HOURS} * interval '1 hour'))`
    );
  }

  // the Jobs tab's "Show deleted": only the jobs deleted for this profile
  if (f.profileId && f.onlyDeleted) {
    where.push(sql`exists (select 1 from ${resumeDeletions} d where d.job_id = ${jobs.id} and d.profile_id = ${f.profileId})`);
  }
  if (f.profileId && f.hideResumeDeleted) {
    where.push(sql`not exists (select 1 from ${resumeDeletions} d where d.job_id = ${jobs.id} and d.profile_id = ${f.profileId})`);
  }

  const rows = await getDb()
    .select({
      id: jobs.id,
      source: jobs.source,
      url: jobs.url,
      applyUrl: jobs.applyUrl,
      title: jobs.title,
      company: jobs.company,
      location: jobs.location,
      workModel: jobs.workModel,
      salaryText: jobs.salaryText,
      postedAt: jobs.postedAt,
      createdAt: jobs.createdAt,
      foundedYear: companies.foundedYear,
      employeeMin: companies.employeeMin,
      employeeMax: companies.employeeMax,
      sizeRaw: companies.sizeRaw,
      descriptionLength: sql<number>`length(${jobs.description})`
    })
    .from(jobs)
    .leftJoin(companies, eq(companies.id, jobs.companyId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(jobs.createdAt))
    .limit(Math.min(f.limit ?? 100, 500))
    .offset(f.offset ?? 0);
  if (!f.profileId || !rows.length)
    return rows.map((r) => ({ ...r, taskStatus: null, taskId: null, applicationStatus: null, resumeDeleted: false, resumedBefore: false, appliedBefore: false, companyApplied: null, autoBidFailed: null }));

  // Status of each job for this profile: latest resume task + application.
  const ids = rows.map((r) => r.id);
  const db = getDb();
  const taskRows = await db
    .select({ jobId: tasks.jobId, id: tasks.id, status: tasks.status, resumeVersionId: tasks.resumeVersionId })
    .from(tasks)
    .where(and(inArray(tasks.jobId, ids), eq(tasks.profileId, f.profileId)))
    .orderBy(desc(tasks.createdAt));
  const appRows = await db
    .select({ jobId: applications.jobId, status: applications.status })
    .from(applications)
    .where(and(inArray(applications.jobId, ids), eq(applications.profileId, f.profileId), isNull(applications.deletedAt)));
  const latestTask = new Map<string, { id: string; status: string }>();
  for (const t of taskRows) {
    // a finished task whose resume was deleted does not count ("Resume ready" would be a lie)
    if ((t.status === 'ready' || t.status === 'needs_review') && !t.resumeVersionId) continue;
    if (!latestTask.has(t.jobId)) latestTask.set(t.jobId, t);
  }
  const appByJob = new Map(appRows.map((a) => [a.jobId, a.status]));
  const deletedRows = await db
    .select({ jobId: resumeDeletions.jobId })
    .from(resumeDeletions)
    .where(and(inArray(resumeDeletions.jobId, ids), eq(resumeDeletions.profileId, f.profileId)));
  const deleted = new Set(deletedRows.map((d) => d.jobId));
  const history = await db
    .select()
    .from(jobHistory)
    .where(and(inArray(jobHistory.jobId, ids), eq(jobHistory.profileId, f.profileId)));
  const hist = new Map(history.map((h) => [h.jobId, h]));
  // one application per company: this profile applied to the job's company with another job (the Auto agent
  // leaves such jobs, the Jobs tab marks them)
  const profileId = f.profileId;
  const hits = await companyHits(rows.map((r) => ({ profileId, jobId: r.id, company: r.company })));
  // the Auto agent gave up on these jobs (back from the Auto bid tab): the reason, shown in the Jobs tab
  const gaveUp = await db
    .select({ jobId: agentClaims.jobId, reason: agentClaims.gaveUpReason })
    .from(agentClaims)
    .where(and(inArray(agentClaims.jobId, ids), eq(agentClaims.profileId, profileId), sql`${agentClaims.gaveUpAt} is not null`));
  const gaveUpBy = new Map(gaveUp.map((g) => [g.jobId, g.reason || 'Auto bid gave up on this job.']));
  return rows.map((r) => ({
    ...r,
    taskStatus: latestTask.get(r.id)?.status ?? null,
    taskId: latestTask.get(r.id)?.id ?? null,
    applicationStatus: appByJob.get(r.id) ?? null,
    resumeDeleted: deleted.has(r.id),
    /** A resume was made / it was applied with this profile at some time (also when deleted since). */
    resumedBefore: !!hist.get(r.id)?.resumedAt,
    appliedBefore: !!hist.get(r.id)?.appliedAt,
    companyApplied: companyAppliedOf(hits.get(hitKey(profileId, r.id))),
    /** The Auto agent gave up on it (the reason): no agent picks it again; a person may send it again. */
    autoBidFailed: gaveUpBy.get(r.id) ?? null
  }));
}

/**
 * HiringCafe jobs already saved: by HiringCafe's own id, or by their apply link (the same job saved from Jobright).
 * Returns the ids and apply links given that are known.
 */
export async function knownHiringCafe(ids: string[], applyUrls: string[]): Promise<{ knownIds: string[]; knownApply: string[] }> {
  const knownIds = ids.length ? await knownSourceIds('hiringcafe', ids) : [];
  const saved = new Set((await jobsWithApplyUrl(applyUrls)).map((r) => r.key));
  const knownApply = applyUrls.filter((u) => {
    const k = applyUrlKey(u);
    return !!k && saved.has(k);
  });
  return { knownIds, knownApply };
}

/** Which of these Jobright URLs are already saved on the server? */
export async function knownJobUrls(urls: string[]): Promise<string[]> {
  const byId = new Map<string, string>();
  for (const u of urls) {
    const id = jobrightJobId(u);
    if (id) byId.set(id, u);
  }
  if (!byId.size) return [];
  return (await knownSourceIds('jobright', [...byId.keys()])).map((id) => byId.get(id)!).filter(Boolean);
}

/** The ids of this board that are saved: as its own jobs, or as the same job saved from another board (job_aliases). */
async function knownSourceIds(source: string, ids: string[]): Promise<string[]> {
  const db = getDb();
  const [own, aliases] = await Promise.all([
    db.select({ id: jobs.sourceJobId }).from(jobs).where(and(eq(jobs.source, source), inArray(jobs.sourceJobId, ids))),
    db.select({ id: jobAliases.sourceJobId }).from(jobAliases).where(and(eq(jobAliases.source, source), inArray(jobAliases.sourceJobId, ids)))
  ]);
  return [...new Set([...own, ...aliases].map((r) => r.id))];
}
