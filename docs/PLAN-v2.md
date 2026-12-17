# Resume Helper — Version 2 plan (local, no cloud deploy)

2026-11-18 · Builds on version 1 (see PLAN.md). Test cases: add a `V2-…` table to TEST_CASES.md per step.

> **Steps 2–4 are replaced by [PLAN-v3-autofill.md](PLAN-v3-autofill.md)** (hybrid + full autofill, shared recipes).

| # | Step | What the bidder gets | Status |
|---|---|---|---|
| 1 | **Job fetching in the extension** | New **Jobs** tab: import jobs from a Jobright list page (auto-scroll, skip jobs already saved), job pool with filters (keyword, remote, posted within N days, founded year, employees, hide applied / hide already generated for this profile), select → generate resumes | **Built (2026-11-18), needs your real Jobright test** |
| 2 | **Resume upload into apply forms** | On a company apply page: "Attach resume" puts the server PDF into the file field (no download/upload by hand) | Next |
| 3 | **Autofill v2** | Fill standard fields from the profile (name, email, phone, address, LinkedIn, work authorization, sponsorship, EEO = profile value or "decline"). Rules first; DeepSeek only for unknown questions (same runner queue). Checklist before submit. Submit detection → status "Applied" automatically | Next |
| 4 | **Teaching new forms** | Record mode (fill once by hand, the extension learns), right-click "This field is…", similar-question matching, unknown-question inbox in the dashboard, saved recipes per site/ATS | After 3 |
| 5 | **Email: links and codes** | Mailbox per profile (IMAP IDLE in the worker; Gmail app password or OAuth2, Outlook OAuth2). Account verification links opened automatically; email codes: park the tab, keep applying, code filled when it arrives | After 4 |
| 6 | **Small items** | Admin 2FA, application import/export CSV, "Applying as X" banner, daily cap per profile, company cooldown warning | Any time |

## Step 1 details (job fetching)

- **Where:** extension side panel → **Jobs** tab (the dashboard Jobs page shows the same pool).
- **Import:**
  1. Open a Jobright list or recommendation page and click **Import from this page**.
  2. The page scrolls by itself to load more jobs, up to the number you choose (max 200).
  3. Jobs already on the server are skipped (unless "refresh" is ticked).
  4. Each new job is read about every 3 seconds (polite to Jobright) and saved **without** making a resume.
- **Pool:** list from the server with filters. For the selected profile, each job shows **New**, **Queued**, **Resume ready** or **Applied**. Select jobs → **Generate resumes**.
- **Server:**
  - `GET /api/jobs` gets new filters: `profileId`, `postedWithinDays`, `hideApplied`, `hideGenerated`, and returns the per-profile status.
  - New `POST /api/jobs/known`: which URLs are already saved.
- **Risk:** the free Jobright account may limit job views. The importer stops after 3 failures in a row and says so.

## Tests for step 1
| ID | Type | Check |
|---|---|---|
| V2-01 | I | `/jobs/known` returns only saved Jobright URLs |
| V2-02 | I | `/jobs?profileId=` returns taskStatus / applied for that profile; `hideApplied`, `hideGenerated`, `postedWithinDays` filter correctly |
| V2-03 | U | Link collection from a list page: anchors + page data, no duplicates, no non-job links |
| V2-04 | M | Import from a real Jobright list page: scrolls, imports N jobs, skips known ones, shows progress, Stop works |
| V2-05 | M | Free-account limit / logged out: import stops with a clear message after 3 failures in a row |
| V2-06 | M | Jobs tab: filter founded ≥ 2015, 1–500 employees, select 5 → Generate → 5 tasks queued |
