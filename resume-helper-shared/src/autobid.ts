/**
 * The Auto bid site list (Version 6, docs/PLAN-v6-agent.md): which apply links the Auto agent may bid on.
 *
 * One list for everyone; the admin edits it on the dashboard. An entry matches when the apply link CONTAINS its
 * pattern (lowercase), the same rule as the Jobs tab's Site box ("workday" matches myworkdayjobs.com, "jazzhr" also
 * applytojob.com, "greenhouse" also a company page with gh_jid=). A Block entry wins over an Allow entry; entries
 * switched off are ignored; a job with no apply link is never allowed.
 */
import { z } from 'zod';
import { siteOf, siteTerms } from './autofill';

export type AutobidKind = 'allow' | 'block';

export interface AutobidSite {
  id: string;
  pattern: string;
  kind: AutobidKind;
  enabled: boolean;
  note: string;
}

/** The first list (the platforms Auto bid was finished for on 2026-12-07). */
export const DEFAULT_AUTOBID_SITES = ['greenhouse', 'ashby', 'lever', 'workday', 'gusto'] as const;

/** Words that would match almost every apply link. */
const TOO_WIDE = new Set([
  'http',
  'https',
  'www',
  'com',
  'net',
  'org',
  'job',
  'jobs',
  'career',
  'careers',
  'apply',
  'application',
  'applications',
  'board',
  'boards',
  'hire',
  'hiring',
  'recruit',
  'recruiting',
  'talent',
  'work',
  'html',
  'php',
  'aspx',
  'posting',
  'postings',
  'position',
  'positions',
  'opening',
  'openings'
]);

/** "https://www.Lever.co/" → "lever.co" */
export function normPattern(p: string): string {
  return p
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

/** Why a pattern cannot be used (null = it is fine). */
export function patternProblem(p: string): string | null {
  const n = normPattern(p);
  if (n.length < 3) return 'A site needs at least 3 characters.';
  if (n.length > 60) return 'A site can have at most 60 characters.';
  if (!/^[a-z0-9._\-/=]+$/.test(n)) return 'Use only letters, digits and . - _ / = (no spaces).';
  if (TOO_WIDE.has(n.replace(/^[./]+|[./]+$/g, ''))) return `"${n}" would match almost every apply link.`;
  return null;
}

/** Does this apply link contain the pattern (or a name it stands for)? */
export function linkMatches(applyUrl: string, pattern: string): boolean {
  const u = applyUrl.toLowerCase();
  return siteTerms(normPattern(pattern)).some((t) => !!t && u.includes(t));
}

export interface SiteVerdict {
  allowed: boolean;
  /** The Allow entry that matched. */
  allow?: string;
  /** The Block entry that matched (it wins). */
  block?: string;
}

/** May the agent bid on this apply link? */
export function siteVerdict(applyUrl: string | null | undefined, sites: ReadonlyArray<Pick<AutobidSite, 'pattern' | 'kind' | 'enabled'>>): SiteVerdict {
  if (!applyUrl) return { allowed: false };
  const on = sites.filter((s) => s.enabled);
  const block = on.find((s) => s.kind === 'block' && linkMatches(applyUrl, s.pattern));
  const allow = on.find((s) => s.kind === 'allow' && linkMatches(applyUrl, s.pattern));
  return { allowed: !!allow && !block, ...(allow ? { allow: allow.pattern } : {}), ...(block ? { block: block.pattern } : {}) };
}

/**
 * The busiest sites of these apply links that no entry covers yet (neither allowed nor blocked): what to build
 * next. A site = the platform name ("rippling") or the link's host ("www1.jobdiva.com" → "jobdiva").
 */
export function uncoveredSites(applyUrls: ReadonlyArray<string | null>, sites: ReadonlyArray<Pick<AutobidSite, 'pattern' | 'kind' | 'enabled'>>, top = 8): Array<{ site: string; jobs: number }> {
  const count = new Map<string, number>();
  for (const url of applyUrls) {
    if (!url) continue;
    const v = siteVerdict(url, sites);
    if (v.allow || v.block) continue;
    const site = siteOf(url);
    if (!site || /(^|\.)jobright\.ai$/.test(site)) continue;
    count.set(site, (count.get(site) ?? 0) + 1);
  }
  return [...count]
    .map(([site, jobs]) => ({ site, jobs }))
    .sort((a, b) => b.jobs - a.jobs || a.site.localeCompare(b.site))
    .slice(0, top);
}

const patternField = z
  .string()
  .max(200)
  .transform(normPattern)
  .superRefine((p, ctx) => {
    const why = patternProblem(p);
    if (why) ctx.addIssue({ code: 'custom', message: why });
  });

export const autobidSiteInput = z.object({
  pattern: patternField,
  kind: z.enum(['allow', 'block']).default('allow'),
  enabled: z.boolean().default(true),
  note: z.string().trim().max(200).default('')
});

/** Changes to an entry (only what is sent changes). */
export const autobidSitePatch = z.object({
  pattern: patternField.optional(),
  kind: z.enum(['allow', 'block']).optional(),
  enabled: z.boolean().optional(),
  note: z.string().trim().max(200).optional()
});

/**
 * "Give these jobs (in this order) to this computer, at most `want` of them." `since`: this computer's midnight;
 * the server never gives more than what is left of the profile's daily limit since then.
 */
export const agentClaimInput = z.object({
  profileId: z.string().uuid(),
  jobIds: z.array(z.string().uuid()).min(1).max(100),
  want: z.number().int().min(1).max(50),
  since: z.string().max(40).optional()
});

/** Jobs a person sent to the Auto bid line (/agent/hold), or the line's jobs still in it (/agent/refresh). */
export const agentHoldInput = z.object({
  profileId: z.string().uuid(),
  jobIds: z.array(z.string().uuid()).min(1).max(500)
});

/** Jobs that left the line (/agent/release): removed by a person, or `gaveUp` by the agent (with the reason). */
export const agentReleaseInput = z.object({
  profileId: z.string().uuid(),
  jobIds: z.array(z.string().uuid()).min(1).max(500),
  gaveUp: z.object({ reason: z.string().trim().max(500) }).optional()
});

// ---------------------------------------------------------------- the daily limit (set on the server)

/** Applications a day per profile when the admin set nothing. */
export const DAILY_LIMIT_DEFAULT = 100;
/** The highest daily limit that can be set (0 = the agent adds nothing for the profile). */
export const DAILY_LIMIT_MAX = 1000;

const limitNumber = z.number().int().min(0, 'The daily limit cannot be below 0.').max(DAILY_LIMIT_MAX, `The daily limit can be at most ${DAILY_LIMIT_MAX}.`);

/** The limit every profile has unless it has its own (admin). */
export const agentDefaultLimitInput = z.object({ dailyLimit: limitNumber });

/** A profile's own limit; null = the default again (admin). */
export const agentProfileLimitInput = z.object({ dailyLimit: limitNumber.nullable() });

/** The limit that applies to a profile: its own, else the default. */
export function effectiveDailyLimit(own: number | null | undefined, fallback: number = DAILY_LIMIT_DEFAULT): number {
  return own ?? fallback;
}
