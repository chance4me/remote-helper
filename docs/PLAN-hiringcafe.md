# HiringCafe as a second job board

Written 2026-12-08. Builds on the Jobright fetch (docs/PLAN-v2.md) and the Auto agent (docs/PLAN-v6-agent.md).

## 1. Goal

Fetch jobs from the user's own HiringCafe search (a link with filters, for example
`hiringcafe.com/classic?searchState={...}`) the way Jobright jobs are fetched: title, the whole description,
company, the company's founded year and size, salary, place, work model, type, seniority, posted date, and the
apply link (Greenhouse, Lever, Ashby, Workday...). The same job found on both boards is kept once.

## 2. Decisions (the user did not answer the questions; the defaults were used, 2026-12-08)

| # | Question | Decision |
|---|----------|----------|
| 1 | Order | Newest first: `sortBy: "date"` is added only when the link has no sort of its own. The user's filters are never changed. |
| 2 | A job on both boards | Kept once, matched by its apply link (tracking parameters, the Greenhouse host and the form tail do not count). The second copy only fills what the saved job lacks. Its board's id is remembered (table `job_aliases`, migration 0009), so that board's next fetch skips the job without reading its page again (Jobright's list does not show apply links). |
| 3 | Which boards | Every board switched on in the Jobs tab is fetched, one after the other, by "Fetch now", the Auto-fetch timer and the Auto agent. |
| 4 | Field names | HiringCafe does not document its data. The reader searches the company facts by name in several places, and a "Save page snapshot (Jobright or HiringCafe)" button saves a HiringCafe page with its data on the server so the names can be checked. |

## 3. How a fetch works

All of it runs in the user's own Chrome, signed in as the user, at a person's pace. Nothing runs on the server.

1. A small HiringCafe window opens (not in front) on the search link, newest first.
2. The extension's HiringCafe content script reads the page's own data (`#__NEXT_DATA__`: the build id and
   `props.pageProps.ssrHits`).
3. The next pages come from the site's own data address (`/_next/data/<build>/classic.json?searchState=...&page=N`,
   what its "next page" loads), or from the page itself with `&page=N` when that is refused. At most 10 pages,
   3 s apart.
4. Jobs already saved (by HiringCafe's id, or by the apply link of a job saved from Jobright), expired jobs and
   reposts (the same `collapse_key`) are skipped before any job page is read.
5. Each new job's page (`/job/<id>`) is read, one every 3 s: the description and the company's facts. If the
   page has no data, the site's description answer (`/api/job-description?id=`) or the page's JobPosting block
   is used.
6. Each job is saved on the server as source `hiringcafe`. The window closes.
7. Three jobs in a row that cannot be read stop the fetch.

## 4. Cloudflare's "are you human" box

The extension never clicks, solves or hides the box. It is recognized (its page title, its box, its text, or the
site's answer with `cf-mitigated: challenge`) and said in the fetch's line:

- the box often passes by itself: the fetch waits 8 s first;
- still there: the fetch's line says Cloudflare's box is waiting. No notification is sent and the HiringCafe window
  is left where it is (the user's request, 2026-12-29);
- the person clicks the box; the fetch goes on by itself;
- not clicked within 1 min: the fetch stops with a clear message, and tries again next time. In the Auto agent,
  one board's problem does not pause the agent; it pauses only when no board could be read.

## 5. Where the code is

| Part | File |
|------|------|
| Links, page data, job reader, salary text, company facts | resume-helper-shared/src/hiringcafe.ts |
| The apply link key (one job on two boards) | resume-helper-shared/src/job-key.ts |
| Saved once, the second copy fills gaps and is remembered; /jobs/known by id, alias and apply link | resume-helper-server/src/server/services/jobs.ts, routes/jobs.ts, src/db/schema.ts (job_aliases), drizzle/0009_job_aliases.sql |
| Reading inside the HiringCafe tab | resume-helper-extension/src/capture/hiringcafe-page.ts, entrypoints/hiringcafe.content.ts |
| The fetch (list, job pages, Cloudflare wait) | resume-helper-extension/src/capture/hiringcafe-fetch.ts |
| Both boards one after the other | resume-helper-extension/src/capture/batch.ts (fetchAll), src/bid/auto-agent.ts |
| The Jobs tab card (Jobright and HiringCafe ticks, the search link) | resume-helper-extension/src/panel/JobsTab.tsx |

Tests: V5-171 to V5-174 (automated), V5-M171 to V5-M178 (by hand) in docs/TEST_CASES.md.

## 6. Limits

- HiringCafe's search pages are not meant for robots (its robots.txt); this reads them only in the user's own
  browser, at a person's pace, with the user's own search, like the user scrolling the list.
- If HiringCafe changes its page data, the fetch says "showed no job list" or names the company fields it saw;
  a page snapshot shows what changed.
