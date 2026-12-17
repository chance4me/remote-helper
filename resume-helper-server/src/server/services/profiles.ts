import { and, asc, eq, inArray, isNull, like, ne, sql } from 'drizzle-orm';
import {
  AppError,
  PROFILE_COLORS,
  pickProfileFields,
  profileLocation,
  slugify,
  uniqueName,
  type ExperienceFact,
  type ProfileContact
} from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { files, profileAssignments, profiles, promptVersions, resumeVersions, users } from '../../db/schema';
import type { UserRow } from '../auth';
import { audit } from '../auth';
import { decryptJson, encryptJson } from '../crypto';
import { getStorage } from '../storage';

export type ProfileRow = typeof profiles.$inferSelect;

export async function assignedProfileIds(userId: string): Promise<string[]> {
  const rows = await getDb().select({ id: profileAssignments.profileId }).from(profileAssignments).where(eq(profileAssignments.userId, userId));
  return rows.map((r) => r.id);
}

export async function canAccessProfile(user: UserRow, profileId: string): Promise<boolean> {
  if (user.role === 'admin') return true;
  const [row] = await getDb()
    .select()
    .from(profileAssignments)
    .where(and(eq(profileAssignments.userId, user.id), eq(profileAssignments.profileId, profileId)));
  return !!row;
}

export async function assertProfileAccess(user: UserRow, profileId: string): Promise<ProfileRow> {
  const [p] = await getDb().select().from(profiles).where(and(eq(profiles.id, profileId), isNull(profiles.deletedAt)));
  if (!p) throw new AppError('NOT_FOUND', 'Profile not found.');
  if (!(await canAccessProfile(user, profileId))) throw new AppError('FORBIDDEN', 'This profile is not assigned to you.');
  return p;
}

export function profileSummary(p: ProfileRow) {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    email: p.email,
    color: p.color,
    status: p.status,
    hasPrompt: p.prompt.trim().length > 0,
    hasSitePassword: !!p.sitePasswordEnc,
    promptVersion: p.promptVersion,
    updatedAt: p.updatedAt
  };
}

export function profileFull(p: ProfileRow) {
  return { ...profileSummary(p), fields: decryptJson(p.fieldsEnc), experience: p.experience, prompt: p.prompt };
}

export function profileContact(p: ProfileRow): ProfileContact {
  const fields = decryptJson(p.fieldsEnc);
  return { name: p.name, email: p.email, phone: fields.phone ?? '', location: profileLocation(fields) };
}

export async function listProfiles(user: UserRow) {
  const db = getDb();
  if (user.role === 'admin') {
    return db.select().from(profiles).where(isNull(profiles.deletedAt)).orderBy(asc(profiles.name));
  }
  const ids = await assignedProfileIds(user.id);
  if (!ids.length) return [];
  return db
    .select()
    .from(profiles)
    .where(and(inArray(profiles.id, ids), isNull(profiles.deletedAt)))
    .orderBy(asc(profiles.name));
}

async function uniqueSlug(name: string, exceptId?: string): Promise<string> {
  const db = getDb();
  return uniqueName(slugify(name, 40), async (candidate) => {
    const where = exceptId ? and(eq(profiles.slug, candidate), ne(profiles.id, exceptId)) : eq(profiles.slug, candidate);
    const [row] = await db.select({ id: profiles.id }).from(profiles).where(where);
    return !!row;
  });
}

/**
 * The profile got a new name: its resume folder follows ("resumes/<old-slug>/…" -> "resumes/<new-slug>/…"),
 * on disk and in the database (resume folders and file keys). Returns the new slug.
 */
async function renameResumeFolder(profileId: string, oldSlug: string, newName: string): Promise<string> {
  const slug = await uniqueSlug(newName, profileId);
  if (slug === oldSlug) return slug;
  const from = `resumes/${oldSlug}`;
  const to = `resumes/${slug}`;
  const storage = getStorage();
  const moved = await storage.moveFolder(from, to);
  try {
    const db = getDb();
    await db
      .update(resumeVersions)
      .set({ folder: sql`${to} || substr(${resumeVersions.folder}, ${from.length + 1})` })
      .where(and(eq(resumeVersions.profileId, profileId), like(resumeVersions.folder, `${from}/%`)));
    await db
      .update(files)
      .set({ key: sql`${to} || substr(${files.key}, ${from.length + 1})` })
      .where(like(files.key, `${from}/%`));
  } catch (e) {
    if (moved) await storage.moveFolder(to, from).catch(() => undefined); // keep disk and database the same
    throw e;
  }
  return slug;
}

export interface ProfileInputData {
  name?: string;
  email?: string;
  color?: string;
  status?: 'active' | 'paused';
  fields?: Record<string, unknown>;
  experience?: ExperienceFact[];
  prompt?: string;
  sitePassword?: string;
}

export async function createProfile(actor: UserRow, input: ProfileInputData & { name: string }): Promise<ProfileRow> {
  const db = getDb();
  const count = (await db.select({ id: profiles.id }).from(profiles)).length;
  const prompt = (input.prompt ?? '').replace(/\r\n?/g, '\n');
  const [row] = await db
    .insert(profiles)
    .values({
      slug: await uniqueSlug(input.name),
      name: input.name.trim(),
      email: (input.email ?? '').trim().toLowerCase(),
      color: input.color ?? PROFILE_COLORS[count % PROFILE_COLORS.length]!,
      status: input.status ?? 'active',
      fieldsEnc: encryptJson(pickProfileFields(input.fields)),
      sitePasswordEnc: input.sitePassword ? encryptJson({ p: input.sitePassword }) : '',
      experience: input.experience ?? [],
      prompt,
      promptVersion: prompt.trim() ? 1 : 0
    })
    .returning();
  if (prompt.trim()) {
    await db.insert(promptVersions).values({ profileId: row!.id, version: 1, body: prompt, createdBy: actor.id });
  }
  await audit(actor.id, 'profile.create', 'profile', row!.id, { name: row!.name });
  return row!;
}

export async function updateProfile(actor: UserRow, id: string, input: ProfileInputData): Promise<ProfileRow> {
  const db = getDb();
  const [current] = await db.select().from(profiles).where(and(eq(profiles.id, id), isNull(profiles.deletedAt)));
  if (!current) throw new AppError('NOT_FOUND', 'Profile not found.');
  const patch: Partial<typeof profiles.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) {
    patch.name = input.name.trim();
    // a new name: the folder of its resumes is renamed too
    if (patch.name && patch.name !== current.name) patch.slug = await renameResumeFolder(id, current.slug, patch.name);
  }
  if (input.email !== undefined) patch.email = input.email.trim().toLowerCase();
  if (input.color !== undefined) patch.color = input.color;
  if (input.status !== undefined) patch.status = input.status;
  if (input.experience !== undefined) patch.experience = input.experience;
  if (input.fields !== undefined) patch.fieldsEnc = encryptJson(pickProfileFields(input.fields));
  if (input.sitePassword !== undefined) patch.sitePasswordEnc = input.sitePassword ? encryptJson({ p: input.sitePassword }) : '';
  if (input.prompt !== undefined) {
    const prompt = input.prompt.replace(/\r\n?/g, '\n');
    if (prompt !== current.prompt) {
      patch.prompt = prompt;
      patch.promptVersion = current.promptVersion + 1;
      await db.insert(promptVersions).values({ profileId: id, version: current.promptVersion + 1, body: prompt, createdBy: actor.id });
    }
  }
  const [row] = await db.update(profiles).set(patch).where(eq(profiles.id, id)).returning();
  await audit(actor.id, 'profile.update', 'profile', id, { keys: Object.keys(input) }); // keys only, never values
  return row!;
}

export async function deleteProfile(actor: UserRow, id: string): Promise<void> {
  await getDb().update(profiles).set({ deletedAt: new Date() }).where(eq(profiles.id, id));
  await audit(actor.id, 'profile.delete', 'profile', id);
}

export async function listPromptVersions(profileId: string) {
  return getDb()
    .select({ version: promptVersions.version, body: promptVersions.body, createdAt: promptVersions.createdAt, createdBy: users.email })
    .from(promptVersions)
    .leftJoin(users, eq(users.id, promptVersions.createdBy))
    .where(eq(promptVersions.profileId, profileId))
    .orderBy(asc(promptVersions.version));
}

export async function restorePromptVersion(actor: UserRow, profileId: string, version: number): Promise<ProfileRow> {
  const [v] = await getDb()
    .select()
    .from(promptVersions)
    .where(and(eq(promptVersions.profileId, profileId), eq(promptVersions.version, version)));
  if (!v) throw new AppError('NOT_FOUND', 'Prompt version not found.');
  return updateProfile(actor, profileId, { prompt: v.body });
}

export async function setAssignments(actor: UserRow, userId: string, profileIds: string[]): Promise<void> {
  const db = getDb();
  await db.delete(profileAssignments).where(eq(profileAssignments.userId, userId));
  if (profileIds.length) {
    await db.insert(profileAssignments).values([...new Set(profileIds)].map((profileId) => ({ profileId, userId })));
  }
  await audit(actor.id, 'user.assign_profiles', 'user', userId, { profileIds });
}

/** The profile's job-site password (decrypted) or null. Only for the extension filling a sign-up / sign-in form. */
export function sitePassword(p: ProfileRow): string | null {
  return p.sitePasswordEnc ? (decryptJson(p.sitePasswordEnc).p ?? null) : null;
}
