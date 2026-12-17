# Resume Helper — Build Plan (local version)

Version 1.1 · 2026-11-17 (files only on the server; built-in auth) · Test cases: [TEST_CASES.md](TEST_CASES.md)

This plan covers the **extension**, the **server backend**, and the **server frontend (dashboard)** for the local version. Cloud deployment (Vercel + cloud database), autofill, form learning, and email verification come after this version (section 9).

---

## 1. Scope of this version

A bidder can:
1. Log in to the extension (account approved by the admin).
2. Choose a developer profile.
3. Capture a job from Jobright (free account) or paste one by hand.
4. Click **Generate**. The extension joins **your prompt** with the job title, company and job description. It sends the result to **DeepSeek chat**, gets the JSON back, and makes a **PDF and a DOCX**.
5. Run a **batch** of many jobs in the background.
6. See history and mark jobs as applied.

The admin can:
- approve users;
- manage profiles and prompts;
- see all jobs, resumes, tasks and runners in the dashboard;
- download the resume files;
- see basic daily, weekly and monthly counts.

The DeepSeek part is **rewritten from scratch**, with tests against a fake DeepSeek page. The reference folder is used only to read the old logic.

### Decisions already made

| Topic | Decision |
|---|---|
| Docker | Not used |
| Database | PostgreSQL 17, installed natively on Windows |
| LLM | DeepSeek chat in the browser. Later: Claude chat → DeepSeek API → Claude API |
| Prompt | Your own prompt. The extension only joins it with the job data |
| Output | PDF **and** DOCX, same design as the reference template |
| Job source | Jobright (free account), plus manual paste |
| Reference code | `resume-helper-extension-ref` is **read-only**. Code may be copied from it and cleaned |
| Developer (candidate) logins | Later |
| SSN / date of birth | Not stored |

All other defaults are the ones proposed in the question list (DeepThink off, separate runner window, no clipboard use, and so on). Section 8 lists them again.

---

## 2. Folder layout

Everything lives at the root folder `e:\Remote\Tools`, in one pnpm workspace, so the extension and the server share the same types and checks.

```
e:\Remote\Tools\
├─ package.json                 root scripts (dev, test, lint)
├─ pnpm-workspace.yaml          lists the 3 packages below (NOT the -ref folder)
├─ docs/                        PLAN.md, TEST_CASES.md
├─ resume-helper-extension-ref/ old extension — read only
├─ resume-helper-shared/        shared code (no Chrome, no Node-only APIs)
│  └─ src/  schemas (Zod), statuses, prompt join, JSON extract/repair,
│           resume cleaning, slugify, file names
├─ resume-helper-extension/     NEW extension (WXT + TypeScript)
│  ├─ entrypoints/
│  │  ├─ background.ts          runner, task loop, PDF printing, downloads
│  │  ├─ sidepanel/             React UI: Job · Batch · History · Runner · Settings
│  │  ├─ jobright.content.ts    job capture on jobright.ai
│  │  ├─ deepseek.content.ts    DeepSeek driver (state machine)
│  │  └─ print/                 print page for PDF
│  ├─ src/deepseek/             selectors config, driver states, error codes
│  └─ tests/                    unit + Playwright tests (fake DeepSeek page)
└─ resume-helper-server/        Next.js app = dashboard + API
   ├─ src/app/                  dashboard pages (React)
   ├─ src/app/api/[[...route]]/ Hono router mounted here
   ├─ src/server/               routes, services (tasks, resumes, files)
   ├─ src/db/                   Drizzle schema, migrations, seed
   ├─ src/render/               resume HTML (Handlebars) + DOCX builder
   ├─ worker/                   scheduled jobs (lease expiry, cleanup)
   ├─ storage/                  resume files (not in git)
   └─ tests/                    API integration tests (test database)
```

---

## 3. Local setup (Windows 11, no Docker)

1. **Node.js:** keep 22 (`node -v` ≥ 20.9). Install pnpm with `npm install -g pnpm`.
2. **PostgreSQL 17:** use the EDB Windows installer.
   - Components: Server, pgAdmin 4, Command Line Tools. Stack Builder is not needed.
   - Port 5432. Set a strong `postgres` password.
3. Add `C:\Program Files\PostgreSQL\17\bin` to PATH, then create the role and databases:
   ```
   psql -U postgres -c "CREATE ROLE app LOGIN PASSWORD 'change-me';"
   psql -U postgres -c "CREATE DATABASE bidder OWNER app;"
   psql -U postgres -c "CREATE DATABASE bidder_test OWNER app;"
   ```
4. In `postgresql.conf`, set `listen_addresses = 'localhost'`, then restart the service `postgresql-x64-17`. Check that the service is set to start automatically.
5. Create `resume-helper-server/.env.local`:
   ```
   DATABASE_URL=postgres://app:change-me@localhost:5432/bidder
   TEST_DATABASE_URL=postgres://app:change-me@localhost:5432/bidder_test
   APP_URL=http://localhost:3000
   AUTH_SECRET=<long random string>
   ENCRYPTION_KEY=<32 random bytes, base64>
   STORAGE_DIR=./storage
   ```
6. Daily commands (from the root folder):
   ```
   pnpm install
   pnpm db:migrate      # apply schema
   pnpm db:seed         # first time only: admin user + statuses
   pnpm dev             # server :3000 + extension dev build
   pnpm test            # all automated tests
   ```
7. **Load the extension:** go to `chrome://extensions`, turn on Developer mode, click "Load unpacked", and choose `resume-helper-extension/.output/chrome-mv3`.
8. **Backups:** Task Scheduler runs `pg_dump` every night and copies `storage/` to another drive. Test a restore once.

---

## 4. How resume generation works

```
Side panel        Server (Next.js + Postgres)          Runner (extension)       DeepSeek tab
──────────        ────────────────────────────          ──────────────────       ────────────
Generate ───────► create task (prompt joined,
                  status=queued)
                                            ◄────────── claim next task
                  lease 5 min ─────────────────────────► send prompt ──────────► new chat, answer
                                            ◄────────── heartbeat every 15 s
                                            ◄────────── raw answer text ◄─────── (read from page)
                  extract JSON → repair → validate
                  → clean → contact override → fact check
                  ok?  no → "fix JSON" message (once) or retry in new chat (max 3)
                  yes → render HTML + DOCX, save DOCX
                                            ◄────────── get HTML
                                                        print PDF (Chrome)
                                            ◄────────── upload PDF
                  status=ready ───────────►  side panel shows PDF / DOCX
```

**Rule:** the server never talks to DeepSeek. It builds prompts, keeps the queue, checks results, and stores files. The runner only chats and prints. Later, an API executor on the server will take the same tasks, and nothing else changes.

### Where files are saved

| Place | What | When |
|---|---|---|
| Server `storage/resumes/{profile}/{company}/{title}-{date}/` | `First_Last_Resume.pdf` and `.docx` | Always. This is the main copy |
| Database `resume_versions` + `files` | Paths, size, hash, JSON, prompt version | Always |

---

## 5. Components

### 5.1 Shared package (`resume-helper-shared`)
- **Statuses:** task (`queued, running, ready, failed, needs_review, cancelled`) and application (`saved, applied, message, screening, technical, final, offer, rejected, no_response, withdrawn`).
- **`joinPrompt(prompt, job)`:**
  - If the prompt contains `{{JOB_TITLE}}`, `{{COMPANY}}`, `{{JOB_DESCRIPTION}}` or `{{JOB_URL}}`, each placeholder is replaced.
  - Otherwise this block is appended:
    ```
    ---
    JOB TITLE: …
    COMPANY: …
    JOB DESCRIPTION:
    …
    ```
  - Job text is never changed (no trimming inside the description).
- **`resumeSchema` (Zod):** the reference shape:
  - `resume.contact{name,title,phone,email,location}`
  - `professional_summary_bullets[]`
  - `skills{group: text}`
  - `experience[{company,location,remote_text,title,period,bullets[]}]`
  - `education[{institution,period,degree}]`
- **`extractJson(text)`:** finds every balanced `{…}` in fenced code blocks first, then in plain text. Takes the **last** one that parses and has `resume`, repairs common errors (trailing commas, curly quotes, BOM, `json` labels), and returns `{json, repaired, candidatesTried}`.
- **`cleanResume(json)`:**
  - curly quotes → straight quotes; en/em dashes → `-`; double spaces collapsed;
  - all HTML removed except `<strong>`;
  - empty bullets dropped.
- **`checkFacts(json, profile.experience)`:** only runs if the profile has experience entries. Company, title and period must match after normalizing; it returns the list of differences.
- **`slugify`, `buildFileNames`:** safe for Windows (no `<>:"/\|?*`, max path length checked).

### 5.2 Server backend
- **Next.js (App Router)** with **Hono** at `/api/*`, **built-in auth** (email/password hashed with scrypt, database sessions: cookie for the dashboard, bearer token for the extension, admin approval), **Drizzle ORM** on PostgreSQL.
- **Tables in this version:**
  - users, sessions (web + extension tokens), audit_log;
  - profiles (fields + prompt + optional experience), prompt_versions, profile_assignments;
  - companies, jobs;
  - tasks, task_events, runners;
  - resume_versions, files;
  - applications, application_events.
- **Encryption:** phone, address and EEO fields are encrypted with `ENCRYPTION_KEY` (AES-256-GCM).
- **Storage interface:** `put/get/delete/exists`. Local disk driver now; Blob/R2 driver later.
- **API (this version):**
  | Group | Endpoints |
  |---|---|
  | Auth | `/api/auth/*` (signup, login, logout), `GET /api/me` |
  | Admin | `GET /api/admin/users?status=`, `POST /api/admin/users/:id/approve \| reject \| suspend`, `PUT /api/admin/users/:id/profiles` |
  | Devices | `POST /api/devices` (extension token), `DELETE /api/devices/:id` |
  | Profiles | `GET/POST /api/profiles`, `GET/PATCH/DELETE /api/profiles/:id`, `POST /api/profiles/import` (reference JSON files), `GET /api/profiles/:id/prompt-preview` |
  | Jobs | `POST /api/jobs/capture` (upsert), `GET /api/jobs`, `GET/PATCH /api/jobs/:id` |
  | Tasks | `POST /api/tasks` (one or many jobs), `GET /api/tasks`, `GET /api/tasks/:id`, `POST /api/tasks/:id/cancel`, `POST /api/tasks/:id/retry` |
  | Runner | `POST /api/runner/register`, `POST /api/runner/claim`, `POST /api/runner/heartbeat`, `POST /api/runner/tasks/:id/answer`, `GET /api/runner/tasks/:id/html`, `POST /api/runner/tasks/:id/pdf`, `POST /api/runner/tasks/:id/fail` |
  | Files | `GET /api/files/:id` (download, checks access) |
  | Applications | `GET /api/applications`, `POST /api/applications`, `PATCH /api/applications/:id`, `POST /api/applications/bulk-delete`, `POST /api/applications/:id/restore` |
  | Stats | `GET /api/stats?from&to&groupBy=day\|week\|month&status&profileId&bidderId` |
- **Worker (`worker/`, run by `pnpm dev`):** every 30 s, expired leases go back to the queue (or fail after the last attempt) and runners with no heartbeat for 60 s are marked offline. Every night, the trash is cleaned.

### 5.3 Server frontend (dashboard)
| Page | Content |
|---|---|
| `/login`, `/signup`, `/pending` | Auth. A pending user sees "waiting for approval" |
| `/admin/users` | Pending / active / suspended tabs, approve, role, profile assignment |
| `/profiles`, `/profiles/[id]` | All fields (no SSN/DOB), prompt editor with version history, **prompt preview** with a sample job, optional experience list, import from reference JSON |
| `/jobs` | Captured jobs, search, filters (profile, company, date), select → "Generate for profile X" |
| `/tasks` | Queue: status, attempts, runner, duration, error code, retry/cancel. Click a row to see the timeline of steps and the raw DeepSeek answer |
| `/runners` | Each runner: online/offline, current task, last error, DeepSeek state |
| `/resumes` | All generated resumes, PDF/DOCX download, JSON view |
| `/applications`, `/applications/[id]` | List with search, filters, bulk delete, trash; detail page with job description, resume files and status history |
| `/stats` | Counts per day, week and month by status, profile and bidder, with a date range |

### 5.4 Extension (`resume-helper-extension`)
- **WXT + TypeScript + React side panel.**
- **Permissions:** `sidePanel, storage, tabs, scripting, downloads, debugger` (PDF printing), `notifications, power` (keep the PC awake during a batch), `alarms`.
- **Hosts:** `jobright.ai`, `chat.deepseek.com`, and the server URL.
- **Side panel tabs:**
  - **Job:** captured or pasted job, editable fields, Generate, result with PDF/DOCX buttons.
  - **Batch:** add open Jobright tabs or paste URLs, preview, start/stop/skip.
  - **History:** this bidder's tasks and resumes; mark applied.
  - **Runner:** DeepSeek state, current task, step timeline, "Save DeepSeek snapshot" (debug).
  - **Settings:** server URL, login/logout, DeepThink mode.
- **Login:** email + password → device token saved in `chrome.storage.local`. On 401, the extension asks for login again.
- **No File System Access "Sync folder"** (removed), and **no clipboard use**.

### 5.5 DeepSeek driver (the new code)
The design goal: never hang, never steal focus, never touch the clipboard, and always end with a clear result or a clear error code.

**Parts**
1. **Runner (background):**
   - one task at a time (lock kept in `chrome.storage.session`, so it survives a service-worker restart);
   - claims tasks, sends heartbeats, enforces the timeout, handles cancel.
2. **Runner window:**
   - opened with `chrome.windows.create({ focused: false })` and reused between tasks;
   - the tab is set to `autoDiscardable: false`;
   - never focused, except when the user must log in or solve a CAPTCHA (then a notification with a "Show" button).
3. **Driver (content script):** an explicit state machine:
   ```
   BOOT → CHECK_PAGE → NEW_CHAT → SET_MODES → INPUT → SEND → WAIT_START
        → STREAMING → (CONTINUE)* → SETTLE → READ → DONE
   any state → ERROR(code)
   ```
4. **Ticks:**
   - the background sends a "tick" message every 1 s, and the driver checks the page on each tick;
   - a MutationObserver gives fast updates;
   - no `setTimeout` loops inside the page, because Chrome slows timers in hidden or minimized windows.
5. **Selectors config:** a JSON file with 2–4 fallback selectors per element: input, send button, stop button, new chat, thinking toggle, search toggle, user message, assistant message, code block, continue button, login markers, busy markers, error markers.
   - It is built from **real page snapshots** (step 7).
   - It is bundled with the extension now; the server can serve it later.

**How each state decides**
| State | Success signal | Failure → error code |
|---|---|---|
| CHECK_PAGE | Chat input visible and no login/CAPTCHA markers | `LOGGED_OUT` / `CAPTCHA`: wait up to 10 min with a notification, then fail |
| NEW_CHAT | URL is the empty chat page and there are 0 messages | `NEW_CHAT_FAILED` |
| SET_MODES | Thinking and search toggles read as the wanted state (off by default) | `MODE_TOGGLE_FAILED` (a warning only; continues) |
| INPUT | Text set with the native value setter + `input` event, then read back: **length and first/last 50 characters must match** | Falls back to `insertText`, then `INPUT_FAILED` |
| SEND | User-message count +1 within 10 s | Tries Enter, then `SEND_FAILED` |
| WAIT_START | Assistant message or stop button appears within 60 s | `SERVER_BUSY` (busy text found: wait 30 s, retry ×3) / `NO_RESPONSE_START` |
| STREAMING | Text keeps growing | `TIMEOUT` at the task limit (6 min for a resume) |
| CONTINUE | A "Continue" button appears → click it, max 3 times | — |
| SETTLE | Stop button gone **and** send button back **and** last-message text unchanged for 2 s **and** action buttons (copy/regenerate) shown under the last message | Waits up to 20 s, then reads anyway |
| READ | Text of the **last assistant message only**. Code blocks are read as plain text, and thinking blocks are excluded | `EMPTY_ANSWER`, `CONTENT_FILTERED` (refusal text found) |

**Other events**
- The tab is closed or navigated away → `TAB_CLOSED` / `NAVIGATED` at once.
- The user clicks Stop → `ABORTED` (DeepSeek's own stop button is clicked too).
- The network goes offline → `NETWORK`.
- The service worker restarts in the middle of a task: the driver keeps its state and result until the background acknowledges it, and the new background asks the driver "what is your state?"
- Every state change is logged with a timestamp and sent to the server as `task_events`, so each failure can be explained.

**Fix round:** if the server can't find valid JSON, it returns a short follow-up message ("Return only the complete JSON object, valid JSON, no other text"). The runner sends it **in the same chat**, once. After that, the task retries in a new chat, up to 3 attempts in total.

### 5.6 Resume output
- **HTML:**
  - rendered on the server with the reference `template.html` and `styles.css` (copied into the server);
  - the heading is changed to "Professional Experience";
  - Letter size.
- **PDF:** the runner prints the HTML in a hidden print tab inside the runner window with `Page.printToPDF` (`chrome.debugger`), and the server checks that the PDF text contains the candidate name.
- **DOCX:** built on the server with the `docx` library, with the same sections, bold, bullets and right-aligned dates. It looks close to the PDF, not pixel-identical.
- **File name:** `First_Last_Resume.pdf` / `.docx`, inside a folder for each job. If the same job is generated twice on the same day, the folder name gets a suffix `-2`, `-3`, and so on.
- **Warning** if the PDF has more than 2 pages.

---

## 6. Steps

Each step ends with its tests from [TEST_CASES.md](TEST_CASES.md) passing. The time is a rough estimate for one developer.

| # | Step | Main work | Tests | Time |
|---|---|---|---|---|
| 0 | Environment | Node, pnpm, PostgreSQL native, databases, PATH, service | T0 | 0.5 day |
| 1 | Workspace + shared package | pnpm workspace, TypeScript, ESLint, Vitest; shared functions from 5.1 | T1 | 2 days |
| 2 | Database | Drizzle schema, migrations, seed, test-database reset helper | T2 | 1–2 days |
| 3 | Auth + approval | Built-in auth, pending/approve/reject/suspend, roles, device tokens, admin users page (admin 2FA later) | T3 | 2–3 days |
| 4 | Profiles + prompts | Profile API + pages, encryption, prompt versions, prompt preview, import of reference profile JSON | T4 | 2–3 days |
| 5 | Extension skeleton | WXT project, side panel, settings, login, profile picker, API client | T5 | 2 days |
| 6 | Job capture | Jobright capture (structured company fields), manual paste, capture → server, duplicates | T6 | 2 days |
| 7 | DeepSeek snapshots + fake page | Snapshot tool, real snapshots of every state, selectors config, fake DeepSeek page for tests | T7 | 2 days (needs you for about 30 min) |
| 8 | DeepSeek driver | Runner window, state machine, ticks, errors, abort, service-worker restart recovery | T8 | 5–6 days |
| 9 | Task queue | Server tasks, claim/lease/heartbeat, worker, runner registration, dashboard `/tasks` and `/runners` | T9 | 3 days |
| 10 | Resume pipeline | Prompt join, extraction, repair, validation, cleaning, contact override, fact check, fix round, retries | T10 | 3 days |
| 11 | PDF + DOCX + storage | Server HTML + DOCX, runner PDF print + upload, server storage only, file names | T11 | 3 days |
| 12 | Batch | Batch tab, many tasks, stop/skip, keep-awake, recovery after restart, end notification | T12 | 2 days |
| 13 | History + applications | Extension History tab; dashboard resumes/applications pages; mark applied; bulk delete; trash | T13 | 3 days |
| 14 | Stats | `/api/stats` + `/stats` page | T14 | 1–2 days |
| 15 | Real-world test | 50 real Jobright jobs through real DeepSeek, while a bidder works in the same browser; fix what breaks | T15 | 2–3 days |

The total is about 6–7 weeks.

---

## 7. Cross-cutting rules
- Every API route checks: logged in, account active, and (for bidders) the profile is assigned to them.
- All input is validated with the shared Zod schemas, on the server and in the extension.
- The extension never stores profile PII. It receives the job and profile name and the results; the prompt is built on the server.
- Every error shown to the user has a code and a plain-English message.
- No silent failures: every task ends `ready`, `failed`, `needs_review` or `cancelled`.

---

## 8. Defaults (from the question list; change any of them by telling me)
- DeepThink off, search off, English DeepSeek UI, a new chat per job, the chat is not deleted.
- The runner window stays open between jobs. Login wait 10 min. Resume timeout 6 min.
- 1 fix message, then up to 3 attempts. "Server busy": wait 30 s, retry 3 times. "Continue": clicked automatically, max 3 times.
- Batch max 50 jobs. Keep the PC awake only during a batch.
- PDF + DOCX, Letter size, warning above 2 pages, reference design, files named `First_Last_Resume`.
- Contact info always comes from the profile. Cleaning is on. Only `<strong>` HTML is allowed.
- Job descriptions are never cut; a warning appears above 15,000 characters.
- Profiles live on the server; reference profile JSON files can be imported.

---

## 9. After this version
1. Autofill on apply forms, using resume files from the server.
2. Teaching new forms (recipes, examples, unknown-question inbox).
3. Email: account verification links and codes (IMAP IDLE, parked tabs).
4. Job list filters (founded year, employees). The data is already captured in step 6.
5. Cloud move: Neon/Supabase, Vercel, Blob/R2.
6. Developer logins; API executors.

---

## 10. What I need from you
| Item | Needed before |
|---|---|
| Your new prompt (or a sample with the same structure) | Step 10 |
| 3–5 Jobright job URLs (they work with your free account) | Step 6 |
| One good DeepSeek JSON answer made with your prompt | Step 10 |
| 30 minutes to run the snapshot tool on DeepSeek (logged out, idle, generating, done, "server busy" if it happens) | Step 7 |
| Your DeepSeek UI language, if it isn't English | Step 7 |
