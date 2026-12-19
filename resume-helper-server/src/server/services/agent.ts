/**
 * The Auto agent's server side (Version 6, docs/PLAN-v6-agent.md):
 *  - the site list (one list for everyone, edited by the admin): which apply links the agent may bid on;
 *  - claims: a job is handed to ONE computer per profile (two computers never bid the same job), and one job per
 *    company per profile (never a company the profile applied to, never a second job of a company being bid);
 *    a job in an Auto bid line (the agent's or a person's) stays claimed while it is there, and the Jobs tab hides it;
 *    a job the agent gave up on is back in the Jobs tab with the reason and is never picked by an agent again;
 *  - today's count: applications of a profile since the computer's midnight;
 *  - the daily limit: a default for every profile and a profile's own limit (set by the admin on the dashboard);
 *    the agent reads it with today's count, and a claim never hands out more than what is left of it.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { AppError, DAILY_LIMIT_DEFAULT, companyKey, effectiveDailyLimit, linkMatches, siteVerdict, uncoveredSites } from 'resume-helper-shared';
import type { z } from 'zod';
import type { agentClaimInput, agentHoldInput, agentReleaseInput, agentDefaultLimitInput, agentProfileLimitInput, autobidSiteInput, autobidSitePatch } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { agentClaims, appSettings, applications, autobidSites, jobs, profiles, users } from '../../db/schema';
import { type UserRow } from '../auth';
import { assertProfileAccess, listProfiles, type ProfileRow } from './profiles';
import { companyHits, hitKey } from './company-applied';

/** A claim not refreshed for this long may be taken by another computer (the first one stopped). */
export const CLAIM_HOURS = 12;
/** The dashboard's counts look at jobs saved in these last days. */
export const STATS_DAYS = 14;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SiteRow = typeof autobidSites.$inferSelect;

function publicSite(s: SiteRow & { updatedByEmail?: string | null }) {
  return {
    id: s.id,
    pattern: s.pattern,
    kind: s.kind === 'block' ? ('block' as const) : ('allow' as const),
    enabled: s.enabled,
    note: s.note,
    updatedAt: s.updatedAt,
    updatedBy: s.updatedByEmail ?? null
  };
}

/** The list (allow first, then block, A-Z). `stats`: matches among the last 14 days' jobs + the busiest uncovered sites. */
export async function listSites(stats: boolean) {
  const db = getDb();
  const rows = await db
    .select({ site: autobidSites, updatedByEmail: users.email })
    .from(autobidSites)
    .leftJoin(users, eq(users.id, autobidSites.updatedBy))
    .orderBy(asc(autobidSites.kind), asc(autobidSites.pattern));
  const sites = rows.map((r) => publicSite({ ...r.site, updatedByEmail: r.updatedByEmail }));
  if (!stats) return { sites };
  const recent = await db
    .select({ applyUrl: jobs.applyUrl })
    .from(jobs)
    .where(sql`${jobs.createdAt} >= now() - (${STATS_DAYS} * interval '1 day')`);
  const urls = recent.map((r) => r.applyUrl);
  return {
    sites: sites.map((s) => ({ ...s, matches: urls.filter((u) => !!u && linkMatches(u, s.pattern)).length })),
    days: STATS_DAYS,
    recentJobs: urls.length,
    allowedJobs: urls.filter((u) => siteVerdict(u, sites).allowed).length,
    suggestions: uncoveredSites(urls, sites)
  };
}

async function patternTaken(pattern: string, exceptId?: string) {
  const [row] = await getDb()
    .select({ id: autobidSites.id })
    .from(autobidSites)
    .where(and(eq(autobidSites.pattern, pattern), exceptId ? ne(autobidSites.id, exceptId) : undefined));
  return !!row;
}

export async function createSite(user: UserRow, input: z.infer<typeof autobidSiteInput>) {
  if (await patternTaken(input.pattern)) throw new AppError('CONFLICT', `"${input.pattern}" is already on the list.`);
  const [row] = await getDb()
    .insert(autobidSites)
    .values({ ...input, createdBy: user.id, updatedBy: user.id })
    .returning();
  return publicSite({ ...row!, updatedByEmail: user.email });
}

export async function updateSite(user: UserRow, id: string, patch: z.infer<typeof autobidSitePatch>) {
  if (!UUID_RE.test(id)) throw new AppError('NOT_FOUND', 'Site not found.');
  if (patch.pattern && (await patternTaken(patch.pattern, id))) throw new AppError('CONFLICT', `"${patch.pattern}" is already on the list.`);
  const [row] = await getDb()
    .update(autobidSites)
    .set({ ...patch, updatedBy: user.id, updatedAt: new Date() })
    .where(eq(autobidSites.id, id))
    .returning();
  if (!row) throw new AppError('NOT_FOUND', 'Site not found.');
  return publicSite({ ...row, updatedByEmail: user.email });
}

export async function deleteSite(user: UserRow, id: string) {
  if (!UUID_RE.test(id)) throw new AppError('NOT_FOUND', 'Site not found.');
  const [row] = await getDb().delete(autobidSites).where(eq(autobidSites.id, id)).returning();
  if (!row) throw new AppError('NOT_FOUND', 'Site not found.');
  return { deleted: true };
}

// ---------------------------------------------------------------- the daily limit

const LIMIT_KEY = 'agent.dailyLimit';

/** The applications a day of every profile without a limit of its own (set by the admin; 100 until then). */
export async function defaultDailyLimit(): Promise<number> {
  const [row] = await getDb().select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, LIMIT_KEY));
  const n = Number(row?.value);
  return row && Number.isInteger(n) && n >= 0 ? n : DAILY_LIMIT_DEFAULT;
}

/** The limit of this profile: its own, else the default. */
async function limitOf(profile: Pick<ProfileRow, 'dailyLimit'>): Promise<number> {
  return effectiveDailyLimit(profile.dailyLimit, await defaultDailyLimit());
}

export async function setDefaultDailyLimit(user: UserRow, input: z.infer<typeof agentDefaultLimitInput>) {
  await getDb()
    .insert(appSettings)
    .values({ key: LIMIT_KEY, value: input.dailyLimit, updatedBy: user.id })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: input.dailyLimit, updatedBy: user.id, updatedAt: new Date() } });
  return { defaultLimit: input.dailyLimit };
}

/** A profile's own limit (null = the default again). */
export async function setProfileDailyLimit(user: UserRow, profileId: string, input: z.infer<typeof agentProfileLimitInput>) {
  if (!UUID_RE.test(profileId)) throw new AppError('NOT_FOUND', 'Profile not found.');
  const [row] = await getDb()
    .update(profiles)
    .set({ dailyLimit: input.dailyLimit })
    .where(and(eq(profiles.id, profileId), isNull(profiles.deletedAt)))
    .returning({ dailyLimit: profiles.dailyLimit });
  if (!row) throw new AppError('NOT_FOUND', 'Profile not found.');
  return { profileId, dailyLimit: row.dailyLimit, limit: await limitOf(row) };
}

/** `since` (a computer's midnight, sent by it), or the last 24 hours. */
function sinceDate(since: string | undefined): Date {
  const from = since ? new Date(since) : new Date(Date.now() - 24 * 3600_000);
  if (Number.isNaN(from.getTime())) throw new AppError('VALIDATION', 'since must be a date.');
  return from;
}

/** Applications of these profiles since `from`: "saved" bookmarks and deleted ones do not count. */
async function appliedCounts(profileIds: string[], from: Date): Promise<Map<string, number>> {
  if (!profileIds.length) return new Map();
  const rows = await getDb()
    .select({ profileId: applications.profileId, n: sql<number>`count(*)::int` })
    .from(applications)
    .where(
      and(
        inArray(applications.profileId, profileIds),
        isNull(applications.deletedAt),
        ne(applications.status, 'saved'),
        sql`coalesce(${applications.appliedAt}, ${applications.createdAt}) >= ${from.toISOString()}`
      )
    )
    .groupBy(applications.profileId);
  return new Map(rows.map((r) => [r.profileId, Number(r.n)]));
}

/** The dashboard: the default limit, and per profile (the ones this user sees) its limit and its applications today. */
export async function listLimits(user: UserRow, since: string | undefined) {
  const from = sinceDate(since);
  const list = await listProfiles(user);
  const fallback = await defaultDailyLimit();
  const counts = await appliedCounts(
    list.map((p) => p.id),
    from
  );
  return {
    defaultLimit: fallback,
    profiles: list.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      status: p.status,
      dailyLimit: p.dailyLimit,
      limit: effectiveDailyLimit(p.dailyLimit, fallback),
      appliedToday: counts.get(p.id) ?? 0
    }))
  };
}

// ---------------------------------------------------------------- claims

/**
 * Hand jobs to this computer (`runnerId`), in the order given, at most `want`, and never more than what is left of
 * the profile's daily limit since `since`. A job is given when nobody claimed it for this profile, when this
 * computer did, or when another computer's claim is older than 12 hours. A job that no longer exists is passed over.
 * One application per company (`company` = how many were refused for it): a job is not given when the profile
 * applied to its company already (with another job), or when another job of its company was claimed for this
 * profile in the last 12 hours (by any computer, also earlier in this call).
 */
export async function claimJobs(user: UserRow, runnerId: string, input: z.infer<typeof agentClaimInput>) {
  if (!UUID_RE.test(runnerId)) throw new AppError('VALIDATION', 'This computer has no runner id (header X-Runner-Id): reload the extension.');
  const profile = await assertProfileAccess(user, input.profileId);
  const limit = await limitOf(profile);
  const appliedCount = (await appliedCounts([input.profileId], sinceDate(input.since))).get(input.profileId) ?? 0;
  const want = Math.min(input.want, Math.max(0, limit - appliedCount));
  const db = getDb();
  const granted: string[] = [];
  const ids = [...new Set(input.jobIds)];
  const jobRows = ids.length ? await db.select({ id: jobs.id, company: jobs.company }).from(jobs).where(inArray(jobs.id, ids)) : [];
  const companyOf = new Map(jobRows.map((j) => [j.id, j.company]));
  const applied = await companyHits(jobRows.map((j) => ({ profileId: input.profileId, jobId: j.id, company: j.company })));
  // companies with a job claimed for this profile lately: company key -> those job ids
  const held = new Map<string, Set<string>>();
  const hold = (key: string, jobId: string) => held.set(key, (held.get(key) ?? new Set()).add(jobId));
  const recent = await db
    .select({ jobId: agentClaims.jobId, company: jobs.company })
    .from(agentClaims)
    .innerJoin(jobs, eq(jobs.id, agentClaims.jobId))
    .where(and(eq(agentClaims.profileId, input.profileId), isNull(agentClaims.gaveUpAt), sql`${agentClaims.claimedAt} >= now() - (${CLAIM_HOURS} * interval '1 hour')`));
  for (const r of recent) {
    const key = companyKey(r.company);
    if (key) hold(key, r.jobId);
  }
  // jobs an agent gave up on (Failed twice, or left for a person too long): never handed out again
  const gaveUpRows = ids.length
    ? await db
        .select({ jobId: agentClaims.jobId })
        .from(agentClaims)
        .where(and(eq(agentClaims.profileId, input.profileId), inArray(agentClaims.jobId, ids), sql`${agentClaims.gaveUpAt} is not null`))
    : [];
  const gaveUpIds = new Set(gaveUpRows.map((r) => r.jobId));
  let company = 0;
  let gaveUp = 0;
  for (const jobId of ids) {
    if (granted.length >= want) break;
    if (gaveUpIds.has(jobId)) {
      gaveUp++;
      continue;
    }
    const key = companyKey(companyOf.get(jobId));
    if (applied.has(hitKey(input.profileId, jobId)) || (key && [...(held.get(key) ?? [])].some((id) => id !== jobId))) {
      company++;
      continue;
    }
    try {
      const rows = await db
        .insert(agentClaims)
        .values({ profileId: input.profileId, jobId, runnerId })
        .onConflictDoUpdate({
          target: [agentClaims.profileId, agentClaims.jobId],
          set: { runnerId, claimedAt: sql`now()` },
          setWhere: sql`${agentClaims.gaveUpAt} is null and (${agentClaims.runnerId} = ${runnerId} or ${agentClaims.claimedAt} < now() - (${CLAIM_HOURS} * interval '1 hour'))`
        })
        .returning({ jobId: agentClaims.jobId });
      if (rows.length) {
        granted.push(jobId);
        if (key) hold(key, jobId);
      }
    } catch {
      // the job was deleted meanwhile (foreign key): not given
    }
  }
  return { granted, limit, applied: appliedCount, company, gaveUp };
}

function runnerOk(runnerId: string) {
  if (!UUID_RE.test(runnerId)) throw new AppError('VALIDATION', 'This computer has no runner id (header X-Runner-Id): reload the extension.');
}

/**
 * Jobs a person sent to this computer's Auto bid line: claimed for it (no daily limit or company check: the person
 * chose them). A job in another computer's line (claimed and refreshed in the last 12 hours) is not taken
 * (`taken`). A job the agent gave up on may be sent again: the give-up is cleared.
 */
export async function holdJobs(user: UserRow, runnerId: string, input: z.infer<typeof agentHoldInput>) {
  runnerOk(runnerId);
  await assertProfileAccess(user, input.profileId);
  const held: string[] = [];
  const taken: string[] = [];
  for (const jobId of [...new Set(input.jobIds)]) {
    try {
      const rows = await getDb()
        .insert(agentClaims)
        .values({ profileId: input.profileId, jobId, runnerId })
        .onConflictDoUpdate({
          target: [agentClaims.profileId, agentClaims.jobId],
          set: { runnerId, claimedAt: sql`now()`, gaveUpAt: null, gaveUpReason: '' },
          setWhere: sql`${agentClaims.runnerId} = ${runnerId} or ${agentClaims.gaveUpAt} is not null or ${agentClaims.claimedAt} < now() - (${CLAIM_HOURS} * interval '1 hour')`
        })
        .returning({ jobId: agentClaims.jobId });
      (rows.length ? held : taken).push(jobId);
    } catch {
      // the job was deleted meanwhile (foreign key): neither held nor taken
    }
  }
  return { held, taken };
}

/** The line's jobs still in it: their claims stay fresh (the Jobs tab keeps hiding them, no computer takes them). */
export async function refreshClaims(user: UserRow, runnerId: string, input: z.infer<typeof agentHoldInput>) {
  runnerOk(runnerId);
  await assertProfileAccess(user, input.profileId);
  const rows = await getDb()
    .update(agentClaims)
    .set({ claimedAt: sql`now()` })
    .where(and(eq(agentClaims.profileId, input.profileId), eq(agentClaims.runnerId, runnerId), isNull(agentClaims.gaveUpAt), inArray(agentClaims.jobId, [...new Set(input.jobIds)])))
    .returning({ jobId: agentClaims.jobId });
  return { refreshed: rows.length };
}

/**
 * Jobs that left this computer's line. Removed by a person: the claim goes (the job is back in the Jobs tab).
 * `gaveUp` (the agent gave up on it): the claim stays, marked, so the job is back in the Jobs tab with the reason and
 * no agent picks it again.
 */
export async function releaseClaims(user: UserRow, runnerId: string, input: z.infer<typeof agentReleaseInput>) {
  runnerOk(runnerId);
  await assertProfileAccess(user, input.profileId);
  const db = getDb();
  const mine = and(eq(agentClaims.profileId, input.profileId), eq(agentClaims.runnerId, runnerId), inArray(agentClaims.jobId, [...new Set(input.jobIds)]));
  if (input.gaveUp) {
    const rows = await db
      .update(agentClaims)
      .set({ gaveUpAt: sql`now()`, gaveUpReason: input.gaveUp.reason })
      .where(mine)
      .returning({ jobId: agentClaims.jobId });
    return { released: rows.length };
  }
  const rows = await db.delete(agentClaims).where(and(mine, isNull(agentClaims.gaveUpAt))).returning({ jobId: agentClaims.jobId });
  return { released: rows.length };
}

/** Applications of a profile since `since` (this computer's midnight), and the profile's daily limit. */
export async function appliedSince(user: UserRow, profileId: string, since: string | undefined) {
  const profile = await assertProfileAccess(user, profileId);
  const from = sinceDate(since);
  const applied = (await appliedCounts([profileId], from)).get(profileId) ?? 0;
  return { applied, limit: await limitOf(profile) };
}
