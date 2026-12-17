import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import type { AppStatus } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { applicationEvents, applications, profiles, users } from '../../db/schema';
import type { UserRow } from '../auth';
import { safeTz } from './applications';

export interface StatsQuery {
  from?: string;
  to?: string;
  groupBy?: string;
  tz?: string;
  status?: string;
  profileId?: string;
  bidderId?: string;
  view?: string; // cohort (by applied date, default) | activity (by status-change date)
}

const dayRe = /^\d{4}-\d{2}-\d{2}$/;

export async function getStats(user: UserRow, q: StatsQuery) {
  const unit = q.groupBy === 'week' || q.groupBy === 'month' ? q.groupBy : 'day';
  const tz = safeTz(q.tz);
  const activity = q.view === 'activity';
  const db = getDb();

  const time = activity ? applicationEvents.at : applications.appliedAt;
  const statusCol = activity ? applicationEvents.toStatus : applications.status;
  const bucket = sql<string>`to_char(date_trunc(${sql.raw(`'${unit}'`)}, ${time} at time zone ${sql.raw(`'${tz}'`)}), 'YYYY-MM-DD')`;

  const where: SQL[] = [isNull(applications.deletedAt), isNotNull(time)];
  if (user.role !== 'admin') where.push(eq(applications.bidderId, user.id));
  else if (q.bidderId) where.push(eq(applications.bidderId, q.bidderId));
  if (q.profileId) where.push(eq(applications.profileId, q.profileId));
  if (q.status) where.push(inArray(statusCol, q.status.split(',') as AppStatus[]));
  if (q.from && dayRe.test(q.from)) where.push(sql`${time} >= (${q.from}::timestamp at time zone ${tz})`);
  if (q.to && dayRe.test(q.to)) where.push(sql`${time} < ((${q.to}::date + 1)::timestamp at time zone ${tz})`);

  const base = activity
    ? db
        .select({ bucket, status: statusCol, profile: profiles.name, bidder: users.email, count: sql<number>`count(*)::int` })
        .from(applicationEvents)
        .innerJoin(applications, eq(applications.id, applicationEvents.applicationId))
    : db
        .select({ bucket, status: statusCol, profile: profiles.name, bidder: users.email, count: sql<number>`count(*)::int` })
        .from(applications);

  const rows = await base
    .innerJoin(profiles, eq(profiles.id, applications.profileId))
    .innerJoin(users, eq(users.id, applications.bidderId))
    .where(and(...where))
    .groupBy(sql`1`, sql`2`, sql`3`, sql`4`)
    .orderBy(sql`1`);

  const buckets = new Map<string, { bucket: string; total: number; byStatus: Record<string, number> }>();
  const totals: Record<string, number> = {};
  const byProfile: Record<string, number> = {};
  const byBidder: Record<string, number> = {};
  for (const r of rows) {
    const b = buckets.get(r.bucket) ?? { bucket: r.bucket, total: 0, byStatus: {} };
    b.total += r.count;
    b.byStatus[r.status] = (b.byStatus[r.status] ?? 0) + r.count;
    buckets.set(r.bucket, b);
    totals[r.status] = (totals[r.status] ?? 0) + r.count;
    byProfile[r.profile] = (byProfile[r.profile] ?? 0) + r.count;
    byBidder[r.bidder] = (byBidder[r.bidder] ?? 0) + r.count;
  }
  return {
    view: activity ? 'activity' : 'cohort',
    groupBy: unit,
    tz,
    buckets: [...buckets.values()],
    totals,
    total: Object.values(totals).reduce((a, b) => a + b, 0),
    byProfile,
    byBidder
  };
}
