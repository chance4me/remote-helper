# Resume Helper

Chrome extension + server for tailored resumes:
**Jobright job → your prompt + job → DeepSeek chat → JSON → PDF + DOCX saved on the server.**

| Folder | What |
|---|---|
| `resume-helper-shared/` | Shared code: statuses, error codes, prompt joining, JSON extraction/repair, resume checks, Jobright parsing |
| `resume-helper-server/` | Next.js app: dashboard pages + API (`/api/*`), PostgreSQL (Drizzle), worker |
| `resume-helper-extension/` | Chrome extension (WXT + React): side panel, Jobright capture, DeepSeek runner, PDF printing |
| `resume-helper-extension-ref/` | Old extension, read-only reference |
| `docs/` | `PLAN.md` (plan), `TEST_CASES.md` (test cases T0–T15) |

---

## 1. One-time setup

### 1.1 Install PostgreSQL 17 (Windows, no Docker)
1. Download the PostgreSQL 17 installer for Windows (EDB) and run it.
   Components: **PostgreSQL Server**, **pgAdmin 4**, **Command Line Tools** (Stack Builder not needed).
   Port **5432**. Remember the password you set for the `postgres` user.
2. Add `C:\Program Files\PostgreSQL\17\bin` to the Windows PATH, then open a **new** terminal and check:
   ```
   psql --version
   ```
3. Create the app user and database (asks for the `postgres` password):
   ```
   psql -U postgres -c "CREATE ROLE app LOGIN PASSWORD 'change-me';"
   psql -U postgres -c "CREATE DATABASE bidder OWNER app;"
   ```
   Use your own password instead of `change-me` (and in `DATABASE_URL` below).
4. Optional but recommended: in `C:\Program Files\PostgreSQL\17\data\postgresql.conf` set
   `listen_addresses = 'localhost'` and restart the Windows service **postgresql-x64-17**.

### 1.2 Configure the server
```
cd resume-helper-server
copy .env.example .env.local
```
Open `resume-helper-server/.env.local` and fill in:

| Key | Value |
|---|---|
| `DATABASE_URL` | `postgres://app:change-me@localhost:5432/bidder` (your password) |
| `AUTH_SECRET` | run `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` and paste the result |
| `ENCRYPTION_KEY` | run `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` and paste the result. **Keep it safe and never change it** — profile phone/address/EEO fields are encrypted with it |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | your admin login (password at least 10 characters) |

### 1.3 Install and create the database tables
From the root folder `E:\Remote\Tools`:
```
pnpm install
pnpm db:migrate
pnpm db:seed
```
`db:seed` creates your admin account. Running it again changes nothing.

---

## 2. Start the server (every day)
```
pnpm dev
```
This starts the **server** (http://localhost:3000) and the **worker** (puts stuck tasks back in the queue every 30 s).
Keep the terminal open. Stop with `Ctrl+C`.

Open http://localhost:3000 and log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

> For daily use without hot reload: `pnpm build` once, then `pnpm start`.

### Create a developer profile (dashboard → Profiles)
1. Enter the full name → **Create**.
2. Fill **email**, **phone** and **"Location shown on resume"** (these always replace whatever DeepSeek writes in the contact line).
3. Paste **your prompt**. Use `{{JOB_TITLE}}`, `{{COMPANY}}`, `{{JOB_DESCRIPTION}}`, `{{JOB_URL}}` where the job should go.
   If the prompt has none of them, the job is added at the end like the old extension:
   ```
   ---
   JOB TITLE: ...
   COMPANY: ...
   JOB DESCRIPTION:
   ...
   ```
   Use **Preview** to see exactly what DeepSeek will receive.
   Your prompt must ask for the same JSON shape as before (`{"resume": {"contact", "professional_summary_bullets", "skills", "experience", "education"}}`).
4. Optional: **Real experience** (company, title, period). If filled, every resume must use exactly these;
   otherwise the task is retried and then marked "needs review".
5. **Save profile.**

Old profile JSON files (from `Downloads/Remote/Profiles`) can be imported on the Profiles page.

---

## 3. Install the extension
```
pnpm ext:build
```
1. Chrome → `chrome://extensions` → turn on **Developer mode** (top right).
2. **Load unpacked** → choose `E:\Remote\Tools\resume-helper-extension\.output\chrome-mv3`.
3. Click the extension icon → the side panel opens → server URL `http://localhost:3000` → log in.
4. In the **same Chrome**, log in to https://chat.deepseek.com and https://jobright.ai.

After changing extension code: `pnpm ext:build` again, then click **reload** on the extension card in `chrome://extensions`.
(For live development: `pnpm ext:dev` and load the folder it prints.)

---

## 4. Use it

**One job**
1. Open a Jobright job page → side panel **Job** tab → **Capture from this tab** (or paste title / company / description by hand).
2. Choose the profile at the top → **Generate resume**.
3. The extension opens its own **DeepSeek window** (first time) and runs the chat there.
   Keep that window **open and visible** (for example at the side of the screen) — Chrome slows down minimized windows.
   Don't type in it while a task runs.
4. When done: **Open PDF** / **Open DOCX** → **Mark applied**.

**Many jobs:** **Batch** tab → **Add open Jobright tabs** or paste URLs (max 50) → **Capture & generate**.

**Track:** **History** tab in the extension; **Tasks**, **Resumes**, **Applications**, **Stats** in the dashboard.

**If DeepSeek is logged out or shows a check:** a notification appears and the task waits up to 10 minutes. Click it, finish in the DeepSeek window, and the task continues by itself.

**Where are the files?** Nowhere: the server keeps only the resume JSON. Click **PDF** (print dialog → "Save as PDF")
or **DOCX** in the dashboard or the extension, and the file is made in your browser as `First_Last_Resume.pdf` / `.docx`.

### Bidders
1. A bidder signs up at http://localhost:3000/signup.
2. You approve them in **Users**, and assign profiles (Edit).
3. They install the extension and log in. (From another network they need access to your PC, e.g. Tailscale — see the plan.)

---

## 5. Tests
```
pnpm test        # 126 automated tests (shared 40, server 45, extension 41)
pnpm typecheck
```
Server tests use an in-memory PostgreSQL (PGlite), so they don't touch your database.
Manual tests with real Jobright / DeepSeek: `docs/TEST_CASES.md` (fill the "Result" column).

---

## 6. Troubleshooting

| Problem | Fix |
|---|---|
| `db:migrate` says `ECONNREFUSED` | PostgreSQL is not running: start the Windows service **postgresql-x64-17** |
| `password authentication failed` | The password in `DATABASE_URL` is wrong |
| `ENCRYPTION_KEY must be 32 random bytes` | Generate it with the command in 1.2 |
| Extension: "Can't reach the server" | Run `pnpm dev`; check the server URL in the extension **Settings** tab |
| Task fails with `SELECTOR_MISSING` / `SEND_FAILED` / `INPUT_FAILED` | DeepSeek changed its page. Save the DeepSeek page (Chrome → *Save page as*), then update `resume-helper-extension/src/deepseek/config.ts` |
| Runner says "Paused after 3 failed tasks in a row" | Fix the cause (see the error), then **Run queue now** |
| Task `failed` with `SCHEMA_INVALID` / `JSON_NOT_FOUND` | Your prompt's answer did not have the expected JSON. Open the task in the dashboard → **Last DeepSeek answer** |
| Yellow bar "started debugging this browser" | Normal: shown for 1–2 s while the PDF prints |
| `pnpm` prints "os error 32 … being used by another process" | A file was locked by another program (antivirus / editor); run the command again |
| `pnpm` asks to approve builds | Already configured in `pnpm-workspace.yaml`; ignore "agent skills awaiting approval" |

---

## 7. Cloud deployment
Cloudflare Workers (dashboard + API) + Supabase (PostgreSQL) + Cron Triggers (maintenance). No file storage: only the
resume JSON is saved, and the PDF / DOCX are made in the browser (dashboard and extension):
see [`docs/DEPLOY-CLOUDFLARE.md`](docs/DEPLOY-CLOUDFLARE.md). Local development stays as described above.

## 8. Not in this version yet
Autofill on apply forms, form learning, email verification/codes, admin 2FA, developer logins.
See `docs/PLAN.md` section 9.
