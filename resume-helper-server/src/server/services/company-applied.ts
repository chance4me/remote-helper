import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { companyKey } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { applications, companies, jobs } from '../../db/schema';

/** The newest application of a profile to ANOTHER job of the same company, and how many there are. */
export interface CompanyHit {
  jobId: string;
  title: string;
  company: string;
  status: string;
  appliedAt: Date | null;
  count: number;
}

/** A job to check, with the profile it is for. */
export interface CompanyAsk {
  profileId: string;
  jobId: string;
  company: string | null;
}

export const hitKey = (profileId: string, jobId: string) => `${profileId}:${jobId}`;

/**
 * One application per company per profile. For each job asked: has its profile already applied to the job's company
 * with another job? "The same company" is `companyKey` (case, accents, punctuation, "&" / "and" and endings like
 * Inc / LLC / Ltd do not count); a job without a real company name ("Unknown company", "Confidential"...) never
 * matches. Applications only "saved" and ones in the trash do not count.
 * Returns the hits by `hitKey(profileId, jobId)` (jobs with none are left out).
 */
export async function companyHits(asks: CompanyAsk[]): Promise<Map<string, CompanyHit>> {
  const out = new Map<string, CompanyHit>();
  const want = asks.map((a) => ({ ...a, key: companyKey(a.company) })).filter((a): a is CompanyAsk & { key: string } => !!a.key);
  if (!want.length) return out;
  const profileIds = [...new Set(want.map((a) => a.profileId))];
  const keys = [...new Set(want.map((a) => a.key))];
  const names = [...new Set(want.map((a) => (a.company ?? '').trim().toLowerCase()))];
  // the company row (one per normalized name) or the same name finds the candidates; the key decides
  const rows = await getDb()
    .select({
      profileId: applications.profileId,
      jobId: applications.jobId,
      status: applications.status,
      appliedAt: applications.appliedAt,
      createdAt: applications.createdAt,
      title: jobs.title,
      company: jobs.company
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(companies, eq(companies.id, jobs.companyId))
    .where(
      and(
        inArray(applications.profileId, profileIds),
        isNull(applications.deletedAt),
        ne(applications.status, 'saved'),
        or(inArray(companies.nameNorm, keys), inArray(sql`lower(trim(${jobs.company}))`, names))
      )
    );
  const byCompany = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = companyKey(r.company);
    if (!key) continue;
    const k = `${r.profileId}|${key}`;
    byCompany.set(k, [...(byCompany.get(k) ?? []), r]);
  }
  const when = (r: (typeof rows)[number]) => (r.appliedAt ?? r.createdAt).getTime();
  for (const a of want) {
    const list = (byCompany.get(`${a.profileId}|${a.key}`) ?? []).filter((r) => r.jobId !== a.jobId).sort((x, y) => when(y) - when(x));
    const top = list[0];
    if (!top) continue;
    out.set(hitKey(a.profileId, a.jobId), { jobId: top.jobId, title: top.title, company: top.company, status: top.status, appliedAt: top.appliedAt, count: list.length });
  }
  return out;
}
