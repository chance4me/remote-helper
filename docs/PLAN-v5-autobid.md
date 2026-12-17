# Resume Helper — Version 5 plan: Auto bid, one job at a time

2026-11-21 · Builds on v4 (PLAN-v4-autobid.md). Test IDs: `V5-…` (U = unit test, M = manual test by you in Chrome).

## Goal in one sentence

You select jobs and press **Auto bid**. The jobs line up in the Bid tab and are done **one at a time, start to finish**: make the resume, find the application form, create an account or sign in when the site needs one, handle the email check, fill every page, and stop before the final Submit. Hybrid mode (Apply tab) uses the same fill engine, so every engine fix helps both.

## Why v4 Auto bid broke while hybrid works

Hybrid does one thing at a time while you watch. v4 Auto bid opened up to 25 tabs, made resumes for later jobs in the same DeepSeek while filling an earlier job, and let jobs waiting for an email jump back in mid-way. DeepSeek and the pages fought over the active tab: empty answers and half-filled pages. The fix is the order of work, not a second engine.

## Decisions (your answers, 2026-11-21)

| Topic | Decision |
|---|---|
| Order of work | **One job all the way** (resume, then apply) before the next job starts. |
| Waiting for a verification email | **Wait up to 1 minute in place.** No email: press "Resend" (once), set the job aside (tab stays open) and start the next job. Come back to it **between jobs** when the email arrives, up to **5 minutes** in total. |
| Optional cover letter box | **Upload only when it is required.** |
| Dash rule | **No dash punctuation** (—, –, or a spaced " - ") in cover letters and form answers. Hyphens inside words stay (full-time, T-Mobile). The resume text is not changed. |
| Delete on a job row | **"Not bidding this job":** deletes its resume, cover letter and job on the server and closes its tab (like the Todo tab's Delete; refused when applied). A separate **×** only removes the row. |
| Job history | **In the extension**, plus failure snapshots saved on the server. No database change. |

## The flow

Steps of one job: **Making resume → Apply form → Account → Email check → Auto fill → Final check → Ready for you.** Account and Email check happen only when the site needs them (otherwise shown as –).

- Exactly one job, and one step of it, at any moment. The next job starts when the current one is Ready, Needs you, Failed or Skipped (or set aside for its email).
- **Making resume:** the same queue and DeepSeek runner as hybrid. A resume already made for the job is reused; an applied job is skipped.
- **No-progress timer:** a step with no progress for **60 seconds** (setting) stops the job with the reason, a page snapshot and a screenshot; the next job starts. Progress = page changed, field filled, DeepSeek still writing or waiting for its turn. Making resume has its own limits.
- **Job problems** (CAPTCHA, form not found, password rejected, site error): the job becomes Needs you / Failed, its tab stays open, the next job starts.
- **Run problems** (DeepSeek logged out / human check / usage limit / network, Outlook logged out, server offline or login expired): the **whole run pauses** with a red banner and **Resume**; the job continues from where it was. Network-type problems retry by themselves after 2 minutes.
- **Status line** at the top of the side panel, on every tab: "Auto bid 3/10 · Senior Engineer at Acme · Auto fill · 0:41", with Pause / Stop / Resume. Click it to show the job's tab.
- **Job details** (click a row): the steps, a timeline with times, every field (label, value, where it came from, why it was left empty), the reason it stopped, snapshot links. Files: resume PDF / DOCX, cover letter, log file. Buttons: Open tab, Again (from the failed step), Mark applied / Cancel applied, Chat, Delete, ×.
- **Check before start:** DeepSeek runner on and logged in, profile email, job-site password, phone / city / state in the profile (warnings).
- Pressing **Auto bid** during a run of the same profile adds the jobs to the end of the line.

## Form engine fixes (both modes)

| # | Point | Today | Fix |
|---|---|---|---|
| 1, 11, 12 | Required fields, links, GPA | Required = HTML flags, "*" / "(required)" in the label. Optional LinkedIn is filled from the profile; GPA has no rule (DeepSeek may invent one). | Required from all clues (HTML flags, star or "Required" near the label incl. CSS stars, the "(optional)" convention, site markers, the site's own errors after Next). Links (LinkedIn, website, GitHub, X, Facebook, social) and GPA **only when required**. |
| 2 | Phone | Number without +1 only when a country-code picker exists. | National number by default; format from the box (placeholder, max length); country picker set; required Home/Work phone = mobile number; optional extra phones left empty. |
| 3 | State | "FL" only matches options that contain "FL" as a word. | US states, DC, territories, Canadian provinces table: "FL" = "Florida" = "FL - Florida" = "Florida (FL)" = "US-FL"; search boxes get "Florida". |
| 4 | Next / Save and continue | Fixed word list; no Next found = "last page, ready". | Score every button (words, position, style, fixed bars, frames); last page only when Submit is the form's main button or a review page; check the page moved; on errors fix the named fields and retry once. |
| 5 | Cover letter, uploads | Only fields labelled "cover letter". No re-check after an upload. | Upload slots classified from label, heading, nearby text, name/id; required cover letter only; fields first, uploads last (upload-first sites: upload first); re-check fields the site filled from the resume and correct them; prefer "Apply manually". Dash rule. |
| 6 | "Select One" / "-- No answer --" | Only "Select…" words count as empty (JazzHR's "-- No answer --" counts as answered and is skipped). | Empty by structure: empty option value, site placeholder style, same as the placeholder text, wider word list. Question + helper line read as one question. |
| 7 | Salary | DeepSeek's text ("$170,000–$185,000", "$160K"). | Digits only ("150000"): profile salary, else the first number of the answer (K = 000); min/max boxes; range dropdowns pick the option holding the number. |
| 8 | Multi-choice | Picked chips are not read back: a later round asks again and adds a contradictory pick. | Read chips back; one answer per field per page; one pick unless "select all that apply". |
| 9 | Search dropdowns | Typed text is left when no suggestion appears. | Try full text, then shorter forms; pick the first suggestion; confirm; else clear and mark ✗. |
| 10 | Dates | Typed as text (Workday per part). | Native date boxes set directly; common calendars opened and the day clicked; else typed in the box's format and checked for errors. |

After each page: every field is read again and compared with what was meant; a required empty field gets a second method, then ✗; only then Next.

## Stages

| Stage | What | Status (2026-11-21) |
|---|---|---|
| 1 | One-job-at-a-time Auto bid, steps per job, no-progress timer, run problems pause, status line, job details and files, Delete / ×, add to a running line | **Built** — `src/bid/plan.ts`, `src/bid/bid-runner.ts`, `src/panel/BidTab.tsx`, `src/panel/BidStatus.tsx` |
| 2 | Engine quick fixes: placeholders (#6), state table (#3), salary (#7), one answer per field (#8), required clues + links/GPA rule (#1/11/12), phone (#2), dash clean-up | **Built** — `resume-helper-shared/src/answers.ts`, `src/autofill/rules.ts`, reader |
| 3 | Next button scoring + error retry (#4), cover letter slots and upload order + re-check after uploads (#5) | **Built** — `findNextButton` (content.ts), fill loop (service.ts), `uploadPurpose` |
| 4 | Search dropdowns (#9), dates (#10), DeepSeek help for email links / codes (links replaced by [LINK 1]… so the real link stays in the browser) | **Built** — `src/autofill/dates.ts`, filler, `maskMail` (shared mail.ts) |
| Manual tests (M) on real sites | V5 tables in TEST_CASES.md | **Waiting for you** |

**Setup after updating:** no database change. Restart `pnpm dev` (shared code changed), reload the extension (already built: `.output/chrome-mv3`).

After each stage: what to test is added to TEST_CASES.md (V5 table).

## Fixes from the real-site screenshots (2026-11-23)

Found from the saved failure snapshots (`resume-helper-server/storage/snapshots/2026-11-23`), tests V5-50…59:

| Problem seen | Cause | Fix |
|---|---|---|
| Greenhouse dropdowns "Could not choose the option" (country +1, visa, Gender…); race got many chips | The value check read React-Select's "select__input-container" (its class says "container"), so every pick looked empty; a multi-select's identity changed with each chip, so it was asked again every round | `comboRoot` finds the box that shows the value; the identity of a dropdown uses its question box; a chip already there is never clicked again; a list that shows a value is not re-forced after Next errors |
| "Location (City) = United States +1" | A saved Greenhouse recipe (id candidate-location) matched the Country picker at the same place | A different id is never the same element |
| Workday "How Did You Hear About Us?" typed as text; phone number typed into "Country Phone Code" and "Phone Extension" | Workday prompt lists were not seen as dropdowns; "phone" in those labels meant "phone number" | Workday prompt lists are dropdowns, read level by level ("Job Board › LinkedIn"), a group-only answer goes to DeepSeek inside the group; country code / extension are not the phone; optional extension and suffix stay empty |
| Lever "What is your location?" empty; duplicate "Select…" rows | The country list was cut at 80 (United States is #230); the styled box around the select counted as a second field | Cut lists keep United States / Other / Decline; text answers match every option; a box around a visible select is not a field; country lists answered from the profile |
| Location search boxes cleared (Greenhouse, Lever "Current location") | Value check (above); Lever's box was a plain text box for us | Boxes with a results list / hidden "selected" box are search boxes; "City, State, Country" picks the suggestion with the city and the state |
| JazzHR City / State / Postal got the street | They have no label of their own | Their placeholder is their label |
| Rippling LinkedIn emptied later | The box showed the text, the site's state did not get it | When the page keeps value attributes in sync and this box's did not follow: typed again for real |
| Greenhouse resume stuck at 0 % | After 5 s without a file name we dropped the file a second time on the box | While the site shows its own upload (progress bar) we wait up to 45 s; a drop only when the page did not react at all |
| JazzHR resume not attached | The file box sits in a closed "Attach resume" section | That section is opened first (never "Paste resume"); after the upload the box is checked again |
| Workday "Start Your Application" window | — | Apply Manually is clicked before filling, also in the Apply tab |
| Second rounds slow and breaking filled fields | Every round opened every dropdown again | Fields answered in this run are not opened again; after-upload and error checks read values only |

Also from the profile, without DeepSeek: race ("Asian (Original China)" → "East Asian", one pick), Hispanic, gender, veteran, disability, sponsorship, authorized to work, 18+.

## Changes of 2026-11-24

- **Workday "How Did You Hear About Us?" (GE Vernova):** every option is a group. The group name shown in the search box was taken for a chosen value; now only the pill counts, clicks go to Workday's own option element, and a required list that still has no pick goes down the groups (DeepSeek's choice, else LinkedIn / Job board / website, else the first). The "Errors Found" summary is not read as a field.
- **Rippling LinkedIn emptied later:** after an upload the fields are checked again for about 16 s (Rippling reads the resume and re-fills the form), and once more before leaving each page; emptied answers are put back.
- **Bid tab:** a color per state, applied rows green, the job being worked on with a blue frame, a NOW tag and a card on top.
- **Delete (Todo, Auto bid) = not bidding:** resumes, tasks and cover letter go; the job is KEPT and marked deleted for the profile (`resume_deletions`), so fetching does not bring it back and "hide deleted" hides it. Todo has "Delete selected". New API: `POST /tasks/discard-bulk`, `POST /jobs/:id/dismiss`.
- **Done again:** Again on any finished job, adding a finished job again, and Todo Auto bid on applied jobs: done once more (`force`), resume reused.
- **Missing resume files:** a resume whose PDF is gone from the storage folder counts as "no resume" (Todo: "Resume files missing", Make again); Auto bid makes it again.
- **Profile rename:** `resumes/<old-slug>` becomes `resumes/<new-slug>` on disk and in the database.
- **Chrome closed:** job tabs closed with the window are marked lost; the Bid tab offers Reopen (and fill again); tabs Chrome restores by itself are linked back by their address.

## Submit by itself (2026-11-24)

Your change of the v4 rule "Auto bid never submits". Setting **Submit by itself** (Bid tab → Settings, on by default); off = the old behaviour (stops at Ready to submit).

New last step **Submit** after Final check:

1. The frame with the application's own Submit button is found (never Upload, Save draft, LinkedIn, newsletter or code buttons; Workday's footer button only when it says Submit). A CAPTCHA on the form → Needs you.
2. Outlook is read once first, so a code the site emails after Submit counts as new (Outlook not logged in: a warning; the run pauses only if a code is really asked for).
3. Submit is pressed **once** (a real click when "Real clicks" is on and the button is really at that spot). It is never pressed twice by itself, also after a pause or a restart.
4. The site's answer is checked for up to 90 s, in every frame:
   - "Thank you for applying / application submitted / received…" (and the Submit button gone, or a confirmation address, or no form left) → **Submitted ✓**: marked applied on the server, a screenshot of the answer kept.
   - A security / verification code asked for (Greenhouse: 8 boxes under the form) → the code is read in Outlook (by the rules; DeepSeek with links hidden when the rules find none; letter-only codes too), typed into the boxes, and the form's Submit pressed again when there is no Verify button. No email in 1 min: Resend, set aside, comes back between jobs (5 min in total), like the sign-up email.
   - "Check your email to confirm" → the link is opened in the job's tab.
   - The site's errors, a CAPTCHA, or no answer in 90 s → **Needs you** with the site's words and a snapshot.
5. **Submit** button on a ready (or fixed Needs you) row and **Submit all ready (N)** at the top: the job goes first in line and its turn only presses Submit on the page its tab shows.

New state **Submitted ✓** (green row, tab group "✓ Applied"; its tab no longer counts against the tab limit). "Ready to submit" tabs are now a cyan group.

## Reliability: dropped connections, uploads, email (2026-11-24, from the run logs)

What the logs, snapshots and screenshots of 10 jobs (12:33–12:45) showed. None of them went through:

| Jobs | What the log said | The real cause |
|---|---|---|
| Ambrook, Brigit (Ashby), Dunhill (Recruiterflow) | "The page did not load" after 20 s | The screenshot shows Chrome's "This site can't be reached — **ERR_TUNNEL_CONNECTION_FAILED**": the proxy / VPN dropped the connection. Auto bid gave up at once. |
| EarnIn, EnCharge, honeycomb (Greenhouse) | Submit → "Resume/CV is required. Cannot read properties of undefined (reading 'uploadFile')" | Greenhouse sets up its resume upload with ONE request when the page opens (`boards.greenhouse.io/uncacheable_attributes/presigned_fields`). The connection dropped it, so the upload broke. The file sat in the input box, our check believed the box, and the site did not have the file. The same error is in 12 Greenhouse snapshots since 11-21. |
| Avertium (Lever), CommonLit (Pinpoint) | "The DeepSeek page reloaded during the answer" / "chat box not found" | The same connection problem in the DeepSeek tab (the CommonLit page also loaded without its stylesheets). Nothing tried again. |
| CMG (Lever) | "No progress for 60 s (Submit)" before Submit was pressed | Reading Outlook took almost a minute on the slow connection. The no-progress timer ignored the read but fired the moment it ended. |
| DoorDash (Greenhouse) | "1 field(s) need you": School | An OPTIONAL School field ("Nanjing University" is not in its list) held the job up. |
| every Greenhouse job | Phone "to check"; "the site changed 3 field(s) after the upload" five times | The site formats the phone number; the saved value "+1 \| +1" was compared with "+1", so short answers counted as changed and were filled again and again. |

**Main reason:** the connection, together with checks that trusted what Auto bid did instead of what the site has.

What changed:

1. **Pages that do not load.** Auto bid now sees which requests of its tabs fail (Chrome's own report, observe only: new permission `webRequest`). It reloads Chrome's error page up to 5 times, waiting 3, 6, 10 and 15 s between tries. If the page is still down and the internet itself does not answer, the run pauses ("check the connection / proxy / VPN") and tries again by itself after 2 minutes. If only this site is down, the job fails ("Again" later).
2. **Pages that loaded without parts of themselves.** When the site's own scripts, data requests or form frame failed, the page is reloaded BEFORE anything is typed (at most 2 times per job). A page that is not recognized, or does not answer, is reloaded the same way.
3. **Uploads.** If the site shows its own error under the upload box, the file is not attached; the site's words are kept and the input is emptied again, so no later check reads it as attached. If Greenhouse's upload is broken, the page is reloaded and filled again (at most 2 times per job, together with item 2).
4. **DeepSeek.** For a page problem (it reloaded, did not load, has no chat box, stopped answering, or showed DeepSeek's own "network error"), the DeepSeek tab is loaded again and the question asked again, up to 3 tries. After that the run pauses and tries again by itself; it does not fail job after job.
5. **No-progress timer.** It starts fresh after every Outlook read.
6. **Only required fields hold a job up.** An optional field that cannot be filled is left empty and shown as skipped, with the reason. In search boxes, when no form of the answer gets a suggestion, Auto bid tries once more after a moment, because the site's search request may have been dropped. A school or employer that is not in the site's list gets its "Other" entry, marked to check.
7. **Values the site reformats.** A formatted phone number counts as filled. "Picked | shown" values are compared part by part, so there are no more fill-again loops. A field the site draws again is listed once in the job details.

**Email and code** (reviewed):

1. **Each email on its own.** Outlook groups emails with the same subject into one conversation. Before, a conversation was remembered as one email, so a new code that joined it was never seen. That happens after a Resend, or when "Security code for your application to X" or "Verify your email" comes again. Now each email is remembered by its conversation and its newest message.
2. **The newest message.** When a conversation shows several open messages, the one the list previews (the newest) is read.
3. **Focused Inbox.** The "Other" tab is read too; emails from new senders often land there.
4. **Faster, and no silent misses.** Folders are switched inside the open Outlook page instead of loading Outlook again twice per check. A full load happens every 3 minutes, or when the page does not answer. If Outlook does not load, it is loaded again (3 tries) and then the run pauses ("check the connection"); before, it kept waiting for an email it could not see.
5. **Emails reach the right job.** Priming (before a sign-up or Submit) no longer swallows an email that just came for a job set aside. While a job waits in place, the jobs set aside are checked too, and each email goes to the job it fits best.
6. **Used once.** A code or link is never used twice.
7. **Typing the code.** The boxes are read back after typing (case does not count). A widget that drops script typing gets real key presses. After typing, the site gets 20 s to take the code. If it still asks, Auto bid presses "Resend" and uses the new code (once); after that the job goes to Needs you. Code pages report their length, and a code of that length is preferred when reading the email.
8. **First start after this update.** The mailbox is read once to learn what is already there; new emails count from then on.

**On your side.** ERR_TUNNEL_CONNECTION_FAILED comes from the proxy / VPN Chrome uses. Auto bid now copes with it, but every dropped connection costs a reload. A steadier proxy node, or the VPN's system / TUN mode, makes runs faster.

## Ideas kept for later

- "Inspect page" button in the Apply tab: how the engine reads each field (required and why, value, options) without filling.
- Every saved failure snapshot becomes a test case for its site.
