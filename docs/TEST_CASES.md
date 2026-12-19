# Resume Helper — Test Cases

Goes with [PLAN.md](PLAN.md). Every step has its own table, and a step is finished only when all its tests pass.

**Types**
- **U**: unit test (Vitest), runs with `pnpm test`.
- **I**: API integration test against the `bidder_test` database (reset before each file).
- **E**: automated browser test (Playwright), with the extension loaded, using the **fake DeepSeek page** and saved Jobright pages. These never use your real accounts.
- **M**: manual test with real Chrome, real Jobright and real DeepSeek. Write the result (pass/fail + note) in the last column.

---

## T0 — Environment

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T0-01 | M | `node -v` | v20.9 or newer (you have 22) | |
| T0-02 | M | `npm install -g pnpm`, then `pnpm -v` | Prints a version, no errors | |
| T0-03 | M | `psql --version` in a **new** terminal | `psql (PostgreSQL) 17.x` (PATH works) | |
| T0-04 | M | `psql -U app -d bidder -c "select 1"` | Returns 1 | |
| T0-05 | M | Same as T0-04 with `-d bidder_test` | Returns 1 | |
| T0-06 | M | Restart the PC, then run T0-04 again without starting anything | Works (the service starts automatically) | |
| T0-07 | M | From another PC on the same network: `psql -h <your-ip> -U app` | Connection refused (database only reachable from this PC) | |
| T0-08 | M | Wrong password: `psql -U app -W` with a bad password | "password authentication failed" | |

## T1 — Workspace and shared package

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T1-01 | M | `pnpm install` at the root | Installs; the `-ref` folder is **not** in the workspace | |
| T1-02 | M | `pnpm lint` and `pnpm typecheck` | 0 errors | |
| T1-03 | U | `slugify("AT&T Inc.")`, `slugify("Café Ünited")`, `slugify("🚀 Rocket")`, `slugify("")` | `at-t-inc`, `cafe-united`, `rocket`, `unknown` | |
| T1-04 | U | `slugify` on a 300-character company name | Result ≤ 60 characters, no trailing `-` | |
| T1-05 | U | `buildFileNames` with a name containing `<>:"/\|?*` | No forbidden Windows characters; full path < 240 characters | |
| T1-06 | U | `joinPrompt` with a prompt containing all 4 placeholders | Every placeholder replaced; nothing appended | |
| T1-07 | U | `joinPrompt` with a prompt without placeholders | Block `--- JOB TITLE / COMPANY / JOB DESCRIPTION` appended exactly once | |
| T1-08 | U | `joinPrompt` with only `{{JOB_DESCRIPTION}}` | Description replaced; title and company **not** appended twice | |
| T1-09 | U | `joinPrompt` with a description containing `{{COMPANY}}`, `$1`, backslashes, emoji, Chinese text | Description inserted unchanged (no second replacement, `$1` stays literal) | |
| T1-10 | U | `joinPrompt` with an empty title or empty description | Throws `JOB_TITLE_REQUIRED` / `JOB_DESCRIPTION_REQUIRED` | |
| T1-11 | U | `resumeSchema` on the reference `resume.json` | Valid | |
| T1-12 | U | `resumeSchema` with `contact` missing, or `experience` not an array | Invalid, and the error names the field | |
| T1-13 | U | `cleanResume`: curly quotes “ ” ‘ ’, en dash –, em dash —, double spaces | Straight quotes, `-`, single spaces | |
| T1-14 | U | `cleanResume`: bullet with `<strong>`, `<em>`, `<script>`, `<img onerror>` | Only `<strong>` remains; other tags removed with their text kept, scripts removed fully | |
| T1-15 | U | `cleanResume`: empty bullet strings, bullets with only spaces | Removed | |
| T1-16 | U | `checkFacts` when the profile has no experience | Skipped, no differences | |
| T1-17 | U | `checkFacts` with the company "Acme, Inc." vs "ACME Inc" | Treated as equal | |
| T1-18 | U | `checkFacts` with a different company or period | One difference listed per changed item | |

## T2 — Database

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T2-01 | I | `pnpm db:migrate` on an empty `bidder_test` | All tables created | |
| T2-02 | I | Run `pnpm db:migrate` a second time | "No changes", no error | |
| T2-03 | I | `pnpm db:seed` twice | One admin user, no duplicate statuses | |
| T2-04 | I | Insert a job with the same `source + source_job_id` twice | The second one is rejected by the unique index | |
| T2-05 | I | Delete a profile that has resumes | Blocked (or soft delete); resumes are not lost | |
| T2-06 | I | Store a profile phone number, then read the raw DB column with `psql` | The column is encrypted (not readable); the API returns the plain value | |
| T2-07 | M | Back up with `pg_dump`, restore into a new database, and count the rows | Same counts | |

## T3 — Auth and approval

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T3-01 | I | Sign up with a new email | User created with status `pending` | |
| T3-02 | I | A pending user calls `GET /api/me` and `GET /api/jobs` | `/me` shows pending; `/jobs` returns 403 `ACCOUNT_PENDING` | |
| T3-03 | I | Sign up twice with the same email (also with different upper/lower case) | Second attempt rejected `EMAIL_TAKEN` | |
| T3-04 | I | Admin approves the user as bidder | Status `active`; the user can call `/api/jobs` | |
| T3-05 | I | Admin rejects a pending user | Login gives `ACCOUNT_REJECTED` | |
| T3-06 | I | Admin suspends an active user who has an open session and a device token | Next request with either returns 401/403 at once | |
| T3-07 | I | Login with a wrong password and with an unknown email | The same generic error for both (no hint which one is wrong) | |
| T3-08 | I | 10 wrong logins in 1 minute | Rate-limited (429) after the limit | |
| T3-09 | I | A bidder calls an `/api/admin/*` route | 403 | |
| T3-10 | I | Create a device token, delete it, then use it | 401 | |
| T3-11 | I | Weak password (< 10 characters) at signup | Rejected with a clear message | |
| T3-12 | M | Dashboard: sign up → see the "waiting for approval" page → admin approves in `/admin/users` → refresh | The user gets in without logging in again | |
| T3-13 | — | (Later) admin 2FA | Not built in this version | n/a |
| T3-14 | I | Every request is logged in `audit_log` for approve / reject / suspend | One row each, with the actor and time | |

## T4 — Profiles and prompts

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T4-01 | I | Create a profile with only a name | Created; slug made from the name | |
| T4-02 | I | Create two profiles with the same name | Second slug gets `-2` | |
| T4-03 | I | Create a profile with an invalid email / phone with letters | Rejected with a field error | |
| T4-04 | I | Send `ssn` or `dob` fields in the request | Ignored (not stored, not returned) | |
| T4-05 | I | Save the prompt 3 times | 3 versions kept; the latest is active; an older one can be restored | |
| T4-06 | I | `GET /prompt-preview` with a sample job | Returns exactly what `joinPrompt` makes (same as T1-06/T1-07) | |
| T4-07 | I | A bidder lists profiles | Sees only profiles assigned to them | |
| T4-08 | I | A bidder opens a profile not assigned to them by ID | 403 | |
| T4-09 | I | Import a reference profile JSON (from the old `Downloads/Remote/Profiles`) | All known fields are mapped; unknown fields listed in the response; no SSN/DOB | |
| T4-10 | I | Import a broken JSON file | Clear error, nothing saved | |
| T4-11 | M | Profile page: edit, save, reload | Values kept; prompt editor keeps line breaks and long text (30,000 characters) | |
| T4-12 | M | Prompt with Windows line endings pasted from Notepad | Stored and previewed correctly (no double blank lines) | |

## T5 — Extension skeleton

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T5-01 | M | `pnpm dev`, load the extension | No errors on `chrome://extensions` | |
| T5-02 | M | Click the extension icon | The side panel opens | |
| T5-03 | M | Settings: server URL empty or wrong (`http://localhost:3999`) | Clear "Can't reach the server" message, no endless spinner | |
| T5-04 | M | Log in with a wrong password | Error message; the password field is kept | |
| T5-05 | M | Log in with a pending account | "Waiting for admin approval" | |
| T5-06 | M | Log in correctly | The profile list loads; only assigned profiles | |
| T5-07 | M | Close Chrome, open it again | Still logged in; the last profile is still selected | |
| T5-08 | M | Admin deletes the device token in the dashboard, then use the extension | "Please log in again", with no crash | |
| T5-09 | M | Stop the server while the side panel is open, then click any button | "Server offline" message; it works again once the server is back | |
| T5-10 | E | Open the side panel without a server | No uncaught errors in the console | |

## T6 — Job capture

Saved Jobright pages (HTML fixtures) are made from your 3–5 URLs.

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T6-01 | E | Fixture job page → capture | Title, company, description, URL, location, salary, work model, founded year, employee min/max, raw size text | |
| T6-02 | E | Fixture where `__NEXT_DATA__` is missing but JSON-LD exists | Captured from JSON-LD | |
| T6-03 | E | Fixture with neither | Captured from the page text; marked "check fields" | |
| T6-04 | U | Company size parsing: "51-200", "10,001+", "1-10 employees", "", "Unknown" | 51/200, 10001/null, 1/10, null/null, null/null | |
| T6-05 | I | Capture the same job twice | One job row (updated), not two | |
| T6-06 | I | Capture two jobs of the same company | One company row | |
| T6-07 | M | Real Jobright job page, free account, logged in → Capture | All fields filled | |
| T6-08 | M | Real Jobright while **logged out**, or on a page that shows an "upgrade" wall | Clear message `JOBRIGHT_LOGIN_OR_LIMIT`, no half-saved job | |
| T6-09 | M | Click to another job inside Jobright (no page reload), then Capture | The new job is captured, not the old one | |
| T6-10 | M | Manual paste: type title, company and description for a non-Jobright job | Saved as source `manual` | |
| T6-11 | M | Edit the captured company name ("Unknown company" → real name) before generating | The edited value is used and saved | |
| T6-12 | M | Description longer than 15,000 characters | Warning shown, nothing cut | |
| T6-13 | M | Description with bullets, emoji, non-English text | Saved and shown unchanged | |

## T7 — DeepSeek snapshots and fake page

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T7-01 | M | Snapshot tool: save the page while **logged out** | File saved to `fixtures/deepseek/logged-out.html` | |
| T7-02 | M | Save while idle (empty new chat) | `idle.html` | |
| T7-03 | M | Save while an answer is streaming | `streaming.html` | |
| T7-04 | M | Save after the answer is finished (with a code block) | `done-codeblock.html` | |
| T7-05 | M | Save with thinking mode on, while thinking | `thinking.html` | |
| T7-06 | M | Save "server busy" or any error banner (if it happens) | `busy.html` | |
| T7-07 | U | Selectors config against every snapshot | Every needed element is found in each snapshot where it should exist, and **not** found where it shouldn't (for example, no stop button in `done`) | |
| T7-08 | E | The fake DeepSeek page can play each scenario: normal, slow, busy, logged out, continue button, refusal, never starts, network drop | Each scenario reproduces the matching real snapshot structure | |

## T8 — DeepSeek driver

E tests use the fake page; M tests use real DeepSeek.

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T8-01 | E | Short prompt "Say hello", normal scenario | Returns the answer text; final state `DONE` | |
| T8-02 | E | 30,000-character prompt | Input read-back matches length and first/last 50 characters; sent as text, not as a file attachment | |
| T8-03 | E | Prompt with quotes, backslashes, `{{ }}`, emoji, Chinese, Windows line endings | DeepSeek input contains exactly the same text | |
| T8-04 | E | Put "BIDDER TEXT" in the clipboard, run a task | The clipboard still contains "BIDDER TEXT" | |
| T8-05 | E | The bidder works in another tab of the main window during a task | The bidder's active tab and focused window never change | |
| T8-06 | E | Run 2 tasks one after the other | The same runner window and tab are reused; a new chat each time | |
| T8-07 | E | The runner tab is checked after start | `autoDiscardable` is false | |
| T8-08 | E | Logged-out scenario | State `LOGGED_OUT` within 15 s + notification; after "login" in the fake page within 10 min, the task continues | |
| T8-09 | E | Logged out for more than 10 min (test with a 5 s limit) | Fails `LOGGED_OUT` | |
| T8-10 | E | Busy scenario that succeeds on the 2nd try | Waits, retries, then `DONE`; 1 retry recorded | |
| T8-11 | E | Busy scenario every time | Fails `SERVER_BUSY` after 3 retries | |
| T8-12 | E | Thinking toggle starts **on** | The driver turns it off before sending | |
| T8-13 | E | Answer never starts | Fails `NO_RESPONSE_START` after 60 s (5 s in test mode) | |
| T8-14 | E | Slow answer that pauses 5 s in the middle of streaming | **Not** marked done during the pause; full text returned | |
| T8-15 | E | Answer longer than the timeout | Fails `TIMEOUT`; DeepSeek's stop button is clicked | |
| T8-16 | E | Continue-button scenario (answer cut once) | Continue clicked; the full joined text returned | |
| T8-17 | E | The user closes the runner tab in the middle | `TAB_CLOSED` within 2 s, not at the timeout | |
| T8-18 | E | The user navigates the runner tab to another site | `NAVIGATED` | |
| T8-19 | E | Stop clicked in the side panel | `ABORTED` within 2 s; DeepSeek generation stopped | |
| T8-20 | E | Service worker stopped in the middle (Playwright stops it) | After restart, the task finishes and the result is delivered once (not twice) | |
| T8-21 | E | Runner window minimized during a task | Still finishes (may be slower, but within the timeout) | |
| T8-22 | E | Two tasks requested at the same time | The second waits; never two chats at once in one runner | |
| T8-23 | E | The user prompt itself contains a JSON example | Only the assistant answer is read, never the user message | |
| T8-24 | E | The answer has a thinking block plus the final answer | Thinking text excluded | |
| T8-25 | E | Refusal scenario | `CONTENT_FILTERED` | |
| T8-26 | E | Network goes offline during streaming | `NETWORK` error, no hang | |
| T8-27 | E | A selector is removed from the fake page (simulated UI change) | `SELECTOR_MISSING` naming the element (for example "send button") | |
| T8-28 | E | Fake page reloads during streaming | Fails clearly (`PAGE_RELOADED`) or retries; no hang | |
| T8-29 | U | Every state change creates a log event with a timestamp | Log has the full path BOOT → … → DONE | |
| T8-30 | M | Real DeepSeek: send a short prompt 5 times in a row | 5/5 done; no focus change; clipboard untouched | |
| T8-31 | M | Real DeepSeek: log out and run a task, then log in | Notification, then it continues | |
| T8-32 | M | Real DeepSeek: a long prompt (your full prompt + a long description) | Full text sent (check the user message in DeepSeek) | |
| T8-33 | M | Real DeepSeek with the runner window behind other windows for 10 minutes | Tasks still finish | |

## T9 — Task queue

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T9-01 | I | Create a task for job + profile | Status `queued`; the prompt is stored with its version | |
| T9-02 | I | Claim | Returns the oldest highest-priority task; status `running`; lease 5 min | |
| T9-03 | I | Two runners claim at the same moment (parallel requests) | They get different tasks, never the same one | |
| T9-04 | I | No heartbeat for longer than the lease, then the worker runs | Task back to `queued` (attempt +1), or `failed` after the last attempt | |
| T9-05 | I | Heartbeat during the lease | Lease extended | |
| T9-06 | I | Runner B sends a result for a task leased by runner A | 409 rejected | |
| T9-07 | I | Cancel a running task | The next heartbeat answers "cancel"; status `cancelled` | |
| T9-08 | I | Retry a failed task | New attempt, status `queued`; old attempts kept in the history | |
| T9-09 | I | Runner stops heartbeats | Marked offline after 60 s on `/runners` | |
| T9-10 | I | A bidder creates a task for a profile not assigned to them | 403 | |
| T9-11 | I | Create a task for a job that already has a `ready` resume for this profile today | Warning `DUPLICATE` returned; a task is created only if `force=true` | |
| T9-12 | M | Dashboard `/tasks`: open a finished task | Step timeline, raw DeepSeek answer, duration and attempts are visible | |

## T10 — Resume pipeline

Uses your prompt and your sample JSON.

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T10-01 | U | Answer = only a fenced JSON block | Extracted | |
| T10-02 | U | Answer = text, then JSON, then more text | JSON extracted; text ignored | |
| T10-03 | U | Answer with two JSON blocks (an example + the real one) | The last valid one with `resume` is used | |
| T10-04 | U | JSON with trailing commas or curly quotes around keys | Repaired, `repaired=true` | |
| T10-05 | U | JSON cut off at the end | `JSON_TRUNCATED`, which triggers the fix round | |
| T10-06 | U | No JSON at all | `JSON_NOT_FOUND` | |
| T10-07 | I | Valid JSON but `experience` missing | `SCHEMA_INVALID`, which triggers the fix round | |
| T10-08 | I | Fix round succeeds | Status `ready`; 1 fix message recorded | |
| T10-09 | I | Fix round fails | Retry in a new chat; after 3 attempts `failed` with the last error | |
| T10-10 | I | DeepSeek returns a wrong phone and email | The final JSON uses the profile's phone and email | |
| T10-11 | I | The profile has experience; DeepSeek changes a company name | Retried once; if still different, `needs_review` with the difference list | |
| T10-12 | I | Skills object order | Kept the same as DeepSeek returned it | |
| T10-13 | M | Real run with your prompt and 3 real jobs | 3 valid resumes; open the JSON and check it reads well | |

## T11 — PDF, DOCX and storage

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T11-01 | U | Render HTML from the reference `resume.json` | Matches the saved reference HTML (snapshot test) | |
| T11-02 | E | Print the PDF in the runner window | PDF created; the print tab never gets focus; it closes after printing | |
| T11-03 | I | Uploaded PDF | Letter size; the text layer contains the candidate name and section headings (readable by ATS) | |
| T11-04 | I | Long resume (3 pages) | Saved, with a "more than 2 pages" warning | |
| T11-05 | I | DOCX | Opens without errors; has all sections, bullets and bold words | |
| T11-06 | M | Open the DOCX in Word and Google Docs | Looks close to the PDF; dates aligned right | |
| T11-07 | I | Files on the server | `storage/resumes/{profile}/{company}/{title}-{date}/First_Last_Resume.pdf/.docx` exist; DB rows have the size and hash | |
| T11-08 | I | Generate the same job twice on the same day | The second folder ends with `-2`; the first files are untouched | |
| T11-09 | I | Company `AT&T / Mobile` | Safe folder `at-t-mobile` | |
| T11-10 | M | Generate a resume, then look in `resume-helper-server/storage/resumes/...` | The PDF and DOCX are there; nothing is saved to the bidder's Downloads folder | |
| T11-11 | M | Open PDF / Open DOCX in the extension | Opens the server file in a new tab (signed link, valid 10 minutes) | |
| T11-12 | M | Download the PDF/DOCX from the dashboard and from the extension | Both work; a bidder cannot download another bidder's profile files (403) | |
| T11-13 | M | The yellow "started debugging this browser" bar | Shows only for 1–2 seconds while a PDF prints, then disappears | |
| T11-14 | I | Upload fails (server stopped during the upload) | Task stays `running`, retries the upload; never marked `ready` without a file | |

## T12 — Batch

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T12-01 | E | Batch of 10 jobs (fake DeepSeek) | 10 `ready`; side panel progress shows "n/10" | |
| T12-02 | E | One job fails in the middle | The batch continues; at the end, 9 ready and 1 failed with a reason | |
| T12-03 | E | Stop during job 4 | Job 4 `cancelled`, jobs 5–10 stay `queued` | |
| T12-04 | E | Skip during job 4 | Job 4 `cancelled`; job 5 starts | |
| T12-05 | E | Close and reopen Chrome during a batch | The batch continues from the next unfinished job | |
| T12-06 | E | Paste the same URL twice, plus one already in history | Duplicates skipped and listed | |
| T12-07 | E | 51 jobs | Blocked: "maximum 50 per batch" | |
| T12-08 | M | Batch running → is the PC kept awake? | The PC does not sleep during the batch; after the batch, normal sleep works again | |
| T12-09 | M | Lock the Windows screen during a batch | Jobs keep finishing | |
| T12-10 | M | End of batch | Notification "9 ready, 1 failed" | |

## T13 — History and applications

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T13-01 | M | Extension History tab | This bidder's resumes, newest first, with PDF/DOCX buttons | |
| T13-02 | I | Mark as applied | Application with status `applied`, `applied_at` = now, one event row | |
| T13-03 | I | Change status applied → screening → technical | One event per change, in order | |
| T13-04 | I | Search applications by company, title, overview and description words | Matching rows only | |
| T13-05 | I | Filter by profile, company, status and date range | Correct rows; the date range uses your local day | |
| T13-06 | I | Delete one; bulk delete 5 | Moved to the trash; hidden from the list | |
| T13-07 | I | Restore from the trash | Back in the list with its history | |
| T13-08 | I | Trash older than 30 days + worker run | Deleted forever (files too) | |
| T13-09 | M | Dashboard application detail page | Job description, resume files, statuses and events all shown | |

## T14 — Stats

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T14-01 | I | 3 applications today, 2 yesterday, `groupBy=day` | Today 3, yesterday 2 | |
| T14-02 | I | Application at 23:59 local time | Counted on that local day, not the next (UTC) day | |
| T14-03 | I | `groupBy=week` and `groupBy=month` across a month boundary | Correct buckets | |
| T14-04 | I | Filter by status and profile | Only matching counts | |
| T14-05 | M | `/stats` page with a custom date range | The numbers match T14 data | |

## T15 — Real-world test

| ID | Type | Steps | Expected | Result |
|---|---|---|---|---|
| T15-01 | M | 50 real Jobright jobs in one batch with your prompt, while you keep using Chrome normally | ≥ 95% `ready` (DeepSeek-side limits are counted separately); every failure has a clear code | |
| T15-02 | M | During T15-01: copy/paste and type in other tabs | The clipboard and focus are never disturbed | |
| T15-03 | M | Average time per resume | Written down here (input for capacity planning) | |
| T15-04 | M | Chrome memory after 50 jobs (Task Manager) | No steady growth; the runner tab stays under about 500 MB | |
| T15-05 | M | Open 5 random resumes (PDF + DOCX) | Correct contact info, no broken characters, good layout | |
| T15-06 | M | Backup and restore after the test | All 50 resumes and files restored | |


## V3 — Autofill (PLAN-v3-autofill.md)

Automated (U/I) tests: `resume-helper-shared/test/autofill.test.ts`, `resume-helper-server/tests/apply.test.ts`, `resume-helper-extension/tests/autofill-reader.test.ts`, `autofill-ui.test.ts`.

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V3-01..02 | U/I | Profile fields + `/apply/context` (403 for others) | pass | ✓ automated |
| V3-10..14 | U | Reader on Greenhouse/Lever/Ashby/React-Select-like fixtures, groups, custom dropdowns, long lists, follow-ups | pass | ✓ automated |
| V3-20..21 | U/I | Context message; apply chat link per job+profile | pass | ✓ automated |
| V3-30..33 | U | Profile mapping, answer memory, reply checker, "Man" → "Male" | pass | ✓ automated |
| V3-40 | U | Tooltip: Insert profile value; Generate → edit → Insert → learned | pass | ✓ automated |
| V3-50..52 | U | Fill + check every kind; follow-up round | pass | ✓ automated |
| V3-60, 63 | U/I | Recipes apply; shared API, admin-only delete | pass | ✓ automated |
| V3-15 | M | Real Greenhouse, Lever, Ashby, Workday: Apply tab → **Show fields**: every question listed with the right options | | |
| V3-23 | M | Resume queue keeps running while autofill asks the DeepSeek apply tab | | |
| V3-41 | M | Greenhouse: click Last Name → Insert; "Compensation expectations?" → Generate → edit → Insert | | |
| V3-53 | M | **Autofill page** on the 4 platforms: count ✓ / ✎ / ✗; nothing submitted; Workday page 2 after Next | | |
| V3-64 | M | Train a missed field, Save for this site, reload → Autofill uses it; a second bidder gets it | | |
| V3-70 | M | Done: edited answers appear under the profile's "Saved application answers" | | |
| V3-72 | M | Attach resume on Greenhouse and Workday: the PDF shows as uploaded | | |

## V3.1 — Autofill fixes and additions (2026-11-18)

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V31-01 | U | DeepSeek answer found in a reused chat even when old answers re-render / vanish ("empty answer" bug) | pass | ✓ automated (dom.test.ts) |
| V31-02 | U | Phone with a country-code picker → number only, "(323) 375-4386" | pass | ✓ automated |
| V31-03 | U | Multi-step: clicks Next / Continue, never Submit or "Continue with LinkedIn"; stops on site errors | pass | ✓ automated |
| V31-04 | I | Profile JSON export → import (create / overwrite by name) incl. saved answers; old-format file rejected | pass | ✓ automated |
| V31-05 | I | Todo Delete: tasks + resume removed; job deleted only when unused; refused when applied | pass | ✓ automated |
| V31-06 | I | Cover letter saved / loaded; application status for the Apply tab | pass | ✓ automated |
| V31-07 | M | Apply tab → Autofill page on a reused job: DeepSeek JSON is read and fields are filled (no "empty answer") | | |
| V31-08 | M | Workday: Autofill page goes through all steps and stops before Submit (or at a step with ✗ required fields) | | |
| V31-09 | M | Generate cover letter → edit → Attach: PDF uploaded (or typed into a "Cover letter" box) | | |
| V31-10 | M | Tooltip checkbox on/off works at once without reloading the page; tooltip is see-through | | |
| V31-11 | M | Dashboard: Applications sort by every column, colored status, click a row → detail page; profile Save shows a toast | | |

## V4 — Auto bid (2026-11-19)

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V4-11 | U | Page check: job page + Apply (LinkedIn / Save ignored), Workday Apply → "Apply Manually", form beats Apply, sign up / sign in / "account exists" / wrong password, "check your email", code page (1 box / 6 boxes, Send code), "Thank you" page | pass | ✓ automated (bid-pages.test.ts) |
| V4-12 | U | Sign up fills email + both passwords + terms box (not marketing), clicks Workday's click layer; code into 6 boxes; never "Easy Apply" | pass | ✓ automated |
| V4-21..23 | U | Resume → queued as soon as its own resume is ready; failed resume / already applied skipped; one job at a time; email-found job first; tab limit; resend after 1 min, give up after 5; tab groups; LinkedIn skipped | pass | ✓ automated (bid-plan.test.ts) |
| V4-31..32 | I | Job-site password encrypted, never listed; assigned bidder gets it per site; strangers 403; site accounts saved, "verified" kept | pass | ✓ automated (apply.test.ts) |
| V4-41..44 | U | Codes (digits / letters+digits, not years / prices), verify links (job site / ATS, Outlook safe links unwrapped), email ↔ waiting job matching, Outlook list + message reading | pass | ✓ automated (mail.test.ts, bid-pages.test.ts) |
| V4-M1 | M | Dashboard profile: set job-site password (weak one warned), Accounts table fills during a run | | |
| V4-M2 | M | Bid tab → **Test email reading** with the profile's Outlook logged in: account + email count shown | | |
| V4-M3 | M | Jobs tab → select 3 jobs (Greenhouse, Lever, Workday) → **Auto bid**: resumes made, each job opens when its resume is ready, tabs grouped ✓ / ✎ / ⏳, nothing submitted | | |
| V4-M4 | M | Workday: Apply → Apply Manually → Create Account → verification email read → link opened → Sign in → all steps filled → stops before Submit | | |
| V4-M5 | M | A job page whose Apply opens a new tab (Jobright, company site): the job follows the new tab, the old one is closed | | |
| V4-M6 | M | Code by email (a site with "enter the code we sent"): code typed from Outlook; with 2 jobs waiting, each gets its own email | | |
| V4-M7 | M | No email in 5 min → "Needs you" with reason; "Again" waits again; Pause / Resume / Stop work; 25-tab limit message | | |
| V4-M8 | M | After you press Submit on a ready tab, the site's "Thank you" page marks the job Applied | | |

## V4.1 — Auto bid fixes (2026-11-19)

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V41-01 | U | One DeepSeek answer at a time: resume runner, apply chat and PDF printing never overlap; order kept; a stopped waiter lets the next go | pass | ✓ automated (deepseek-lock.test.ts) |
| V41-02 | U | A link DeepSeek gives is used only when it is in the profile or resume ("https://twitter.com/brian" dropped) | pass | ✓ automated |
| V41-03 | U | Every link / URL question is a link question (Twitter, Other website, LinkedIn Link, Website link…) | pass | ✓ automated |
| V41-M1 | M | Auto bid 5+ jobs while resumes are still being made: no "empty answer"; the panel log shows "DeepSeek is busy (…): waiting for it" | | |
| V41-M2 | M | Lever LINKS: optional links without profile data stay empty ("–"); Rippling "LinkedIn Link *" filled from the profile (or ✗ "add it to the profile") | | |
| V41-M3 | M | Rippling: a box the site empties after filling is typed again (or marked ✗) | | |
| V41-M4 | M | Bid tab → **Chat** opens the job's DeepSeek apply chat; its title starts with "Application questions — <job title>" | | |

## V5 — Auto bid, one job at a time (PLAN-v5-autobid.md, 2026-11-21)

### Stage 1 — the line, steps, no-progress timer, status line, job details

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V5-01 | U | One job at a time: nothing starts while a job has its turn; a job whose email arrived goes first, then "Again" / paused jobs, then the line; a job set aside does not block; tab limit only for new tabs; Auto bid during a run adds only new jobs | pass | ✓ automated (bid-plan.test.ts) |
| V5-02 | U | Steps: each new step closes the one before; a ready job shows Account / Email as "not needed"; a stop marks the running step ✗; set aside = ⏳; an email that never came = ✗ | pass | ✓ automated |
| V5-03 | U | No-progress timer: 60 s without progress stops the job; the fill engine's long steps (within their own limit), the in-place email wait and a set-aside job do not count | pass | ✓ automated |
| V5-04 | U | DeepSeek logged out / human check / limit, Outlook logged out, server login, runner off pause the whole run; network problems retry by themselves (2 min); job problems do not pause | pass | ✓ automated |
| V5-05 | U | Resume step: queued / running = wait; ready with PDF = go to the site; applied = skipped; failed = reason (with its code) | pass | ✓ automated |
| V5-06 | U | Status line: "Auto bid 2/3 · <title> at <company> · Auto fill · 0:41"; paused with a problem shows the problem; finished shows the result | pass | ✓ automated |
| V5-07 | U | Log file has the result, steps, snapshot keys, fields and timeline; warnings before start (no job-site password, no phone / state) | pass | ✓ automated |
| V5-M1 | M | Select 3 jobs → **Auto bid**: the Bid tab lists all 3; only the first one moves (Making resume → Apply → … → Ready); the second starts only after the first is Ready / Needs you | | |
| V5-M2 | M | The line at the top of the side panel shows the current job, its step and its time on every tab; click it → its tab shows; Pause / Resume / Stop work from there | | |
| V5-M3 | M | A site that sends a verification email: it waits up to 1 min; if no email, it presses Resend, the row shows ⏳ "Set aside until …", the next job starts; when the email arrives it comes back between jobs | | |
| V5-M4 | M | Log out of DeepSeek during a run: the run pauses with a red line "DeepSeek is logged out…"; log in, press Resume: the same job continues | | |
| V5-M5 | M | A job that gets stuck (e.g. a page that never loads its form): after 60 s it becomes ✎ Needs you with "No progress for 60 s (…)", the details show the saved page snapshot + screenshot keys, the next job starts | | |
| V5-M6 | M | Row details: Resume PDF / DOCX open, Cover letter shows the text (or "no cover letter"), **Log** downloads a .txt with steps, fields and timeline; the Fields list shows each value and where it came from | | |
| V5-M7 | M | **Delete** on a finished row: confirm → its resume and job are gone on the server (Resumes page) and the tab closes; on an applied row Delete is disabled. **×** only removes the row | | |
| V5-M8 | M | Press **Auto bid** again during a run (same profile, 2 more jobs): they are added at the end of the line | | |

### Stage 2 — form engine quick fixes (both modes)

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V5-10 | U | "Nothing chosen yet": "-- No answer --" (JazzHR value resumator_no_selection), "Select One", "Make a selection", "Choose your answer", "—" are empty; "Select file", "Yes", "None" are not | pass | ✓ automated (answers.test.ts) |
| V5-11 | U | States: "FL" = "FL - Florida" = "Florida" = "Florida (FL)" = "US-FL"; Virginia ≠ West Virginia, Kansas ≠ Arkansas; only in lists of states | pass | ✓ automated |
| V5-12 | U | Salary digits only: "$160K" → 160000, "$170,000–$185,000" → 170000; salary questions found (JazzHR "provide your salary requirements") | pass | ✓ automated |
| V5-13 | U | Phone: national digits ("+1 (323) 375-4386" → 3233754386); home / work / other phones are secondary | pass | ✓ automated |
| V5-14 | U | One pick for "How many years…" ("7+ years" never with "5-6 years"); several for "Skills" / "Select all that apply"; GPA and social link questions | pass | ✓ automated |
| V5-15 | U | No dash punctuation in written text; hyphens inside words, links and emails stay | pass | ✓ automated |
| V5-20 | U | Reader: JazzHR "-- No answer --" dropdowns are empty and required (`<i class="asterisk">*`); a placeholder element = empty; picked multi-select chips are read back; "(optional)"-only forms make the rest required; State dropdowns get the "state" meaning | pass | ✓ automated (autofill-reader.test.ts) |
| V5-21 | U | Optional LinkedIn / Twitter / GPA stay empty even with profile data; required ones are filled (GPA never made up) | pass | ✓ automated (answer-rules.test.ts) |
| V5-22 | U | Phone digits; "include country code" boxes get the full number; optional home phone empty, required = mobile; country-code dropdown "United States (+1)"; phone type "Mobile" | pass | ✓ automated |
| V5-23 | U | State dropdown picks "FL - Florida", search box types "Florida"; salary from the profile; DeepSeek salary text cut to digits; dashes removed from written answers only | pass | ✓ automated |
| V5-M10 | M | JazzHR (applytojob.com) questions showing "-- No answer --" are all answered | | |
| V5-M11 | M | A State dropdown with "FL - Florida" options is filled from the profile's "FL" | | |
| V5-M12 | M | Optional LinkedIn / Website / GitHub / Twitter / GPA boxes stay empty (–); a required LinkedIn (*) is filled | | |
| V5-M13 | M | Salary boxes get plain digits ("150000"); phone boxes the 10-digit number; an optional Home phone stays empty | | |
| V5-M14 | M | A "years of experience" multi-select gets ONE choice, also after pressing Autofill page again | | |
| V5-M15 | M | Cover letters and written answers have no "—", "–" or spaced " - " | | |

### Stage 3 — Next buttons, upload boxes, after-upload check (both modes)

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V5-30 | U | Next buttons by score: "Next: Experience", "Continue →", "Save & Continue", "Review", arrow buttons named "Next"; never Back / drafts / Skip / sign-in / menus / Submit; the bottom bar's main button beats a text link; the last page only when a Submit button is on it | pass | ✓ automated (autofill-steps.test.ts) |
| V5-31 | U | Upload boxes: label first, then what is around it ("Attach" under "Cover Letter" = cover letter); transcripts / additional documents = other; an optional cover letter text box stays empty | pass | ✓ automated (answer-rules.test.ts) |
| V5-32 | U | A field the site flags (aria-invalid, an error message next to it) is marked; upload boxes carry their name and nearby text | pass | ✓ automated (autofill-reader.test.ts) |
| V5-M30 | M | A multi-step form whose button says something unusual ("Save & Proceed", an arrow, "Next: Education"): every step is filled; a page without Next or Submit stops with "no Next or Submit button found" (not "Ready") | | |
| V5-M31 | M | Next shows "This field is required" for an optional-looking link: the extension fills it (from the profile) and presses Next once more | | |
| V5-M32 | M | Greenhouse "Cover Letter" (Attach / Enter manually): optional = left alone; required = the cover letter PDF is attached | | |
| V5-M33 | M | A site that reads the uploaded resume and changes the job title / name: after the upload the extension's answers are back in the boxes; questions that appear only after the upload are answered | | |
| V5-M34 | M | A required upload we do not have (transcript) shows ✗ "attach it by hand" and the job is "Needs you" | | |

### Stage 4 — search boxes, dates, DeepSeek help for verification emails

| ID | Type | Check | Expected | Result |
|---|---|---|---|---|
| V5-40 | U | Dates: "11/21/2026", "21/11/2026", "November 21, 2026", "21st Nov 2026", "Immediately", "2 weeks" read without a time-zone shift; written in the box's format (MM/DD/YYYY default, DD-MM-YYYY, MM/YYYY) | pass | ✓ automated (dates.test.ts) |
| V5-41 | U | The site's calendar: opened, walked to the month (also with month / year dropdowns), the day clicked; a "MM/DD/YYYY" text box is a date field; without a calendar the date is typed in the box's format | pass | ✓ automated |
| V5-42 | U | Search boxes try shorter forms ("Longwood, FL" → "Longwood" → "Longw"); no suggestion at all = the box is cleared and marked ✗ (never left with typed text) | pass | ✓ automated |
| V5-43 | U | Verification links written as plain text in the email are found | pass | ✓ automated (mail-ai.test.ts) |
| V5-44 | U | DeepSeek help: the email goes with addresses hidden as [LINK n] (the token never leaves the browser); its answer (link number or code) maps back | pass | ✓ automated |
| V5-M40 | M | Greenhouse "Location (City)": typing the profile city picks the first suggestion; a city with no suggestion leaves the box empty with ✗ | | |
| V5-M41 | M | A date with a calendar popup (start date / today's date): the date is picked in the calendar and the site shows no date error | | |
| V5-M42 | M | A verification email whose link is plain text, or worded oddly: the job continues (the Bid log shows "Asking DeepSeek which part of … is the verification link" when the rules found nothing) | | |

### V5.1 — fixes from the real-site screenshots (2026-11-23)

Each widget was rebuilt in the tests from the saved page snapshots (`resume-helper-server/storage/snapshots/2026-11-23`).

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-50 | U | Greenhouse React-Select (visa, country "+1", Gender, race): the chosen value is read from the value box, not from "select__input-container"; a multi-select keeps one identity while chips are added; a pick already shown as a chip is never added again; a dropdown already showing a value is not opened again | pass | ✓ automated (v5-sites.test.ts) |
| V5-51 | U | A Train-mode recipe with another element's id (Greenhouse "Location (City)", id candidate-location) never lands on the phone's Country picker | pass | ✓ automated |
| V5-52 | U | Workday prompt lists: "How Did You Hear About Us?" is a dropdown, read level by level ("Job Board › LinkedIn"); a group-only answer opens the group and DeepSeek picks inside it; "Country Phone Code" shows its pill and is never the phone number; "Phone Extension" stays empty | pass | ✓ automated |
| V5-53 | U | Lever: a real select in a styled box is ONE field, its question without the option texts; a cut country list keeps "United States"; the profile country is chosen; a text answer matches every option of the select | pass | ✓ automated |
| V5-54 | U | Search boxes that only take a picked suggestion (Lever "Current location", Greenhouse "Location (City)"): typed "Longwood", the suggestion with the city AND the state is picked | pass | ✓ automated |
| V5-55 | U | JazzHR address: City / State/Province / Postal boxes take their placeholder as the label (not the street address) | pass | ✓ automated |
| V5-56 | U | A box the site did not take (Rippling LinkedIn: the value attribute stays behind while the other boxes follow) is typed again with real typing; plain pages are not typed twice | pass | ✓ automated |
| V5-57 | U | Uploads: Greenhouse swaps the input for a progress bar, we wait and never drop a second copy; JazzHR "Attach resume" is opened first (never "Paste resume") | pass | ✓ automated |
| V5-58 | U | From the profile: "Asian (Original China)" → "East Asian" (or "Asian"), one pick only; Hispanic → No; sponsorship / authorized to work / "without sponsorship" from Work eligibility | pass | ✓ automated |
| V5-59 | U | Workday "Start Your Application" window → Apply Manually (also in the Apply tab's Autofill page) | pass | ✓ automated |
| V5-M50 | M | Workday (archwellessentials / gevernova): "How Did You Hear About Us?" gets a choice inside a group (e.g. Job Board › LinkedIn); Country Phone Code keeps "United States (+1)"; Phone Extension stays empty; Suffix stays empty | | |
| V5-M51 | M | Greenhouse new form (airlockdigital, finitestate, opensesame, block): Country +1, visa / Yes-No questions, Gender, Veteran show ✓ (not "Could not choose the option"); Location (City) picks "Longwood, Florida, United States" | | |
| V5-M52 | M | Greenhouse block: the race question gets ONE chip ("East Asian"), also after Next shows errors for other fields | | |
| V5-M53 | M | Greenhouse resume upload: the progress bar finishes and the file name shows; no "Resume/CV is required" | | |
| V5-M54 | M | Lever peerspace: "What is your location?" = United States; "Current location" picks a suggestion; no duplicate "Select... Yes No" rows in the panel | | |
| V5-M55 | M | Rippling nikohealth: LinkedIn Link stays filled after the whole page is done (no "This field is required") | | |
| V5-M56 | M | JazzHR (applytojob): City / State / Postal get the city, state and ZIP; the resume shows next to "Choose File" | | |
| V5-M57 | M | A second round on any form (after an upload or after Next errors): only the missing fields are read and answered; filled dropdowns are not opened again | | |

### V5.2 — Workday groups, Rippling, Auto bid colors, delete = not bidding, lost tabs (2026-11-24)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-60 | U | Resume files deleted by hand from the storage folder: Todo shows "Resume files missing" (no file ids); queueing makes a new resume | pass | ✓ automated (server tasks-pipeline.test.ts) |
| V5-61 | U | Todo Delete (one or several): resumes / tasks go, the job is KEPT and marked deleted; hidden with "hide resume deleted"; gone from Todo | pass | ✓ automated (server) |
| V5-62 | U | Renaming a profile renames its resume folder on disk and in the database; files still open | pass | ✓ automated (server) |
| V5-63 | U | Workday list where every option is a group (GE Vernova): "Errors Found" is not a field; read group by group; a plain group answer or no match still gets a choice inside a group (the likeliest, a job board, since V5-142); the group name in the search box is not a value | pass | ✓ automated (v5-sites-2.test.ts) |
| V5-64 | U | A finished / applied job added again goes back in line (resume reused, done even when applied) | pass | ✓ automated |
| V5-M60 | M | GE Vernova Workday: "How Did You Hear About Us?" gets a pill (e.g. LinkedIn); no "Errors Found" row in the panel | | |
| V5-M61 | M | Rippling: LinkedIn Link is still filled ~20 s after the resume upload (the Apply log says "our answers are back in" if Rippling emptied it) | | |
| V5-M62 | M | Bid tab: the job being worked on has a blue frame, NOW tag and a card on top; applied rows are green; ready / needs / failed / waiting / skipped have their colors | | |
| V5-M63 | M | Bid tab Delete: the job leaves the Todo tab; the Jobs tab shows it as "Deleted"; with "hide deleted" ticked it is not shown, also after fetching again | | |
| V5-M64 | M | Close Chrome during a run, start it again: the Bid tab shows "Chrome was closed: N job tab(s) are gone"; Reopen and fill again opens and fills them; with "Continue where you left off" the restored tabs are linked again by themselves | | |
| V5-M65 | M | Rename a profile on the dashboard: its folder under storage/resumes is renamed; old resumes still open | | |
| V5-M66 | M | Delete a resume folder by hand: Todo shows "Resume files missing"; Auto bid selected / Make again makes a new resume | | |
| V5-M67 | M | Todo: select several, Delete selected; select applied jobs and Auto bid selected (they are done again) | | |

### V5.3 — job history, Submit by itself (2026-11-24)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-65 | U | A job whose resume was deleted (or whose application was deleted and the trash emptied) stays hidden with "hide resumed" / "hide applied"; the list says "Resumed before" / "Applied before" | pass | ✓ automated (server tasks-pipeline.test.ts) |
| V5-70 | U | The application's Submit button is found (not Upload / Save as draft / LinkedIn / newsletter / code / menu buttons; Workday footer only when it says Submit) and clicked once; "Next" never clicks Submit | pass | ✓ automated (bid-submit.test.ts) |
| V5-71 | U | After Submit: thank-you page = confirmed; a "submitted" toast is not an error; Greenhouse 8 code boxes = code (8); code typed into the boxes, then the form's Submit; site errors; "check your email" page | pass | ✓ automated |
| V5-72 | U | Submitted state: finished, green group, not counted in the tab limit, Submit step done; Ready leaves Submit open; added again forgets the old Submit | pass | ✓ automated |
| V5-73 | U | Email codes of letters only (Greenhouse) alone on their line after "code"; the code boxes' length is preferred; DeepSeek's letter-only code only when the email shows it | pass | ✓ automated (shared mail.test.ts) |
| V5-M70 | M | Greenhouse job, Submit by itself on: the form is submitted, the 8-character code is read in Outlook and typed, the "Thank you for applying" page shows; the row says Submitted ✓ and the Jobs / Todo tabs show it applied | | |
| V5-M71 | M | Lever / Ashby / JazzHR / Rippling: submitted, the thank-you page is recognised, marked applied | | |
| V5-M72 | M | Workday review page: Submit pressed (real clicks on), the confirmation recognised | | |
| V5-M73 | M | A form with a missing or wrong answer: after Submit the site shows its error, the job goes to Needs you with the site's words (orange group) | | |
| V5-M74 | M | The code email is slow: Resend after 1 min, the job is set aside and finished when the email comes; Outlook logged out when a code is asked: the run pauses | | |
| V5-M75 | M | Submit by itself off: the job stops at Ready to submit; the row's Submit and "Submit all ready" submit them one at a time | | |
| V5-M76 | M | Pause / close the extension right after Submit: when it goes on, Submit is NOT pressed again; only the answer is checked | | |

### V5.4 — dropped connections, uploads the site did not take, email review (2026-11-24)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-80 | U | Greenhouse upload where the site shows its own error ("…reading 'uploadFile'"): not attached, the site's words kept, the input emptied. An earlier error that goes away with the upload: attached. The error reader ignores the label, progress and success lines. A plain form is attached within 3 s | pass | ✓ automated (v5-reliability.test.ts) |
| V5-81 | U | Failed requests that break a page: connection errors only; the site's own scripts / data / form frame count; analytics, images and cancelled requests never; a CDN script counts only for a page that was not recognized; a one-line description | pass | ✓ automated |
| V5-82 | U | Final check: an optional field that could not be filled is skipped (DoorDash School); a required unanswered field and a required upload the site did not take need you | pass | ✓ automated |
| V5-83 | U | A phone number the site formats counts as filled; sameValue handles phone formats, "picked \| shown", case / punctuation, and "contains" only when loose | pass | ✓ automated (+ shared reliability.test.ts) |
| V5-84 | U | Outlook: a stamp per message (a new message in a conversation is new; reading it changes nothing); the newest body of a conversation is read; folders switch by a click; Focused and Other are both read; mailId | pass | ✓ automated |
| V5-85 | U | A code page reports its length; the code boxes are read back, with real key presses when needed; a widget that upper-cases still counts; Greenhouse, subject-line and inline codes are read; phone numbers, zip codes and years never are | pass | ✓ automated (+ shared) |
| V5-86 | U | Mail watcher with a fake Outlook: a new code in an old conversation is found; an email for a job set aside survives another job's priming and goes to its job; nothing is used twice; an old code is never used; the first start after the update only learns; folders are not reloaded for every check | pass | ✓ automated (mail-watcher.test.ts) |
| V5-M80 | M | Proxy off for a moment (or a bad node): the job tab shows "This site can't be reached"; Auto bid reloads it ("try 2 of 5…") and goes on once it loads. Internet down for good: the run pauses with "check the connection / proxy" and goes on by itself | | |
| V5-M81 | M | Greenhouse whose resume upload says "…reading 'uploadFile'": the page is reloaded and filled again, the resume shows its file name, and Submit goes through | | |
| V5-M82 | M | The DeepSeek tab reloads or does not load during an answer: "Loading DeepSeek again and asking again (try 2 of 3)", and the fill goes on | | |
| V5-M83 | M | Greenhouse with an optional School not in its list: "Other" is picked or the field left empty; the job is submitted | | |
| V5-M84 | M | Outlook with Focused Inbox on: a verification email in "Other" is found | | |
| V5-M85 | M | A second code for the same company (Resend, or a second job there): the new code is read, not the old one | | |
| V5-M86 | M | Two jobs set aside while a third submits: each email goes to its own job | | |

### V5.5 — server on another computer (ngrok), upload review (2026-11-25)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-90 | U | File links name the address the caller used (ngrok's forwarded host, a LAN address, or PUBLIC_URL), never "localhost"; the extension downloads files from the server URL in Settings with its token and the ngrok header; ngrok's warning / offline page is never taken for a file or an answer | pass | ✓ automated (server public-origin.test.ts, extension server-files.test.ts) |
| V5-91 | U | "Add Resume" / "Select Cover Letter" menus are not questions; "Autofill from resume" boxes are told apart from the Resume upload | pass | ✓ automated |
| V5-M90 | M | Extension on a second computer, server through ngrok: the resume is attached on Greenhouse / Lever / Ashby; the row's PDF link opens | | |
| V5-M91 | M | Ashby with "Autofill from resume" and "Resume": only the Resume upload gets the file; Rippling gets one copy, not two | | |
| V5-M92 | M | Jobvite "Add Resume": the file goes into the upload box and "Add Resume" no longer needs you | | |
| V5-M93 | M | Server / tunnel stopped while a job attaches its resume: the run pauses ("Can't reach the server") instead of the job going on without a resume | | |

### V5.6 — the emailed code is typed as soon as the email arrives (2026-11-25)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-92 | U | A letters-only code written inline after "…code…:" is read by the rules when it has the code boxes' length (no DeepSeek) | pass | ✓ automated (shared reliability.test.ts) |
| V5-93 | U | Outlook says "the list changed": the waiting job looks at once; an empty Junk folder answers in under 1 s; the list watcher reports a new email | pass | ✓ automated |
| V5-M94 | M | Greenhouse Submit: the 8-character code is typed within about 5 s of the email showing in Outlook | | |
| V5-M95 | M | A job set aside (Resend pressed) while another job fills: its code is typed in its own tab right away ("Typing the emailed code in its tab now…"), the other job keeps going, and the set-aside job then goes first to check the answer | | |

### V5.7 — two computers, one login: each computer's DeepSeek makes its own resumes (2026-11-25)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-94 | U | A resume queued on a computer is claimed by that computer's runner only, also while it is offline (it waits for it); dashboard tasks by any runner of the user; a runner id of another user is ignored. The "Run tasks in this browser" option is gone (always on) | pass | ✓ automated (server two-computers.test.ts) |
| V5-M96 | M | Main computer and laptop both running: Auto bid on the laptop makes its resumes in the laptop's DeepSeek window; the main computer's DeepSeek stays idle | | |

### V5.8 — the DeepSeek window for form answers (2026-11-25)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-95 | U | A saved DeepSeek tab counts only while it shows chat.deepseek.com (a job tab or Outlook that got its number after a restart does not) | pass | ✓ automated (deepseek-window.test.ts) |
| V5-M97 | M | Make a resume first (DeepSeek resume window opens), then autofill a form: a second DeepSeek window opens next to it for the answers; both work at the same time | | |
| V5-M98 | M | Minimize the DeepSeek windows, then autofill: the answer window is shown again (not focused) and answers | | |
| V5-M99 | M | Restart Chrome, then autofill: a DeepSeek window opens (no job / Outlook tab is used instead) | | |
| V5-M100 | M | The job window lies over the DeepSeek answer window: on each question the DeepSeek window comes to the front, answers, and the focus goes back to the job window (no "DeepSeek returned an empty answer") | | |

### V5.9 — faster Auto bid (2026-11-25)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-96 | U | A new apply chat sends the job / applicant data and the first questions in one message | pass | ✓ automated (apply-speed.test.ts) |
| V5-M101 | M | Run 5 jobs: from the second job on, "Making resume" is already done when its turn starts ("Resume being made ahead"); DeepSeek never answers two things at once | | |
| V5-M102 | M | A new form: the log shows ONE "New apply chat … with the questions" message, no separate "ready" round; the answers are as good as before | | |
| V5-M103 | M | Final check → "Pressing Submit…" now takes a few seconds (Outlook was read during the fill) | | |

### V5.10 — uploads finish before Submit, Jobs tab site search, BambooHR State (2026-12-04)

| ID | Kind | What | Expected | Result |
|---|---|---|---|---|
| V5-97 | U | BambooHR "State": one required "State" dropdown (not "State –Select–", not optional), its states read from the menu found by data-menu-id after they load, Florida picked | pass | ✓ automated (bamboohr.test.ts) |
| V5-98 | U | "Still uploading": a progress bar / "Uploading… 63%" at an upload box counts; 100%, a page step bar and "Profile 50% complete" do not | pass | ✓ automated |
| V5-99 | U | The site of a job (greenhouse, ashby, workday, rippling… or the apply host); ?site=greenhouse lists only Greenhouse jobs; the main search finds apply links | pass | ✓ automated (shared + server job-site.test.ts) |
| V5-M104 | M | A BambooHR job: State is filled from the profile (no "Please make a selection") | | |
| V5-M105 | M | A slow resume upload: the log says "A file is still uploading: waiting…", Next / Submit is pressed only after it shows the file | | |
| V5-M106 | M | Jobs tab: each job shows its site chip; typing "greenhouse" in Site (or clicking a chip) lists only Greenhouse jobs | | |

### V5.11 — loading pages, closed jobs, Jobs table, Todo site search (2026-12-04)

| ID | Type | Case | Result | Notes |
|---|---|---|---|---|
| V5-100 | U | A blank page with a spinner (Ashby before its app is drawn; only `<noscript>` text) is "still loading", not "no form"; a page with real text is not | pass | ✓ automated (page-loading.test.ts) |
| V5-101 | U | "No longer accepting applications", "has been filled", "Job not found", "posting has expired" = closed job (skipped); a page with an Apply button stays a job page | pass | ✓ automated |
| V5-102 | U | Jobs tab: remote only, unknown company data, hide applied / applied companies / resumed / deleted are always on (no checkboxes) | pass | ✓ automated |
| V5-103 | U | Todo site search: by site name or any part of the apply link; empty = all | pass | ✓ automated |
| V5-M107 | M | Auto bid an Ashby job whose page is slow: the log says "still loading… waiting", reloads after 40 s if needed, then fills the form | | |
| V5-M108 | M | Jobs tab is a table (sortable column titles, colored columns, site chips); auto-fetch offers every 5/15/30/60 min; no "refresh saved jobs" | | |
| V5-M109 | M | Todo tab: type "greenhouse" in Site, "select ready", Auto bid selected: only Greenhouse jobs are bid | | |

### V5.12 — applied jobs leave, company check, faster and surer Submit (2026-12-05)

| ID | Type | Case | Result | Notes |
|---|---|---|---|---|
| V5-104 | U | Submit waits at most 8 s for the Outlook reading; a code that arrives after the press while it still reads stays new | pass | ✓ automated (mail-watcher.test.ts) |
| V5-105 | U | After Submit the site flags a question (Ashby Location typed but its suggestion not taken): it is named and filled again once, then Submit again; Submit first closes a box still being typed in | pass | ✓ automated (page-loading.test.ts) |
| V5-106 | U | /applications/company-check: another job of an applied company counts (any case / spaces); "saved" and trashed ones do not; other bidders get 403 | pass | ✓ automated (server company-check.test.ts) |
| V5-M110 | M | Todo: applied jobs are not listed; "Mark applied" removes the row | | |
| V5-M111 | M | Auto bid: an applied job's tab closes by itself; a job of a company applied to before is skipped "Already applied to …" before its resume is made | | |
| V5-M112 | M | Ashby (UFORCE): Submit is pressed and confirmed; if the site ignores it, "pressing it again" in the log; never "No progress for 60 s (Submit)" | | |
| V5-M113 | M | DeepSeek logged out during a fill: the run pauses at once ("log in, then Resume"), no job ends with "No progress" | | |
| V5-107 | U | `leftForYou`: Ready / Needs you / Failed jobs become Applied when you submit or mark them | | |
| V5-108…113 | U | tests/v5-dec7.test.ts: Greenhouse "Yay!" confirmation; Workday "… loading" not an upload error; blank Workday step = loading with its step; email sign-in way; Autofill with Resume; source questions / cover box names | | |
| V5-M115 | M | Greenhouse job whose thank-you page says "Yay! You've submitted…": Applied ✓, no "confirm the email address" wait | | |
| V5-M116 | M | Workday job with a resume upload on "My Experience": never goes back to step 1; the log never says "Reloading" after step 1 | | |
| V5-M117 | M | Workday "Start Your Application": "Autofill with Resume" clicked, the resume uploaded on its step, Continue | | |
| V5-M118 | M | Workday "How Did You Hear About Us?" (groups with › levels): a choice is in before Save and Continue (log: "… was picked" when none was answered) | | |
| V5-M119 | M | A form with a REQUIRED cover letter upload next to the resume: the letter is written, its PDF goes into the cover box, the resume into the resume box | | |
| V5-M120 | M | A sign-in page with Google / Apple / email buttons: "Sign in with email" is clicked | | |
| V5-114 | U | Workday greys out "Save and Continue" / shows its loading page while saving a step: waited for (up to 3 min), clicked when ready; after the click the next step is read only once drawn; still greyed out → "busy", never "no Next button" | pass | ✓ automated (v5-dec7.test.ts) |
| V5-M121 | M | Workday (Flowserve, Las Vegas Sands): after "My Information" the job goes on to "My Experience" and further; the log never says "no Next or Submit button found" while Save and Continue is on the page | | |
| V5-115 | U | Workday "Verify your candidate account" (Greystar): the written address is the link; an address broken over several lines is joined again; the line after it ("Thanks.") is not glued on | pass | ✓ automated (shared mail-ai.test.ts) |
| V5-116 | U | Languages: English only (a list -> English, never "English and Chinese"; "another language? / bilingual?" -> No; text -> English); programming languages untouched | pass | ✓ automated (v5-dec7b.test.ts) |
| V5-117 | U | The log names the clicked button ("Autofill with Resume"), never the inner action name ("manual") | pass | ✓ automated (v5-dec7b.test.ts) |
| V5-118 | U | /snapshots/link gives a signed link only to the owner (admin: any); /snapshots/view opens it without a session, in a sandbox; a bad signature 401, a strange key 404 | pass | ✓ automated (server snapshot-link.test.ts) |
| V5-M122 | M | Auto bid: every job that reaches Submit (or Ready for you) shows "🖼 Before Submit" in its row; clicking it opens the whole form as a picture in a new tab | | |
| V5-M123 | M | Workday account email (Greystar "Verify your candidate account"): the link opens in the job's own tab and the account is verified, without a "Resend" | | |
| V5-M124 | M | A form asking for languages: only English is chosen / typed | | |
| V5-119 | U | Workday "wrong email or password" dialog: sign-in with bad_login; its "Create Account" link is clicked | pass | ✓ automated (v5-dec7.test.ts) |
| V5-M125 | M | A site where the remembered account does not exist (Kaleris): sign-in refused → "creating one" → account created, email link, form; if the site says the account exists → Needs you "reset the password" | | |
| V5-120 | U | "Verify your account before you sign in": the verification email already in the mailbox (seen before, even its link used once) is found for this company; a new-email wait ignores it; another company's email is never taken | pass | ✓ automated (mail-watcher.test.ts) |
| V5-M127 | M | Workday sign-in says "Verify your account before you sign in" (Associated Bank): the link from the email already in Outlook opens in the job's tab, then it signs in again and fills; no email there → "Resend" pressed at once, the new email used | | |
| V5-121 | U | Workday review page note "X.pdf successfully uploaded" (role=alert) is no error (Submit / Next); "Congratulations! Your application has successfully been submitted." with an account offer (password boxes) = submitted; a real sign-up page stays sign-up | pass | ✓ automated (v5-dec7.test.ts) |
| V5-M128 | M | Workday (Clio) Submit: the Congratulations box → Applied ✓, its tab closes; no "Submit did not go through … successfully uploaded" | | |
| V5-122 | U | A Yes/No list that did not open the first time is opened once more and read as a list (never "type to search"); one that never opens stays a search box | pass | ✓ automated (v5-dec7.test.ts) |
| V5-M129 | M | Greenhouse (Conga) "Are you related to anyone who works at Conga?": "No" is chosen; the log may say "list(s) read again without typing"; "o2" is never typed into a box | | |
| V5-123 | U | Workday "Create Account" that ignores script clicks while the page restyles: the real click is made (once) and counts only when the form reacts; a form that never reacts = "did not react", not done; snapshots show "••••••" for passwords | pass | ✓ automated (v5-dec7.test.ts, bid-pages.test.ts) |
| V5-124 | U | A field the site drew again (Greenhouse Education "school0" → "school1") is found again by its sig / label, never typed into the focused box; a gone box is not filled; real typing only into the focused box; a slow upload (name after 11 s, box drawn again) = attached, no second copy | pass | ✓ automated (v5-dec7c.test.ts) |
| V5-125 | U | Workable: an upload with a "cancel uploading" button / bar in data-role="dropzone" is busy; a greyed "Submit application" is waited for (then "Submit is here"), and one that never turns on is "greyed out", never "no Next or Submit button" | pass | ✓ automated (v5-dec7c.test.ts) |
| V5-126 | U | A web address inside a written answer that is not in the profile or resume is taken out (sentence tidied); known ones and emails stay | pass | ✓ automated (v5-dec7c.test.ts) |
| V5-M132 | M | Workable (Ammortal): the log waits for the resume upload, then "Last page: the Submit button is on this page"; no made-up GitHub / LinkedIn address in the answers | | |
| V5-127 | U | Workday search prompts ("No Items." until Enter): "No Items." is not an option; School searched with Enter, exact one picked; required school not in the list = its first option (check); optional = left empty; Skills: each skill of the answer in the list, none = first option of a broad search | pass | ✓ automated (v5-dec7d.test.ts) |
| V5-128 | U | A text question that says what to write when it does not apply ("If you have no familial relationships please write 'n/a'", "(N/A if none)", "If not, enter None"): an empty / "N/A" / "No" answer becomes exactly those words; a real answer stays; questions that do not say keep "n/a" as no answer | pass | ✓ automated (shared not-applicable.test.ts) |
| V5-129 | U | Emailed code read fast: the hidden Outlook tab's pauses are ended by the background (Chrome stretches a hidden tab's timers to once a minute); a code the Outlook list shows in full is taken without opening the email, a cut one is not; after Submit the code box is found without the full page check | pass | ✓ automated (v5-mail-speed.test.ts) |
| V5-130 | U | Greenhouse security code: the 8 one-character boxes (only the first labelled) are one 8-character code, typed one per box; "Incorrect security code" = a refused code (not a form error: no refill, no second Submit); code boxes are never form questions | pass | ✓ automated (v5-dec7f.test.ts) |
| V5-131 | U | A code email that names another company ("…your application to Xero") is never used for this job, also when it is the only job waiting; "Sayari" fits "Sayari Labs, Inc.", "CrowdStrike" fits "Crowd Strike" | pass | ✓ automated (shared mail-company.test.ts) |
| V5-M136 | M | Greenhouse security code with several Greenhouse code emails in Outlook: the code of THIS company's email is typed, one digit per box; a refused code: the newer code from Outlook is typed, else "Resend" | | |
| V5-132 | U | While a job waits for its email, the Outlook tab is put on screen (moved next to the job's tab when it is in another window); the job's tab comes back when the email is found / the wait ends | pass | ✓ automated (v5-mail-speed.test.ts) |
| V5-133 | U | Workday date (MM / DD / YYYY + 📅): the day is picked in Workday's calendar (also another month), typing only as a fallback; Workday's "Error: … is required and must have a value" (inputAlert) marks the field so it is filled again; the label is the question's title | pass | ✓ automated (v5-dec7g.test.ts) |
| V5-M138 | M | Workday (TNSI) "When are you available to start?": the calendar opens, the day is clicked, "Save and Continue" goes on with no "required" error | | |
| V5-134 | U | Workday step with a search list left open (Field of Study / Skills): the whole page is aria-hidden behind it, so "Save and Continue" counted as missing. Open lists are now closed first (Escape with key number 27, a real Escape, then a click beside the form) before Next / Submit is looked for | pass | ✓ automated (v5-dec7h.test.ts) |
| V5-M139 | M | Workday (Campbell's) My Experience with Field of Study and Skills: after filling, no list stays open and "Save and Continue" is pressed (no "Step 3: no Next or Submit button found") | | |
| V5-135 | U | Workday sign-in "You need to reset your password due to an administrator request. Click Forgot Password to continue." (and "password expired", "must change your password") is its own account message (reset): the runner goes to Create Account at once; if the site then says the account exists, the job stops with "press Forgot Password, set the job-site password, then Again". Workday's hidden message list in its scripts does not count | pass | ✓ automated (v5-dec7h.test.ts) |
| V5-M140 | M | Workday (Thomson Reuters) sign-in with the reset message: the log says "creating a new account instead", the Create Account form is filled; if Workday refuses (email exists), the reason names Forgot Password | | |
| V5-136 | U | Before Next, "required field(s) need you" counts only boxes the page shows EMPTY (read again) or flagged by the site; a required box Workday filled itself or drew again does not stop the step; the message names the fields; an optional box left empty (Phone Extension) gets no red outline | pass | ✓ automated (v5-dec7i.test.ts) |
| V5-M141 | M | Workday (ServiceTitan) My Information: every box shows a value → "Save and Continue" is pressed (no "Step 2: 1 required field(s) need you"); a stop, when there is one, names the field | | |
| V5-137 | U | "I have a preferred name" is ticked only when the profile has its own preferred name; Address Line 2 only from the profile (never the answer memory / DeepSeek) | pass | ✓ automated (v5-dec7i.test.ts) |
| V5-M142 | M | Workday My Information: "I have a preferred name" stays unticked, Address Line 2 stays empty (profile without one) | | |
| V5-138 | U | CAPTCHA on the form: a solved one (its answer box filled, by a captcha helper or by hand) is read as a normal form marked captcha; not solved = captcha (with the site's words if any). The runner waits up to 1 min, presses Submit ONCE, and stops at any error / CAPTCHA / no reaction after it (no second press, no refill). A full-page "are you human" check is waited for once (1 min) before Needs you | pass | ✓ automated (v5-dec7j.test.ts) |
| V5-M143 | M | applytojob (Opti9) with "I'm not a robot": with your captcha helper on, the log says "waiting… / solved: pressing Submit", the job turns Applied ✓; without it, after ~1 min Submit is pressed once and the job stops in Needs you with the reason | | |
| V5-139 | U | Cloudflare's box on the page: Rippling draws it (after Apply) inside a closed shadow root, so it is found by its answer input `cf-turnstile-response` in a box at least 120 x 40; empty answer = captcha marked Cloudflare's, filled = passed (the form is read again); kept hidden (drawn only when needed) = no box; Cloudflare's frame (other sites) and its full-page check ("Verify you are human … security by Cloudflare") are Cloudflare's, a reCAPTCHA or another "are you human" page is not. Next.js's hidden page-title announcement (role="alert", "Apply - Senior Software Engineer") is never the site's error; a real role="alert" message still is | pass | ✓ automated (v5-cloudflare.test.ts) |
| V5-140 | U | The runner and Cloudflare's box after Submit: passed by itself within 8 s = nobody called; still there after 8 s = a Chrome notification "Rippling: click the Cloudflare box" ("<company> · <title>. Click the box in the tab in front…") once, and the job's tab in front (its window shown again when minimized); passed = "waiting for the site's answer", the notification goes, the thank-you page = Applied ✓; not passed 1 min after the call = Needs you "Cloudflare's box was not passed (you were called for it)…"; another CAPTCHA after Submit = Needs you at once as before; clicking the notification brings the tab to the front again. The box is never clicked by the extension | pass | ✓ automated (v5-submit-run.test.ts) |
| V5-M144 | M | Rippling job with "Submit by itself" on: after Apply, Cloudflare's box shows. If it turns green by itself, no notification and the job turns Applied ✓. If it waits: within ~10 s the notification "Rippling: click the Cloudflare box" appears and the tab comes to the front (also from another window or a minimized one); click the box: the job turns Applied ✓ and the notification goes; clicking the notification brings the tab back. Nobody clicks: Needs you about a minute later with the Cloudflare reason. No "Submit did not go through. The site says: Apply - …" any more | | |
| V5-141 | U | The site already had this application: Lever's "already-received" page after Submit ("Your application was already submitted. … We received your previous application on …"), or the site's own "you have already applied" message after Submit, = confirmed, marked as already in: the job turns Applied ✓ (marked on the server), its note says "Applied ✓ (the site already had this application)" with the site's words. The same page after you pressed Submit on an autofilled tab also marks it applied. Lever's usual thank-you page is not marked "already"; "If you have already applied, …" never counts | pass | ✓ automated (v5-already-received.test.ts, v5-submit-run.test.ts) |
| V5-M145 | M | A Lever job this profile already applied to (the same posting saved twice): after Submit, Lever shows "Application already received"; within a few seconds the job turns Applied ✓ with "(the site already had this application)" and its tab closes, no 90 s wait and no Needs you | | |
| V5-142 | U | Workday "How Did You Hear About Us?" always gets a choice (BCBSRI, WFS, Baker Hughes: "Step 2: 1 required field(s) need you (✗)"). On a page like the real one (a virtual list that keeps only the rows in view, levels in the same list with a "← group" header, Escape does nothing, clicking the box again closes it): the list is read with its levels, every row of a long group (BCBSRI "Job Sites" 14, WFS "Direct" 25), and closed after reading by a click beside the form; a choice scrolled out of view is still clicked (rows looked up again by their text right before each click); a group answer ("Job Sites", "Direct", "Job Board" among 16 groups) gets DeepSeek's choice inside it, else the likeliest (a job board); a list left open inside a group, scrolled down, goes back to its first level; nothing like the answer in a required list = the likeliest choice, never empty; rows that take only real clicks are clicked for real; groups that open nothing: Workday's search (Enter) finds a choice, and the list shown before Enter is not taken for its results. A required source list with nothing like the answer now gets a job board (Job Board › Glassdoor), not the first option (V5-63 changed) | pass | ✓ automated (v5-workday-source.test.ts, v5-sites-2.test.ts) |
| V5-M146 | M | Auto bid on a Workday job with "How Did You Hear About Us?" (BCBSRI, WFS, Baker Hughes or any with a ">" group in that list): on My Information the field shows a pill (a job site inside the group, e.g. "LinkedIn", or the answer's own choice), the list is closed, and the step goes on with no "Step 2: 1 required field(s) need you (✗): How Did You Hear About Us?" | | |
| V5-143 | U | The account form's own button (Thomson Reuters "Could not sign in"): Workday's top bar "Sign In" (first in the page) is never pressed, the form's button under its click layer gets the real click; a header "Sign in" link is passed over; a Workday Create Account (Kaleris) whose clicks do nothing is sent with the form's own submit and its hidden button | pass | ✓ automated (v5-accounts.test.ts) |
| V5-144 | U | "Invalid Token" after the emailed link (Stryker) is a refused link, not a wrong password; "Wrong email address or password." is still a wrong password; "the link has expired" / "invalid link" = a refused link; a message already on the page and a cookie banner closing are not the site's answer to Sign In (the real click is made); an emptied password box is an answer (one press only); the link fingerprint | pass | ✓ automated (v5-accounts.test.ts) |
| V5-145 | U | Workday's sign-in box still loading (three dots: Blue Cross RI, Quantiphi "Could not find the application form ("Sign In")") = loading, waited for; once drawn = the sign-in page | pass | ✓ automated (v5-accounts.test.ts) |
| V5-146 | U | A sign-up page with one password box (UKG "Create your account") is a sign-up page; "The user already exists." leads to "Log in"; the login page presses Continue, never "Continue with Google"; a one-box page whose error line says the email is taken is a sign-up page; "Already registered? Sign in" is no "exists" | pass | ✓ automated (v5-accounts.test.ts) |
| V5-147 | U | A job page's share buttons are no sign-in choices (EA, IBM "Stuck on the choose login page"): the Email / LinkedIn share buttons and the header Login are passed over, Apply is clicked; a real "Sign in with email" choice page is still one | pass | ✓ automated (v5-accounts.test.ts) |
| V5-148 | U | "Are you human" checks: only what is on screen counts. jobdiva's hidden "Quick security check" (in a 0 x 0 box) = the job page as it is, also with a token in it; shown = a CAPTCHA page, Cloudflare's; Cloudflare's full-page check is Cloudflare's; a sign-in page with Cloudflare's box stays a sign-in page with the box noted (solved = no box); a page with only an unsolved box = CAPTCHA; the invisible reCAPTCHA badge is no box, a reCAPTCHA box a person ticks is one | pass | ✓ automated (v5-accounts.test.ts) |
| V5-149 | U | Cloudflare's box on every site and at every stop (the runner): a sign-in page with the box: the notification "<Site>: click the Cloudflare box" after about 8 s and the tab in front, nothing typed while waiting, then the sign-in and the notification cleared; not passed in 1 min = Needs you "Cloudflare's box on the sign-up page was not passed (you were called for it)…"; a CAPTCHA box that is not Cloudflare's: no notification, Needs you after 1 min; a form step with the box: notification, then the step is filled again; any other Needs you / Failed stop with the box on the page: one notification, its reason says to click the box; no box = no call; the site's name in the title (Jobdiva, hireflow.example.org, example-corp.com) | pass | ✓ automated (v5-accounts-run.test.ts) |
| V5-150 | U | The emailed link refused ("Invalid Token"): after the account is made the run signs in (no "Sign-in failed"); asked to verify again with only the refused link in the mailbox: "Resend" is pressed, the refused link is not opened again | pass | ✓ automated (v5-accounts-run.test.ts) |
| V5-151 | U | jobdiva "Register with Us": the "Start with my resume" card (a plain div, no button) makes the page a "how do you want to apply?" choice and the press reaches the card; the same words on a form, or in a long paragraph, are no choice | pass | ✓ automated (v5-accounts.test.ts) |
| V5-152 | U | Lever "Address URL ✱" (name urls[Address]) is a link box, not the street address: a required one gets the profile's website, else its LinkedIn, else no rule answer (never a made-up address); an optional one stays empty; "Street Address" stays the street address | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-153 | U | Values the site typed in itself that are not the profile's are replaced with the profile's: Postal Code "62443" for a Longwood, FL address, Country "Greece", Country Phone Code "Greece (+30)" or "Canada (+1)"; the same value in another form is kept (ZIP+4, phone formats, "United States of America", "1511 Monica Joy Circle"); a profile with no country never changes a country; a country list whose options were not read gets "United States" / "United States of America (+1)" by its text | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-154 | U | The form found emptied right before Submit (most typed answers gone; or, drawn again, most required boxes empty) counts as lost and is filled again once; one empty box is no lost form | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-155 | U | Workday's full-screen picker (Field of Study / Skills in a narrow window): its Search box ("Expanded") and its rows are no questions; it is found with its own Search box and closed with "Done" (else its X); two left open are both closed before the page is looked at | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-156 | U | Ashby: the "Success" box (Crosswalk Health) and thank-you words on a page with no form = confirmed; "We couldn't submit your application. No need to apply to every role…" (Assured) = a refusal (errors, blocked), also in place of the form and in an alert over it; an ordinary error is no refusal | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-157 | U | After Submit the site still at work = loading: a blank page with a spinner (Payscale), Workable's "Submitting…", Rippling's switched-off "Apply" with its spinner, a busy Apply that still shows (form + loading); an ordinary Submit is not busy | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-158 | U | Every cookie box is tried: after a "Cookie Preferences" link, the "Ok" of TrustArc's sheet is pressed (Playlist / ClassPass) | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-159 | U | "The page you are looking for doesn't exist." (Blattner, Workday) = a closed job | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-160 | U | Workday questionnaire (Northrop Grumman): the question is read from the fieldset's legend ("Have you been suspended or debarred…", required), never the button's name "d0311a3e…" | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-161 | U | Workday after a guest Submit (Pitney Bowes) "You must create a new password below to complete your application" = the site asks for an account; a thank-you that only offers an account stays a thank-you | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-162 | U | A Workday-like calendar is closed with its OK button | pass | ✓ automated (v5-platforms-pages.test.ts) |
| V5-163 | U | The runner after Submit: Ashby's refusal = Skipped with its words, no second Submit, nothing marked applied; still loading after 90 s = waited for (up to 4 min), then Applied; still loading after 4 min = Needs you; a busy Apply that still shows is never pressed again; an unchanged form that is not busy is pressed again once; the account page = the account is made with the job-site password (never written in the log), the same page for up to 20 s is waited for, then the thank-you = Applied; still the account page after that = Needs you, never a second account | pass | ✓ automated (v5-platforms-run.test.ts) |
| V5-164 | U | A required "Have you been referred by an employee …? If so, please list." (GuidePoint, Greenhouse) = "No"; "Referred by" / "Employee Referral Name" = "N/A"; "How were you referred" / "Referral source" stay "how did you hear" questions; an optional referral box is not forced; one box "City, State & Zip Code" = "Longwood, FL 32779" | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-165 | U | Workday "X" (and every box in "Social Network URLs") is a link question: only a link from the profile or resume; a made-up one ("https://www.brian.com", Velera) is dropped and a required one needs you | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-166 | U | A required upload we do not have (Evolent's government photo ID) stops the step before "Save and Continue", named by its sentence ("… submission of a government issued photo ID."); an optional one, or one filled meanwhile, does not stop it | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-167 | U | A verification link of another company's Workday site (CFA Institute's, during Verra Mobility's job: "Invalid Token") is never used for this job, also when DeepSeek picks it; this site's own link is; non-Workday jobs are not affected | pass | ✓ automated (v5-platforms-rules.test.ts) |
| V5-168 | U | The salary rule of the reference extension: the job's range is read from its pay line ("$102K/yr - $204K/yr", "$50/hr - $60/hr", "$8,000/mo - $10,000/mo", "CA$120K/yr - CA$150K/yr"), else from the pay words of its description ("Base salary range: $180,000–$250,000"; a $500 office budget or a $250,000 equity award is no pay); profile 120K to 200K against 102K to 204K = 160000 (the middle of where they meet); no overlap = the expected salary; no expected salary = the middle of the job's range; no job range = the expected salary, else the middle of the profile's range; nothing = no amount; an hourly job is answered per hour (59), a question that names its period gets that; salary bands ("$140k - $160k", "$170k+", "Less than $45,000", "$0 – $10,000") hold the amount, a gap gets the nearest band, a currency list is no band list; an amount answer finds its band in any list; "minimum required yearly salary" and "desired Total Annual Compensation" are salary questions, "Is this within range …?" is not; DeepSeek is told "SALARY TO ANSWER: 160000 a year (…)" | pass | ✓ automated (resume-helper-shared salary.test.ts) |
| V5-169 | U | The salary rule on the form: a salary box gets 160000 for a $102K to $204K job (150000 with no job range, 190000 when only the description states $180K to $250K, nothing when neither the profile nor the job has a salary); per hour when asked ("desired hourly rate" = 77) or when the job is hourly (59); a "minimum" box gets the low end, a "maximum" box the high end; "Desired Salary Currency" / "What currency…" get no amount; band dropdowns get the band that holds the amount ("$160k - $170k", "$160,000 – $170,000", "$150,000+", "Less than $45,000"); a Workday list not read yet gets the amount, a list cut short gets the amount unless its band was read; Breezy's currency list is left alone; "Desired Salary Type" = Yearly (Hourly for an hourly job); Gem's "The base salary for this role is $145,000-$180,000. Is this within range…?" = Yes for a 120K to 200K profile, no answer for a 200K+ profile | pass | ✓ automated (v5-salary.test.ts) |
| V5-170 | U | Todo list: a job whose company this profile already applied to with another job (same name, any case / spaces) carries that job's title, status, date and how many (server); "saved" only, trashed applications, other profiles and other companies give no mark; the row shows an orange "Company applied" badge, an orange left border and the line "Pat Lee already applied to Acme Research: "Data Analyst" (applied) …" | pass | ✓ automated (server company-check.test.ts, extension todo.test.ts) |
| V5-171 | U | HiringCafe as a job source, its page data read like a Jobright job: hiringcafe.com and hiring.cafe links, job pages (/job/…, /viewjob/…) and search links (with searchState); a fetch opens your filters as they are, newest first (sortBy "date" only when the link has no sort of its own), from the first page; the next pages through the site's own data address (/_next/data/<build>/classic.json?…&page=N), else the page with page=N; a search page's jobs (ssrHits, the last page, the total), a job page's record and the description answer; a hit in short (ids, its job page, apply link, reposts by collapse_key, expired, whether it carries the description); title, company, apply link, place, work model, type, seniority, date, the listed salary written like Jobright's ("$140K/yr - $180K/yr", "$50/hr - $60/hr", other currencies; none when not stated) that the salary rule reads, the company's founded year, size, website, industry, HQ and funding (HiringCafe's own v5_processed_company_data: year_founded, num_employees, headquarters_country, industries, latest_investment_series, tagline, website; also found where other data versions keep them; a parent company's facts are never taken; none = unknown, never made up), the description from HTML to text | pass | ✓ automated (shared hiringcafe.test.ts) |
| V5-172 | U | The same job on Jobright and HiringCafe is saved once: one apply link key whatever the tracking parameters (utm_, lever-source, gh_src…), the Greenhouse host (boards. / job-boards.) and the form tail (/apply, /application); a HiringCafe job is saved by HiringCafe's own id (the same id again updates it, its company facts kept); a HiringCafe copy of a job saved from Jobright (and the other way round) is not saved again: it only fills what the saved job lacks (salary, place, work model, a much longer description) and the answer says "merged"; a job pasted by hand stays its own; /jobs/known answers which HiringCafe ids and which apply links (from any board) are saved, and still answers Jobright's form of the call; a Jobright copy kept as the HiringCafe job is remembered by its Jobright id (job_aliases), so Jobright's next fetch skips it unread, a later read with another apply link still lands on the same job, and deleting the job forgets it | pass | ✓ automated (shared hiringcafe.test.ts, server hiringcafe-jobs.test.ts) |
| V5-173 | U | Reading HiringCafe inside its own tab: the page's own data (__NEXT_DATA__: build, search jobs, the job record) and its job links; Cloudflare's "are you human" page recognized by its title, its box or its text, never when HiringCafe's own data is on the page; Cloudflare's answers (the cf-mitigated header, 403 / 429 / 503 with its page); the next search page through the data address with the page's own sign-in, the page itself when that is refused, a clear message when neither has a list or the proxy dropped it; one job from its page (its final address kept), else the description answer, else the page's JobPosting block; Cloudflare's answer and a missing job said as such | pass | ✓ automated (extension v5-hiringcafe.test.ts) |
| V5-174 | U | The HiringCafe fetch: the list page after page until the number asked for or the last page, new jobs only (expired ones, reposts and jobs saved already by id or by apply link skipped), each job page read at a person's pace (a hit that carries its whole description needs none), saved as source hiringcafe with the job page's address, the window closed; Cloudflare's box still there after 8 s calls you once (notification "HiringCafe: click the Cloudflare box", the window in front), your click lets the fetch go on, a box that passes by itself calls nobody, a box not clicked in the minute stops the fetch ("a person is needed", nothing saved), Stop while it waits ends at once; Cloudflare on a job's read opens that job page for you; Cloudflare on the next search page keeps the jobs read and says the rest was not read; a job saved from Jobright already is kept once; "skip jobs with unknown company data" names HiringCafe's company fields once and gives advice when every job was skipped; 3 unreadable jobs in a row stop it; Stop during the jobs; no list = loaded once more then a clear message; a list drawn without its data uses the page's job links; both boards one after the other ("Fetch now", the timer, the Auto agent), a Stop during the first skips the next, the results added up with a problem only when every board had it | pass | ✓ automated (extension v5-hiringcafe.test.ts, v6-agent.test.ts) |
| V5-175 | U | HiringCafe's job page opened by Auto bid (a job with no saved apply link): it is a job description page whose Apply button is "Apply directly on employer's site" (straight or curly apostrophe); "Save job", "Track", "Hide", the tabs, "Talent Agent" and the header search are never taken for it; the Apply action clicks it (the employer's tab it opens is followed, the HiringCafe tab closed); the same for "Apply on the company's website", "Apply via employer site", "Apply directly" | pass | ✓ automated (bid-pages.test.ts) |
| V5-176 | U | The apply link shows the company's list of open jobs (a Greenhouse / Lever / Ashby board, a careers page): Auto bid tells the page check the job's title; the entry with that title is clicked, never the first row's Apply (a Lever list with an Apply on every row) and never a "Senior" / "Staff" / other title; titles match by their words ("[IC3]" = "(IC3)" = "- IC3", "Sr." = "Senior", "II" = "2") or with one side's extra part left out ("Site Reliability Engineer" for "Site Reliability Engineer [IC3]"); a row opened in place gets its own Apply; the same title twice: the first, and the log says how many; a list without the job: Needs you with "… is not among them …", nothing clicked; the job's own page (other openings below), a closed job page and an application form are never taken for a list; without a job title (the side panel's autofill) pages read as before | pass | ✓ automated (bid-pages.test.ts, v5-accounts-run.test.ts) |
| V5-177 | U | One application per company per profile, the same company however a board writes it: case, accents, punctuation, "&" / "and" and endings like Inc / LLC / Ltd / Corp do not count ("Globex Holdings, Inc." = "GLOBEX HOLDINGS" = "Globex Holdings LLC"); jobs with no real company name ("Unknown company", "Confidential", "Stealth Startup", "N/A") never match each other; the same rule drives the Todo mark, the Jobs list mark, Auto bid's company check, the resume queue (skipped as "company already applied to", naming the job applied to and a resume already made; "Make again" makes it anyway; another profile is not affected) and the Auto agent's claim (never a company applied to, never a second job of a company claimed in the last 12 hours by any computer, given again after 12 hours) | pass | ✓ automated (server one-company.test.ts, shared company-key.test.ts) |
| V5-178 | U | The Auto agent adds one job per company: the newest job of a company is taken, never a company applied to (Jobs list mark), never a company with a job in the line (any state but Skipped; a skipped job that was applied counts); "Unknown company" jobs each count alone; the round's text says how many were left for it | pass | ✓ automated (v5-one-company.test.ts) |
| V5-179 | U | The Auto bid line bids one job per company: at its turn a job is Skipped (not deleted) with "Another job of <company> is in this line: "<title>" (<state>). One application per company …" while another job of the company is submitted, ready, needs you, waits for its email or is being worked on; it goes on when that job failed or was skipped; "Again" on it bids it anyway, while adding it again from the Todo or Jobs tab keeps the rule (a job of a company applied to is then skipped and deleted); adding several jobs of one company warns which ones; the resume queue's "company already applied" answer skips and deletes the job, and with "Again" its resume is made anyway | pass | ✓ automated (v5-one-company.test.ts) |
| V5-180 | U | Jobs tab Delete for a profile: the selected jobs leave that profile's job list (another profile keeps them; other jobs of the same company still show), an applied job is refused with its reason; "Show deleted" lists only the deleted jobs; "Show again" brings them back into the list | pass | ✓ automated (server jobs-delete-restore.test.ts) |
| V5-M147 | M | Workday (Thomson Reuters) sign-in: the log shows one "Clicked "Sign In"" and the account signs in; the top bar's "Sign In" is never the one pressed (no "Could not sign in") | | |
| V5-M148 | M | Workday (Stryker) after making an account, the emailed link shows "Invalid Token": the log says the site did not take the link and it signs in; the job goes on (no "Sign-in failed … also after creating the account"); if Workday asks to verify again, "Resend" is pressed and the newer email's link is used | | |
| V5-M149 | M | Workday (Blue Cross RI / Quantiphi) with a slow sign-in box: the log says the page is still loading, then the sign-in goes on (no "Could not find the application form ("Sign In")") | | |
| V5-M150 | M | UKG job for an email that already has an account: "The user already exists." → the log shows "Log in" clicked, then the sign-in with the password; Continue is pressed, never "Continue with Google" | | |
| V5-M151 | M | EA or IBM job: Apply is clicked (no "Stuck on the choose login page"); the share buttons are never clicked | | |
| V5-M152 | M | jobdiva job (Mitchell Martin, Global Technical Talent): no "CAPTCHA / are you human" stop while no box shows; Apply Now, then on "Register with Us" "Start with my resume" is clicked and the upload step follows; when jobdiva really shows its "Quick security check", the notification "Jobdiva: click the Cloudflare box" comes and the tab is in front | | |
| V5-M153 | M | Cloudflare's box on a site other than Rippling: on a sign-in or sign-up page, on a form step, or at any stop, a Chrome notification "<Site>: click the Cloudflare box" within about 10 s and the job's tab in front; click the box: the job goes on by itself (at a stop, press "Again"); the extension never clicks the box | | |
| V5-M154 | M | Workday job where Country shows another country (CONMED "Greece", through the proxy): the log says "Country: the site put "Greece" there itself, which is not the profile's: replaced with the profile's."; Country becomes United States of America, Country Phone Code "United States of America (+1)", the phone number is taken (no "not valid for this region") | | |
| V5-M155 | M | Workday in a narrow window (Field of Study / Skills open full screen): the picker closes with Done after each pick, no "Expanded" question in the panel, the step goes on (no "no Next") | | |
| V5-M156 | M | Greenhouse job with a slow resume upload: the log says the file is still uploading and it is checked again; the job is not stopped for "upload failed" | | |
| V5-M157 | M | Ashby (Assured) "We couldn't submit your application": the job is Skipped with the site's words (not Needs you); Ashby (Crosswalk Health) "Success" box: Applied | | |
| V5-M158 | M | Ashby form inside Playlist (ClassPass): the log says "Cookie banner: pressed "Ok"" before Submit, and Submit goes through | | |
| V5-M159 | M | Workday (Pitney Bowes) guest apply that asks for a password after Submit: the log says "Account created with …", the job ends Applied | | |
| V5-M160 | M | Workday (SEH, McGough) "You already have a draft application…": the log says it waits, then Save and Continue again (twice at most), and the job goes on | | |
| V5-M161 | M | Workday date questions (FICO, Quantiphi): the calendar closes, the date stays, no "date required" | | |
| V5-M162 | M | Greenhouse (GuidePoint) referral question gets "No"; Workday (Velera) required "X" with no X account in the profile: the job stops with "Required link not in the profile or resume…" (nothing made up); Workday (Evolent) photo ID: stops with "the site requires an upload we do not have: … government issued photo ID…" | | |
| V5-M163 | M | Rippling / Workable / Payscale slow Submit: the log says "The site is still loading its answer…", Submit is not pressed again, the job ends Applied when the thank-you shows | | |
| V5-M164 | M | Two Workday jobs one after the other, both making accounts: each job opens only its own site's verification link (no "Invalid Token" from the other company's email) | | |
| V5-M165 | M | A job with a salary on Jobright (for example "$102K/yr - $204K/yr") and a profile with Salary min 120000, Salary max 200000: the log says "Salary: 160000 a year, the middle of where the profile's range (120000 to 200000) and the job's ($102K/yr - $204K/yr) meet." and the salary box shows 160000 (not 150000) | | |
| V5-M166 | M | A job paying less than the profile's range (for example $80K to $100K): the salary box gets the profile's expected salary; the same profile with no expected salary gets the middle of the job's range | | |
| V5-M167 | M | A form with a salary band dropdown (ActiveProspect "$140k - $160k" bands, Greenhouse "$0 – $10,000" bands): the band that holds the amount of the log line is chosen | | |
| V5-M168 | M | An hourly job ("$50/hr - $60/hr"): the salary box gets an hourly amount (59); a "Desired Salary Type" list gets Hourly; a "desired annual compensation" box still gets a yearly amount | | |
| V5-M169 | M | Gem "The base salary for this role is $…-$…. Is this within range for your target compensation?": Yes when the range meets the profile's; otherwise DeepSeek or the person answers (no rule Yes) | | |
| V5-M170 | M | Todo tab with a job of a company the profile applied to before: the row is orange with "Company applied" and names the earlier job; the count above the list says how many such jobs; a job of a new company has no mark | | |
| V5-M171 | M | Jobs tab: paste your HiringCafe search link (hiringcafe.com/classic?searchState=…) and press Save: the HiringCafe box gets ticked and the message says "HiringCafe search saved and switched on"; a link without searchState (or a job link) is refused with a clear message; an empty link and Save switches HiringCafe off | | |
| V5-M172 | M | Fetch now with Jobright and HiringCafe ticked: the Jobright window opens and closes, then a small HiringCafe window opens (not in front), the progress says "Reading your HiringCafe search: page 2…" and then "Reading N new HiringCafe job(s)…", about one job every 3 s; the window closes; the message names both boards ("Jobright: … HiringCafe: N new job(s) saved…") | | |
| V5-M173 | M | A saved HiringCafe job in the Jobs list: title, company, founded year and size (when HiringCafe has them), salary like "$140K/yr - $180K/yr", place, work model, the apply link (Greenhouse, Lever, Ashby…), the whole description; the job's link opens its HiringCafe page | | |
| V5-M174 | M | A job that is on both Jobright and HiringCafe (the same apply link): it is in the Jobs list once; the HiringCafe fetch shows it as skipped with "the same job is saved already (from Jobright)" (or the Jobright fetch with "(from HiringCafe)") | | |
| V5-M175 | M | Cloudflare's "are you human" box on HiringCafe during a fetch: after about 8 s the notification "HiringCafe: click the Cloudflare box" shows and the HiringCafe window comes to the front; clicking the notification brings that window to the front again (not the DeepSeek window); you click the box and the fetch goes on by itself; not clicked within 1 min: the fetch stops with "Cloudflare's "are you human" box was not clicked" and the window closes. The extension never clicks the box | | |
| V5-M176 | M | Auto-fetch ON (every 30 min) and the Auto agent with HiringCafe ticked: both boards are fetched each round (the agent's line says "Jobright: N new job(s) fetched, HiringCafe: N new job(s) fetched"); when only HiringCafe's Cloudflare box was not clicked, the agent goes on with the Jobright jobs and says "HiringCafe: not read (…)"; it pauses only when no board could be read | | |
| V5-M177 | M | "Skip jobs with unknown company data" ticked and HiringCafe jobs without a founded year or size: they are skipped, the first one's note lists HiringCafe's company fields; when every job is skipped the message advises a page snapshot; "Save page snapshot (Jobright or HiringCafe)" on a HiringCafe job page saves "hiringcafe-job-….html" on the server with the page's job data in it | | |
| V5-M178 | M | "Capture from this tab" (Job tab) on a HiringCafe job page: the job is filled in (title, company, description, apply link) and saved as a HiringCafe job (source hiringcafe) when a resume is made; on a page where Cloudflare's box is showing, the message asks to click the box first | | |
| V5-M179 | M | Auto bid on a HiringCafe job: with its saved apply link, the employer's page (Ashby, Greenhouse, Lever…) opens directly, HiringCafe is not opened; a HiringCafe job page opened instead (no saved link): the log says "Clicked "Apply directly on employer's site"" then "The application opened in a new tab: following it.", and the form is filled on the employer's page | | |
| V5-M180 | M | Auto bid on a job whose apply link opens the company's list of open jobs: the log says "The page lists the company's open jobs: clicked "<the job's title>"", the job's own page opens (in the tab or a new one) and the application goes on; when the job is not in that list, the job stops in Needs you with "… is not among them (closed, or on another page of the list) …" | | |
| V5-M181 | M | Jobs tab with a profile chosen: a job of a company that profile applied to shows an orange "Company applied" badge next to its status (hover names the job applied to); "Make resumes" on it says "skipped: company already applied to (one application per company)" and "Already applied to: <company> ("<title>")"; "Make again anyway" makes it | | |
| V5-M182 | M | Todo tab with orange jobs: the line above the list says "N at a company already applied to (orange: one application per company, Auto bid skips them)"; "Select them" selects those jobs and "Delete selected" removes them; starting Auto bid with some of them says how many it will skip | | |
| V5-M183 | M | Auto bid with two jobs of one company (no application there yet): the first is bid; when it ends in Needs you, Ready or Submitted, the second is Skipped with "Another job of <company> is in this line …"; "Again" on the second bids it | | |
| V5-M184 | M | Auto agent: over a few rounds it never adds two jobs of one company, never one of a company the profile applied to; its "last round" text says how many were left "at a company applied to or in the line (one per company)" | | |
| V5-M185 | M | Jobs tab: select jobs, press Delete and confirm: they leave the list, other jobs of the same company stay; a fetch does not bring them back as new; tick "Show deleted": only they are listed; select them and press "Show again": they are back in the list | | |
| V5-M137 | M | After Submit with an emailed code: the Outlook tab comes to the front by itself, the code is read without clicking it, then the job's tab comes back and the code is typed | | |
| V5-M135 | M | Greenhouse job with a security code after Submit, Outlook tab left in the background for 10+ min: "Verification code typed" a few seconds after the email shows in Outlook (the row's times) | | |
| V5-M134 | M | Ashby (Virta Health): the familial relationship box gets "n/a" and the job goes on to Submit | | |
| V5-M133 | M | Workday (CrowdStrike / Cerence) My Experience: "School or University" gets a pill (your school, else the list's first one, marked to check); "Type to Add Skills" gets at least one pill; the step goes on to the next page | | |
| V5-M131 | M | Greenhouse with Education (Latitude AI): School / Degree / Discipline go into their own boxes, never into "Location (City)"; the resume upload on a slow connection is "Attached", not "Upload did not work" | | |
| V5-M130 | M | Workday sign-up (Nebraska Blue / Kaleris / Postman): the account is created (log "Account created…", then the verification email); "Again" on a sign-up page tries Create Account again | | |
| V5-M126 | M | Auto bid skips a job because its company was applied to: the job is gone from Todo and the Jobs list (its resume deleted); a job applied to itself is only skipped | | |
| V5-M114 | M | A "Needs you" / "Ready for you" job: you press Submit, the site thanks you → the job turns Applied ✓ and its tab closes (within ~5 s with the side panel open on sites that answer in place, e.g. Ashby). Pressing "Applied ✓" in Auto bid, or "Mark applied" in Todo, also closes it | | |

## V6 — the Auto agent (PLAN-v6-agent.md, 2026-12-07)

Deploy first: server `pnpm db:migrate` (tables `autobid_sites`, `agent_claims`, the first 5 sites) and a restart; the extension reloaded.

| ID | Type | Case | Result | Notes |
|---|---|---|---|---|
| V6-1 | U | An apply link is allowed when it CONTAINS an Allow entry and no Block entry: the 5 platforms; Greenhouse on a company page (`gh_jid=`); "jazzhr" also matches applytojob.com; not on the list / no link / switched off = no; Block wins | pass | ✓ automated (shared autobid.test.ts) |
| V6-2 | U | What can go on the list: 3 to 60 characters, letters / digits / `. - _ / =`, never a word that matches almost every link ("jobs", "careers", "www"…); stored lowercase without scheme / www / trailing slash; the busiest sites no entry covers | pass | ✓ automated (shared autobid.test.ts) |
| V6-3 | U | Server site list: starts with greenhouse, ashby, lever, workday, gusto (Allow); a bidder reads it but cannot change it (403); the admin adds, switches off, blocks, deletes; a double entry = 409, a too-wide one = 400; every change in the audit log | pass | ✓ automated (server autobid-agent.test.ts) |
| V6-4 | U | Dashboard counts: jobs of the last 14 days per entry (gh_jid= counts for greenhouse), jobs on allowed sites, the busiest sites not on the list | pass | ✓ automated (server autobid-agent.test.ts) |
| V6-5 | U | Claims: a job goes to one computer per profile; the same computer asking again keeps it; another computer gets it only after 12 hours; unknown jobs are passed over; no computer id = 400, a profile not yours = 403 | pass | ✓ automated (server autobid-agent.test.ts) |
| V6-6 | U | Today's count: applications of the profile since this computer's midnight; "saved" bookmarks do not count | pass | ✓ automated (server autobid-agent.test.ts) |
| V6-7 | U | (changed 2026-12-19) The agent looks at the Jobs list every N min (the setting next to Auto-fetch: 5 / 10 / 15 / 30 / 60, 10 by default); no working hours, no job age limit; the day and its midnight | pass | ✓ automated (v6-agent-plan.test.ts) |
| V6-8 | U | Room = 10 minus the jobs waiting / worked on, never past what is left of today's 100 (jobs set aside count); it waits while its profile's line is paused or stopped, and while another profile's line is still going (a finished one is replaced) | pass | ✓ automated (v6-agent-plan.test.ts) |
| V6-9 | U | (changed 2026-12-19) Which jobs: allowed sites only (Block wins, no link = no), any age, never one in the line / added before / with a resume or applied / given up on before; newest posted first; at most 3000 ids remembered | pass | ✓ automated (v6-agent-plan.test.ts) |
| V6-10 | U | Housekeeping: Needs-you / Failed tabs close after 30 min, at most 10 open (oldest first), never a tab in use, never a Ready one; one automatic Again for a Failed agent job after 30 min (not a person's job, not an applied one); 3 agent jobs Failed in a row = pause; the newest 150 finished jobs stay in the list | pass | ✓ automated (v6-agent-plan.test.ts) |
| V6-11 | U | The agent's copy of the Jobs tab filters asks the server exactly what "Filter" asks (remote only, applied / applied companies / resumed / deleted hidden); a "needs review" resume is told apart | pass | ✓ automated (v6-agent-plan.test.ts) |
| V6-12 | U | (changed 2026-12-19) A whole round with a fake line and server: Start refused with no Allow site or while another profile's line runs; no fetch: the Jobs list with the Jobs tab's saved filters (queued jobs hidden), allowed sites, any age, newest first, the claim with the room, moved to the Auto bid tab; never twice, not a job another computer took; says so when Auto-fetch is off; waits (full line, daily limit, paused line; never for the time of day; Failed / Needs-you jobs do not fill the line); pauses: 3 Failed in a row (line too, 15 min, one notification), server unreachable 3 rounds (15 min); housekeeping gives up on agent jobs Failed twice or waiting 24 h for you (not a tab in use, not a person's job) and keeps claims fresh; Stop; on again by itself after a Chrome restart | pass | ✓ automated (v6-agent.test.ts) |
| V6-13 | U | The Auto bid line's side: the agent never starts a paused / stopped line, never re-runs a job of the line, marks its jobs ("agent" tag); closes only Needs-you / Failed tabs; its automatic Again is not forced and never starts a paused line; its pause is quiet and only it lifts it; a "needs review" resume stops an agent job in Needs you (a person's job goes on) and "Again" goes on with that resume; "Open tab" opens a closed job tab on its last page | pass | ✓ automated (v6-line.test.ts) |
| V6-14 | U | The daily limit on the server: 100 until set; only the admin sets the default and a profile's own limit (0 to 1000, empty = the default; a bidder gets 403); /agent/today returns the limit; a claim never hands out more than the limit minus today's applications (limit 3, 2 applied: 1 job); limit 0 = none; the dashboard list shows each profile's limit and applications today; both changes are in the audit log | pass | ✓ automated (autobid-agent.test.ts) |
| V6-15 | U | The agent uses the server's limit: limit 5 with 3 applied asks the claim for 2 (with this computer's midnight); limit 0: it adds nothing and checks again in 15 min; limit reached: it checks again every 15 min (the admin may raise it); an older server with no limit: 100 | pass | ✓ automated (v6-agent.test.ts) |
| V6-M1 | M | Dashboard → "Auto bid sites" (admin): the 5 sites are listed with their job counts; add "rippling", switch it off and on, make it Block, delete it; "Test a link" says Allowed / Blocked / Not on the list; a bidder sees the page without buttons | | |
| V6-M2 | M | (changed 2026-12-19: see V7-M1) | | |
| V6-M3 | M | (changed 2026-12-19: see V7-M2) | | |
| V6-M4 | M | A job ends in Needs you: 30 min later its tab closes by itself (not while you look at it); the job stays in the Bid tab, "Open tab" opens its page again | | |
| V6-M5 | M | (removed 2026-12-19: the agent no longer fetches; Auto-fetch reports a logged-out Jobright itself) | | |
| V6-M6 | M | Two computers, the same profile, both agents on: no job appears in both Bid tabs | | |
| V6-M7 | M | Close Chrome with the agent on and open it again: the card says ON, the next round comes by itself; the computer does not go to sleep while the agent is on | | |
| V6-M8 | M | Pause the Auto bid line (Bid tab): the agent card says it waits for the line; Resume: it adds jobs again at its next round. Stop the agent: the jobs already in the line go on | | |
| V6-M9 | M | Dashboard, Auto agent page (admin): set the default daily limit to 2 and Save; the table shows each profile's applications today and its limit. Give one profile its own limit, then empty it and Save (back to the default). On the extension the agent card shows "Today: X of 2"; after 2 applications it waits with "Daily limit reached … set on the dashboard". Raise the limit: within 15 min it adds jobs again. A bidder sees the limits but cannot change them | | |
| V7-1 | U | Server: a job sent to a computer's Auto bid line (POST /agent/hold) leaves the Jobs list (`hideQueued=1`, this profile only); another computer gets it as "taken"; an agent's claim and a person's hold are one claim | pass | ✓ automated (server agent-queue.test.ts) |
| V7-2 | U | Server: /agent/refresh keeps this computer's claims fresh (not another's); a claim not refreshed for 12 h shows the job again and another computer may take it | pass | ✓ automated (server agent-queue.test.ts) |
| V7-3 | U | Server: /agent/release (× in the Auto bid tab) deletes the claim: back in the Jobs list; another computer cannot release it | pass | ✓ automated (server agent-queue.test.ts) |
| V7-4 | U | Server: release with gaveUp: back in the Jobs list with `autoBidFailed` = the reason; no agent claims it again on any computer, even after 12 h (`gaveUp` count); refresh and a plain release leave the mark; a person's hold clears it; a given-up job does not hold its company | pass | ✓ automated (server agent-queue.test.ts) |
| V7-5 | U | Server: no runner id = 400, a profile not yours = 403, empty job list or a reason over 500 characters = 400 | pass | ✓ automated (server agent-queue.test.ts) |
| V7-6 | U | Extension: Auto bid button (Jobs / Todo tab) holds the jobs on the server; jobs in another computer's line are left out with a warning (all of them = refused); the agent's own jobs are not held again; × / Delete releases; a give-up tells the server first, never for an applied or working job; claims refreshed at most every 30 min, only for jobs still in the line | pass | ✓ automated (v5-one-company.test.ts) |
| V7-M1 | M | Run the new migration 0014 on Supabase (`pnpm db:migrate` in resume-helper-server). Jobs tab: switch Auto-fetch on, set "Auto agent looks at the Jobs list every 5 min", choose a profile, press Start on the Auto agent card. Within 5 min jobs on Greenhouse / Ashby / Lever / Workday / Gusto links move to the Auto bid tab (tagged "agent") and are gone from the Jobs list; the card says "… N moved to the Auto bid tab" | | |
| V7-M2 | M | Change the Jobs tab filters (e.g. a search word) and press Filter: the next agent round uses them (card line "filters (the Jobs tab's, as they are): …"). Switch Auto-fetch off: the card and the Jobs tab warn that no new jobs come in | | |
| V7-M3 | M | Select 2 jobs in the Jobs tab and press Auto bid: the message says "Moved 2 job(s) to the Auto bid tab" and they leave the Jobs list. Do the same from the Todo tab | | |
| V7-M4 | M | In the Auto bid tab press × on a job: it comes back to the Jobs list (press Filter / reload) | | |
| V7-M5 | M | An agent job that fails is tried once more after 30 min; when it fails again it leaves the Auto bid tab and shows in the Jobs list with a red "Auto bid failed" badge (hover: the reason); the agent card's Today line counts it as given up. Select it and press Auto bid: it goes to the Auto bid tab again and the badge is gone | | |
| V7-M6 | M | Fill the line with 10 waiting jobs: the agent waits ("The line is full"). Failed and Needs-you jobs do not count toward the 10 | | |
| V7-M7 | M | Two computers on the same profile: a job in one computer's Auto bid tab is not in the other's Jobs list; pressing Auto bid on it on the other computer (if it still shows there) says it is in another computer's line | | |
| V7-M8 | M | Leave the agent on overnight: it keeps working after 23:00 and before 07:00 (no working hours), and stops adding only at the daily limit | | |
