# Resume Helper — Version 4 plan: Auto bid

2026-11-19 · Builds on v3 (PLAN-v3-autofill.md). Test IDs: `V4-…` (U = unit test, I = server integration test, M = manual test by you in Chrome).

## Goal in one sentence

You select jobs in the Jobs tab and press **Auto bid**. The extension makes the resumes, then opens each job whose resume is ready, finds the real application form, signs up or signs in when the site asks, handles the email verification, and fills every step. It stops at the final Submit button. **10 selected jobs → 10 tabs ready for you to review and submit.**

## Status (2026-11-19)

| Step | Status |
|---|---|
| 1 Page check + Apply following | **Built** — `src/autofill/page-kind.ts` (page kinds + actions), new tab / popup following in `src/bid/bid-runner.ts` |
| 2 Bid run | **Built** — `src/bid/plan.ts` (decisions), `src/bid/bid-runner.ts`, Jobs tab **Auto bid**, new **Bid** tab, tab groups, own "Auto bid" window, saved across restarts |
| 3 Accounts | **Built** — profile `site_password_enc` + `site_accounts` table (migration 0003), `/api/apply/account(s)`, dashboard card "Job-site account (Auto bid)" |
| 4 Outlook reader | **Built** — `entrypoints/outlook.content.ts` + `src/bid/outlook-page.ts` (read only), `src/bid/mail-watcher.ts` (Inbox + Junk, only new emails, each used once), `resume-helper-shared/src/mail.ts` (codes, links, matching) |
| 5 Codes in forms | **Built** — code pages (one box or one box per character, "Send code") |
| 6 Finish | **Built** — tabs end in ✓ Ready / ✎ Needs you groups; the site's "Thank you" page after your Submit marks the job Applied. *(No new server status: "ready to submit" lives in the Bid tab.)* |
| Manual tests (M) on real sites | **Waiting for you** — V4 table in TEST_CASES.md |

**Setup after updating:** `pnpm db:migrate`, restart `pnpm dev`, `pnpm ext:build`, reload the extension (new "tab groups" permission), set the job-site password on the profile, log into the profile's Outlook in Chrome, Bid tab → **Test email reading**.

## Decisions (confirmed 2026-11-19)

| Topic | Decision |
|---|---|
| When bidding starts | **Each job starts as soon as its own resume is ready** (your choice). |
| Jobs whose resume failed | Skipped and listed as "Resume failed". The queue's normal retry still runs first. |
| Submitting | **Never automatic.** Every tab stops before the final Submit / Apply. An "auto submit" switch is left for later. |
| Job-site password | **One password per profile**, entered on the dashboard profile page and stored encrypted like the rest of the profile. The extension signs up with the profile email and this password. |
| Which sites have an account | Saved on the server per profile and site, for example `honesthealth.wd503.myworkdayjobs.com`. The extension then knows whether to **sign in** or **create an account**. |
| Email | One profile per Auto bid run (confirmed). You stay logged into the profile's Outlook account (outlook.live.com or outlook.office.com) in the same Chrome profile. The extension reads the inbox there: no passwords, no Microsoft app setup. |
| How long to wait for an email | **5 minutes** (your choice; setting 1–60 min). After 1 minute it presses "Resend" once if the site has that button. |
| One job at a time | Only one tab is filled at a time, because the DeepSeek apply chat and the real clicks share one browser. A job waiting for an email is **parked**, and the others go on. |
| CAPTCHA / "I am human" checks | **Not solved by the extension.** The job is marked "Needs you: CAPTCHA" and its tab stays open. The run goes on. |
| LinkedIn Easy Apply | Skipped as "Not supported". LinkedIn forbids automation, and accounts get banned. |

## The flow in words

```
Jobs tab: select jobs ─► [Auto bid (10)]
   │
   ├─ 1. RESUMES: queue the 10 resumes (high priority) ─► wait until each is ready or failed
   │
   └─ 2. BIDS: for each job with a ready resume, one after another:
          open the apply URL in a new tab (tab group "Auto bid 11-19", same Chrome profile)
          │
          └─► PAGE CHECK  (what is this page?)
               ├ job description with an Apply button ─► click it ─► follow: same tab / new tab / popup
               ├ "How do you want to apply?" (Workday) ─► "Apply Manually"
               ├ sign-in page  ─► account saved? sign in : create account
               ├ create-account page ─► email + password + repeat password + agree ─► create
               │      └ "check your email" ─► PARKED (waiting for the link) ─► next job
               ├ "enter the code we sent" ─► PARKED (waiting for the code) ─► next job
               ├ cookie banner ─► accept / close
               ├ CAPTCHA ─► Needs you
               └ APPLICATION FORM ─► Autofill page (all steps) ─► stop at Submit ─► READY ✓
          │
          parked jobs come back when their email arrives (checked between jobs and every 30 s)
```

Each job ends in one of these states, shown in a new **Bid** list in the panel and as tab-group colours:

| State | Tab group | Meaning |
|---|---|---|
| ✓ Ready to submit | green | Every step is filled and the tab is on the last page. You review it and press Submit. |
| ✎ Needs you | orange | Stopped, with the reason (CAPTCHA, required field left empty, email never came, wrong password…). The tab is open where it stopped. |
| ⏳ Waiting for email | yellow | Parked. A countdown shows the time left. |
| – Skipped | — | Resume failed, no apply link, LinkedIn, or already applied. |
| ✗ Failed | red | Something broke, for example the page didn't load. The log says why. |

## Step 1 — Page check: "is this the real application form?"

The extension looks at the page every time it changes (load, new tab, popup) and decides what it is:

- **Application form:** at least 3 fields to fill, including name/email or a resume upload. Or a form on a known application address (Greenhouse `/application`, Lever `/apply`, Ashby `/application`, Workday `/apply/...`).
- **Job description:** few or no fields, plus a button or link such as "Apply", "Apply now", "Apply for this job", "I'm interested", "Start application" or "Apply on company site". Buttons for LinkedIn, Indeed, "Save job" and "Share" are never clicked.
- **Sign in / Create account / Verify code / Choose how to apply / Cookie banner / CAPTCHA:** recognized by their fields and wording, for example two password fields means "create account".

After clicking Apply, the extension watches all three outcomes at once:

- **Same tab:** the page changes → check it again.
- **New tab:** a tab opened by this tab → the job's link moves to the new tab. The old tab is closed once the form is found.
- **Popup:** a dialog with fields appears in the page → only the fields inside the dialog are read and filled. Forms inside iframes (Greenhouse embeds) already work.

Sites that need something unusual can be taught with **Train mode**, which gets a new "this is the Apply button" action saved in the site recipe.

## Step 2 — Accounts (Workday and others)

- **Dashboard profile page:** a new "Job-site password" field, encrypted and never shown again after saving. The page checks it against the usual rules (8+ characters, upper and lower case, a number, a symbol) so most sites accept it.
- **Creating an account:** profile email, the password twice, and the "I agree" box. Then "Create account" is pressed (this is not the application Submit). Then one of:
  - **Logged in** → go on to the form.
  - **"Verify your email"** → park the job and wait for the link (Step 3).
  - **"Account already exists"** → sign in instead.
- **Signing in:** profile email + password. A wrong password → "Needs you: sign-in failed" (no password resets).
- **Saved on the server** (new table `site_accounts`): profile, site, created / verified, date. The dashboard lists these accounts per profile.
- **Safety:**
  - The password is only typed into a password box on the job site that asked for it.
  - It is never sent to DeepSeek, never written to logs, and hidden in snapshots.

## Step 3 — Email: verification links and codes from Outlook

- **The Outlook tab:** the extension opens Outlook in a pinned tab of the runner window and keeps it there. It first checks that the logged-in account is the **profile's email**. If not, it stops with "Log into <email> in Outlook".
- **Waiting:** when a job waits for an email, the extension remembers the time and the site/company name. Every 30 seconds it refreshes the inbox **and the Junk folder**. It only looks at emails **newer than the request**, so an old link is never used, and matches them by:
  - sender or subject naming the site/company, or
  - words like verify, confirm, activate, code.
- **A link:** the confirm/verify/activate link is taken from the email (it must point to the job site or its ATS). It is opened in the **job's own tab**. If the site then shows the sign-in page, the extension signs in again and goes on to the form.
- **A code:** the code is taken from the email (4–8 digits or letters near words like "code"). It is typed into the code field, including sites with one box per character, and the extension presses Continue / Verify.
- **Waiting rules:**
  - The job is parked and the run goes on with the next job.
  - Parked jobs are resumed between jobs.
  - "Resend" is pressed once after 1 minute if the site has it.
  - When the time limit passes: "Needs you: email did not arrive". The tab stays open, and you can press **Check email again** on that row later.
  - The run is finished only when no job is still waiting.
- **Privacy:**
  - Email content is read in your browser only. It is not stored and not sent anywhere.
  - The only things used are the one link or code, which go into the job tab.

## Step 4 — Filling and stopping before Submit

- **Filling:** the same full autofill as now (all steps, all fields, resume + cover letter attached), with two additions:
  - **Email-code questions inside the form** use Step 3: press "Send code", wait, type the code.
  - **When a site changes the page while filling**, the page check runs again, so a sign-in popup in the middle of the form is handled.
- **At the last step:** the tab is left on the page with the Submit button, the tab group is turned green, and the job's application is saved on the server as **"Ready to submit"** (new status).
- **After you submit:** when the site shows "Thank you for applying", the extension marks the job **Applied** by itself. You can still mark it by hand.

## Step 5 — Panel and limits

- **Jobs tab:**
  - **Auto bid (N)** next to Generate. Same profile rules as Generate.
  - At most `LIMITS.batchMax` jobs per run.
- **New Bid section** (in the Apply tab):
  - **Rows:** one per job, showing state, step and countdown.
  - **Clicking a row** goes to its tab.
  - **Buttons:** Pause / Resume / Stop, and "Check email again" for a job that gave up waiting.
- **Limits:**
  - **10 minutes of active work per job.** After that: "Needs you: took too long".
  - **Tabs:** at most 25 bid tabs open (setting). When there are more jobs, the run waits until you close or submit some.
- **Crashes:** the run is saved in the extension storage. After a Chrome restart or an extension reload it carries on with the jobs that are not finished.

## Build order

1. **Page check + Apply-button following** (same tab / new tab / popup), with tests on copies of real pages. `V4-1…`
2. **Bid run:** Auto bid button, waiting for resumes, one-by-one runner, tab groups, Bid list, saving the run. `V4-2…`
3. **Accounts:** profile password field (server + dashboard), `site_accounts`, sign up / sign in. `V4-3…`
4. **Outlook reader:** inbox + Junk, finding links and codes, parked jobs, resend, time limits. `V4-4…`
5. **Codes inside forms** and the page check while filling. `V4-5…`
6. **Finish:** "Ready to submit" status, "Thank you" detection → Applied, docs, and the V4 manual-test table in TEST_CASES.md.

Setup after building:
- `pnpm db:migrate` (new table + status)
- restart `pnpm dev`
- `pnpm ext:build`
- reload the extension (it asks for the new "tabGroups" permission)
- set the job-site password on each profile
- log into Outlook in Chrome

## Honest limits

- **Outlook's page layout can change,** like DeepSeek's. Reading it is built to survive small changes, and a self-check ("Test email reading" on the panel) shows whether it still works.
- **Some sites will still need you:** CAPTCHA, phone verification by SMS, unusual sign-up questions, or a broken site. Those tabs are left open, marked orange, with the reason.
