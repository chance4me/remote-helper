/**
 * Autofill (v3) on the server: apply context, apply chats, answer memory, shared form recipes.
 */
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError, isJobSpecific, questionKey, type FieldKind, type MemoryEntry, type RecipeData } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { answerMemory, applications, applySessions, coverLetters, formRecipes, resumeVersions, siteAccounts, users } from '../../db/schema';
import { audit, type UserRow } from '../auth';
import { decryptJson, encryptJson } from '../crypto';
import { getJob } from './jobs';
import { assertProfileAccess, sitePassword } from './profiles';

/** Everything the extension needs to start an apply chat for this job + profile. */
export async function applyContext(user: UserRow, jobId: string, profileId: string) {
  const profile = await assertProfileAccess(user, profileId);
  const job = await getJob(jobId);
  const db = getDb();
  const [resume] = await db
    .select({ id: resumeVersions.id, json: resumeVersions.json, pdfFileId: resumeVersions.pdfFileId, docxFileId: resumeVersions.docxFileId })
    .from(resumeVersions)
    .where(and(eq(resumeVersions.jobId, jobId), eq(resumeVersions.profileId, profileId)))
    .orderBy(desc(resumeVersions.createdAt))
    .limit(1);
  const [session] = await db
    .select({ chatUrl: applySessions.chatUrl, updatedAt: applySessions.updatedAt })
    .from(applySessions)
    .where(and(eq(applySessions.jobId, jobId), eq(applySessions.profileId, profileId)));
  const [cover] = await db
    .select({ text: coverLetters.text })
    .from(coverLetters)
    .where(and(eq(coverLetters.jobId, jobId), eq(coverLetters.profileId, profileId)));
  const c = job.companyInfo;
  return {
    coverLetter: cover?.text ?? null,
    job: {
      id: job.id,
      title: job.title,
      company: job.company,
      location: job.location,
      workModel: job.workModel,
      employmentType: job.employmentType,
      salaryText: job.salaryText,
      description: job.description,
      url: job.url,
      applyUrl: job.applyUrl
    },
    company: c
      ? {
          foundedYear: c.foundedYear,
          employeeMin: c.employeeMin,
          employeeMax: c.employeeMax,
          sizeRaw: c.sizeRaw,
          industry: c.industry,
          hqLocation: c.hqLocation,
          website: c.website,
          description: c.description
        }
      : null,
    profile: { id: profile.id, name: profile.name, email: profile.email, fields: decryptJson(profile.fieldsEnc) },
    resume: resume ?? null,
    session: session ?? null
  };
}

export async function getApplySession(user: UserRow, jobId: string, profileId: string) {
  await assertProfileAccess(user, profileId);
  const [s] = await getDb()
    .select({ chatUrl: applySessions.chatUrl, updatedAt: applySessions.updatedAt })
    .from(applySessions)
    .where(and(eq(applySessions.jobId, jobId), eq(applySessions.profileId, profileId)));
  return s ?? null;
}

export async function saveApplySession(user: UserRow, input: { jobId: string; profileId: string; chatUrl: string }) {
  await assertProfileAccess(user, input.profileId);
  await getJob(input.jobId);
  await getDb()
    .insert(applySessions)
    .values({ ...input, createdBy: user.id })
    .onConflictDoUpdate({
      target: [applySessions.jobId, applySessions.profileId],
      set: { chatUrl: input.chatUrl, updatedAt: new Date() }
    });
  return { ok: true };
}

/** Active application of this job + profile (for the extension's Mark applied / Cancel applied button). */
export async function applicationStatus(user: UserRow, jobId: string, profileId: string) {
  await assertProfileAccess(user, profileId);
  const [a] = await getDb()
    .select({ id: applications.id, status: applications.status, appliedAt: applications.appliedAt })
    .from(applications)
    .where(and(eq(applications.jobId, jobId), eq(applications.profileId, profileId), isNull(applications.deletedAt)));
  return a ?? null;
}

export async function getCoverLetter(user: UserRow, jobId: string, profileId: string) {
  await assertProfileAccess(user, profileId);
  const [c] = await getDb()
    .select({ text: coverLetters.text, updatedAt: coverLetters.updatedAt })
    .from(coverLetters)
    .where(and(eq(coverLetters.jobId, jobId), eq(coverLetters.profileId, profileId)));
  return c ?? null;
}

export async function saveCoverLetter(user: UserRow, input: { jobId: string; profileId: string; text: string }) {
  await assertProfileAccess(user, input.profileId);
  await getJob(input.jobId);
  const text = input.text.replace(/\r\n?/g, '\n');
  await getDb()
    .insert(coverLetters)
    .values({ jobId: input.jobId, profileId: input.profileId, text, updatedBy: user.id })
    .onConflictDoUpdate({ target: [coverLetters.jobId, coverLetters.profileId], set: { text, updatedBy: user.id, updatedAt: new Date() } });
  return { ok: true };
}

// ---------------------------------------------------------------- answer memory

export async function listMemory(user: UserRow, profileId: string): Promise<Array<MemoryEntry & { id: string; uses: number; updatedAt: Date }>> {
  await assertProfileAccess(user, profileId);
  const rows = await getDb().select().from(answerMemory).where(eq(answerMemory.profileId, profileId)).orderBy(desc(answerMemory.updatedAt));
  return rows.map((r) => ({
    id: r.id,
    questionKey: r.questionKey,
    question: r.question,
    kind: r.kind as FieldKind,
    answer: decryptJson(r.answerEnc).a ?? '',
    uses: r.uses,
    updatedAt: r.updatedAt
  }));
}

/** Save answers the human accepted or edited. Job-specific questions are skipped. */
export async function saveMemory(user: UserRow, input: { profileId: string; company: string; answers: Array<{ question: string; kind: FieldKind; answer: string }> }) {
  await assertProfileAccess(user, input.profileId);
  const db = getDb();
  let saved = 0;
  let skipped = 0;
  for (const a of input.answers) {
    if (isJobSpecific(a.question, input.company)) {
      skipped++;
      continue;
    }
    const key = questionKey(a.question, input.company);
    if (key.length < 2) {
      skipped++;
      continue;
    }
    await db
      .insert(answerMemory)
      .values({ profileId: input.profileId, questionKey: key, question: a.question, kind: a.kind, answerEnc: encryptJson({ a: a.answer }), updatedBy: user.id })
      .onConflictDoUpdate({
        target: [answerMemory.profileId, answerMemory.questionKey],
        set: { answerEnc: encryptJson({ a: a.answer }), kind: a.kind, question: a.question, uses: sql`${answerMemory.uses} + 1`, updatedBy: user.id, updatedAt: new Date() }
      });
    saved++;
  }
  return { saved, skipped };
}

export async function deleteMemory(user: UserRow, profileId: string, id: string) {
  await assertProfileAccess(user, profileId);
  const rows = await getDb()
    .delete(answerMemory)
    .where(and(eq(answerMemory.id, id), eq(answerMemory.profileId, profileId)))
    .returning({ id: answerMemory.id });
  return { deleted: rows.length };
}

// ---------------------------------------------------------------- recipes (shared)

export async function getRecipes(keys: string[]) {
  if (!keys.length) return [];
  const rows = await getDb().select().from(formRecipes).where(inArray(formRecipes.key, keys.slice(0, 10)));
  // most specific first, in the order asked
  return keys.map((k) => rows.find((r) => r.key === k)).filter((r): r is NonNullable<typeof r> => !!r);
}

export async function listRecipes() {
  return getDb()
    .select({
      id: formRecipes.id,
      key: formRecipes.key,
      name: formRecipes.name,
      version: formRecipes.version,
      data: formRecipes.data,
      updatedAt: formRecipes.updatedAt,
      updatedBy: users.email
    })
    .from(formRecipes)
    .leftJoin(users, eq(users.id, formRecipes.updatedBy))
    .orderBy(desc(formRecipes.updatedAt));
}

/** Anyone can train (create / update). baseVersion protects against overwriting someone else's newer save. */
export async function saveRecipe(user: UserRow, input: { key: string; name: string; data: RecipeData; baseVersion?: number }) {
  const db = getDb();
  const [current] = await db.select().from(formRecipes).where(eq(formRecipes.key, input.key));
  if (!current) {
    const [row] = await db.insert(formRecipes).values({ key: input.key, name: input.name, data: input.data, createdBy: user.id, updatedBy: user.id }).returning();
    await audit(user.id, 'recipe.create', 'recipe', row!.id, { key: input.key });
    return row!;
  }
  if (input.baseVersion !== undefined && input.baseVersion !== current.version) {
    throw new AppError('CONFLICT', 'Someone else saved this recipe meanwhile. Reload it and train again.');
  }
  const [row] = await db
    .update(formRecipes)
    .set({ data: input.data, name: input.name || current.name, version: current.version + 1, updatedBy: user.id, updatedAt: new Date() })
    .where(eq(formRecipes.id, current.id))
    .returning();
  await audit(user.id, 'recipe.update', 'recipe', current.id, { key: input.key, version: row!.version });
  return row!;
}

export async function deleteRecipe(user: UserRow, id: string) {
  if (user.role !== 'admin') throw new AppError('FORBIDDEN', 'Only an admin can delete recipes.');
  const rows = await getDb().delete(formRecipes).where(eq(formRecipes.id, id)).returning({ id: formRecipes.id, key: formRecipes.key });
  if (!rows.length) throw new AppError('NOT_FOUND', 'Recipe not found.');
  await audit(user.id, 'recipe.delete', 'recipe', id, { key: rows[0]!.key });
  return { deleted: 1 };
}

// ---------------------------------------------------------------- job-site accounts (Auto bid)

function accountView(a: typeof siteAccounts.$inferSelect) {
  return { host: a.host, status: a.status as 'created' | 'verified', createdAt: a.createdAt, lastUsedAt: a.lastUsedAt };
}

/** Email + password to sign up / sign in on one job site, and whether an account exists there already. */
export async function siteAccount(user: UserRow, profileId: string, host: string) {
  const p = await assertProfileAccess(user, profileId);
  const [a] = await getDb()
    .select()
    .from(siteAccounts)
    .where(and(eq(siteAccounts.profileId, profileId), eq(siteAccounts.host, host)));
  return { email: p.email, password: sitePassword(p), account: a ? accountView(a) : null };
}

export async function saveSiteAccount(user: UserRow, input: { profileId: string; host: string; status: 'created' | 'verified' }) {
  await assertProfileAccess(user, input.profileId);
  const now = new Date();
  const [row] = await getDb()
    .insert(siteAccounts)
    .values({ profileId: input.profileId, host: input.host, status: input.status, createdBy: user.id, lastUsedAt: now })
    .onConflictDoUpdate({
      target: [siteAccounts.profileId, siteAccounts.host],
      // never go back from verified to created
      set: { status: sql`case when ${siteAccounts.status} = 'verified' then 'verified' else excluded.status end`, lastUsedAt: now, updatedAt: now }
    })
    .returning();
  await audit(user.id, 'site_account.save', 'profile', input.profileId, { host: input.host, status: input.status });
  return { account: accountView(row!) };
}

export async function listSiteAccounts(user: UserRow, profileId: string) {
  await assertProfileAccess(user, profileId);
  const rows = await getDb().select().from(siteAccounts).where(eq(siteAccounts.profileId, profileId)).orderBy(desc(siteAccounts.updatedAt));
  return rows.map(accountView);
}

export async function deleteSiteAccount(user: UserRow, profileId: string, host: string) {
  await assertProfileAccess(user, profileId);
  await getDb()
    .delete(siteAccounts)
    .where(and(eq(siteAccounts.profileId, profileId), eq(siteAccounts.host, host)));
  return { ok: true };
}
