# Deploying Resume Helper to Cloudflare

| Part | Runs on |
|---|---|
| Dashboard (Next.js 15) + API (Hono, `/api/*`) | **Cloudflare Workers**, built with **OpenNext** (`@opennextjs/cloudflare`) |
| Resume PDFs / DOCX, snapshots, other files | **Cloudflare R2** bucket `resume-helper-files` (binding `FILES`) |
| PostgreSQL (Drizzle schema + migrations, unchanged) | **Supabase** |
| Background maintenance (was `worker/index.ts`, every 30 s) | **Cloudflare Cron Trigger**, every minute → `POST /api/cron/tick` |
| Chrome extension | Chrome, talking to the Worker's address |

Local development on Windows is **unchanged**: `pnpm dev`, `pnpm start`, `pnpm test`, local PostgreSQL, the
`./storage` folder and the local worker all work as before.

---

## 0. What changed in the code (and what did not)

* **Unchanged:** the Drizzle schema and all migrations, authentication (scrypt, sessions, cookies), `ENCRYPTION_KEY`
  handling (AES-256-GCM, same format), signed file links, the task queue, runner coordination, every API route and
  response, and `runMaintenance()`.
* **Files:** `src/server/storage.ts` has a second driver, `R2Storage`, chosen with `STORAGE_DRIVER=r2` (set in
  `wrangler.jsonc`). It uses **the same keys** as the disk folder, so the database's references
  (`files.key`, `resume_versions.folder`, `snapshots.file_key`) stay valid. Development keeps `STORAGE_DRIVER=local`.
* **Database:** on Workers each request opens its own connection (Workers cannot share sockets between requests);
  on Node.js the shared pool is the same as before.
* **Resume template:** precompiled (`src/render/template.compiled.ts`) because Workers cannot compile templates at
  run time. The HTML is byte-identical; a test checks it. After editing `RESUME_TEMPLATE`, run
  `pnpm --filter resume-helper-server render:precompile`.
* **Cron:** `cloudflare/worker.ts` adds a `scheduled` handler that calls the existing `/api/cron/tick` with
  `CRON_SECRET`.
* **Extension:** `pnpm ext:build:prod` sets the default server address from `resume-helper-extension/.env.production`.

### Differences you may notice

| | Before (local) | On Cloudflare |
|---|---|---|
| Maintenance interval | 30 s | 60 s (shortest Cron interval). Task leases last 5 min, so stuck tasks still go back to the queue in time. |
| Login / signup rate limit | per server process | per Worker instance (Cloudflare runs several, so the limit is looser). |
| Trash purge / old-job cleanup throttle (6 h / 15 min) | per process | per Worker instance (may run more often; both are safe to repeat). |

---

## 1. Before you start

* **Cloudflare account with the Workers Paid plan ($5/month).** The free plan allows 10 ms CPU per request; a login
  (scrypt password hash) and building a DOCX need more. The Worker bundle (~1.3 MB gzip) fits either plan.
* **Supabase project** (PostgreSQL 17 recommended, the same major version as the local Windows database).
* **Where to run `cf:*` commands:** macOS, Linux, **WSL on Windows**, or CI. OpenNext does not support building on
  native Windows. Everything else (`pnpm dev`, `db:migrate`, `r2:sync`, `ext:build:prod`) works on Windows.
* Node.js 22.19 or newer and pnpm 10.

```bash
pnpm install
pnpm test          # must pass before you deploy
pnpm typecheck
```

### Secrets: never in git

| Secret | Where it lives |
|---|---|
| `DATABASE_URL`, `AUTH_SECRET`, `ENCRYPTION_KEY`, `CRON_SECRET` | `wrangler secret put` (deployed Workers), `.env.local` (local), `.dev.vars` (local Worker preview) |
| R2 S3 keys (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`) | only your `.env.local` or shell, for `pnpm r2:sync` |
| Cloudflare API token | `wrangler login`, or `CLOUDFLARE_API_TOKEN` in your shell or CI secret store |

`.env*`, `.dev.vars*`, `.open-next/` and `.wrangler/` are git-ignored. `pnpm cf:build` removes every value OpenNext
would copy from `.env` / `.env.local` into the Worker bundle, and **refuses to finish if a local secret is found in
the build output.** So a secret you forgot to set in Cloudflare fails loudly instead of silently using your local value.

> **`ENCRYPTION_KEY` and `AUTH_SECRET` must be copied exactly from your current `.env.local`.** Phone, address and
> EEO fields are encrypted with `ENCRYPTION_KEY`; with any other value they cannot be read. Never generate a new one
> for production.

---

## 2. Log in to Cloudflare and create the buckets

From `resume-helper-server/`:

```bash
npx wrangler login                    # or: export CLOUDFLARE_API_TOKEN=...  (token with Workers + R2 edit rights)
npx wrangler whoami

npx wrangler r2 bucket create resume-helper-files
npx wrangler r2 bucket create resume-helper-files-preview
```

Then, for `r2:sync`, create an **R2 API token** in the dashboard (R2 → Manage API tokens → *Object Read & Write*,
limited to these two buckets). Note the Access Key ID, the Secret Access Key and your account ID.

---

## 3. Supabase connection strings

Supabase → Project → **Connect** shows three strings. Use:

| Use | String | Notes |
|---|---|---|
| `db:migrate`, data move, `r2:sync` (from your computer) | **Session pooler**, port 5432, `postgres.<project-ref>@aws-…pooler.supabase.com` | Works on IPv4 networks. The *Direct connection* (`db.<ref>.supabase.co`) is IPv6-only unless you buy the IPv4 add-on. |
| Worker `DATABASE_URL` (no Hyperdrive) | **Transaction pooler**, port **6543** | The app turns prepared statements off on port 6543 automatically. |
| Hyperdrive origin (optional, step 4) | **Session pooler** (or Direct with the IPv4 add-on) | |

Add `?sslmode=require` if it is not already in the string. URL-encode special characters in the password
(`!` → `%21`, `@` → `%40`, `#` → `%23`, …).

## 4. (Optional, recommended) Hyperdrive

Hyperdrive keeps warm connections to Supabase close to your users, so each request does not pay for a new TLS
connection.

```bash
npx wrangler hyperdrive create resume-helper-db --connection-string="<SESSION POOLER URL>"
```

Put the printed id into `wrangler.jsonc` (uncomment the `hyperdrive` lines, top level and/or `env.preview`). With
Hyperdrive bound, `DATABASE_URL` is only a fallback, but keep it set.

---

## 5. Move the database to Supabase (keeps every row)

Stop `pnpm dev` / `pnpm start` first so nothing changes during the copy.

**Windows PowerShell**, with the PostgreSQL 17 tools in PATH:

```powershell
# 1. dump the local database: schema + data + the drizzle migration journal
pg_dump -Fc --no-owner --no-privileges -n public -n drizzle `
  -d "postgres://app:<local-password>@localhost:5432/bidder" -f bidder.dump

# 2. restore into Supabase (SESSION POOLER string)
pg_restore --no-owner --no-privileges -d "<SUPABASE SESSION POOLER URL>" bidder.dump
```

`schema "public" already exists` is expected and harmless. Any other error: stop and fix it before you go on.

```powershell
# 3. the migration journal came along, so this must print "Database is up to date." and change nothing
cd resume-helper-server
$env:DATABASE_URL="<SUPABASE SESSION POOLER URL>"; pnpm db:migrate
```

4. Compare row counts on both databases (run in `psql` or the Supabase SQL editor):

```sql
select 'users', count(*) from users union all select 'profiles', count(*) from profiles
union all select 'jobs', count(*) from jobs union all select 'tasks', count(*) from tasks
union all select 'resume_versions', count(*) from resume_versions union all select 'files', count(*) from files
union all select 'applications', count(*) from applications union all select 'snapshots', count(*) from snapshots;
```

**No existing data (fresh start)?** Instead of steps 1–2, run `pnpm db:migrate` and then `pnpm db:seed` with
`DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` set.

## 6. Copy the files to R2 (before anyone uses the deployed app)

> **Order matters.** When a resume is queued again for a job, the app removes resume rows whose PDF it cannot find
> (`dropMissingResumes`). Finish and verify this step **before** you or the extension use the deployed Worker, or
> those resume rows would be removed.

In `resume-helper-server/.env.local` (or your shell) set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
`R2_BUCKET=resume-helper-files`, and set `DATABASE_URL` to the **Supabase** session pooler URL:

```bash
pnpm r2:sync              # check: referenced / on disk / in R2
pnpm r2:sync --upload     # upload what is missing (existing objects are never overwritten)
pnpm r2:sync              # must end with: OK: every file the database references is in R2.
```

Files listed as *"Referenced but on neither disk nor R2"* were already missing on your computer before the move.
Afterwards, put `DATABASE_URL` in `.env.local` back to your local database if you keep developing locally.

## 7. Set the Worker secrets

```bash
cd resume-helper-server
npx wrangler secret put DATABASE_URL     # Supabase TRANSACTION pooler URL (port 6543)
npx wrangler secret put AUTH_SECRET      # exactly as in .env.local
npx wrangler secret put ENCRYPTION_KEY   # exactly as in .env.local
npx wrangler secret put CRON_SECRET      # new random value: node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Plain settings are in `wrangler.jsonc` → `vars`: `STORAGE_DRIVER=r2`, `JOB_MAX_AGE_HOURS`, `PUBLIC_URL` (set it if
you add a custom domain).

---

## 8. Preview first

The preview is a **separate Worker** (`resume-helper-preview`) with its own bucket and its own secrets.

> **Give the preview its own database.** Do not point the preview at the production Supabase database: its bucket
> does not hold the production files (see the warning in step 6). Use a second Supabase project (free tier): migrate
> and seed it, or restore the same dump into it and run `r2:sync --upload` with `R2_BUCKET=resume-helper-files-preview`.

```bash
cd resume-helper-server
npx wrangler secret put DATABASE_URL   --env preview
npx wrangler secret put AUTH_SECRET    --env preview
npx wrangler secret put ENCRYPTION_KEY --env preview   # the production value if the preview DB is a copy of production data
npx wrangler secret put CRON_SECRET    --env preview

pnpm cf:deploy:preview    # build (with the secret check) + deploy to resume-helper-preview.<subdomain>.workers.dev
```

### Preview checklist (all must pass before production)

1. `https://resume-helper-preview.<subdomain>.workers.dev/api/health` → `{"ok":true,…}`
2. Dashboard: log in, open Jobs, Tasks, Profiles, a profile (phone/address shown means decryption works), Resumes,
   Applications, Runners, Stats, Admin → Users.
3. Extension: Settings → server URL = the preview address → log in → capture a job → generate one resume end to end
   (DeepSeek → PDF) → open the PDF and DOCX from the dashboard.
4. Rename a profile; its resumes still open. Delete a resume; it disappears.
5. Cron: `npx wrangler tail resume-helper-preview` and wait about a minute. Or Dashboard → Workers →
   resume-helper-preview → Settings → Triggers shows the Cron with recent successful runs. A task whose Chrome was
   closed must go back to the queue within about 6 minutes.
6. Logs (`wrangler tail`) show no errors.

### Test the built Worker on your own computer (optional, WSL/macOS/Linux)

```bash
cp .dev.vars.example .dev.vars     # fill in a TEST database (never production), AUTH_SECRET, ENCRYPTION_KEY, CRON_SECRET
pnpm cf:preview                    # runs the real Worker in workerd at http://localhost:8787 (R2 is simulated)
curl "http://localhost:8787/__scheduled?cron=*+*+*+*+*"   # fire the Cron handler once
```

## 9. Production

```bash
pnpm cf:deploy            # → https://resume-helper.<subdomain>.workers.dev
```

* Custom domain (optional): Dashboard → Workers → resume-helper → Settings → Domains & Routes → Add custom domain.
  Then set `PUBLIC_URL` in `wrangler.jsonc` → `vars` and deploy again.
* Stop the local `pnpm start` / worker on the old machine so two maintenance loops do not run against different
  databases.

## 10. Chrome extension

```bash
# resume-helper-extension/.env.production  (no secret, may be committed)
WXT_SERVER_URL=https://resume-helper.<subdomain>.workers.dev

pnpm ext:build:prod
```

Reload the extension in `chrome://extensions`. A browser that already has a server URL saved keeps it: change it in
the side panel's **Settings** tab, then log in again (sessions are in the database, so existing extension logins
keep working if the database was copied). `host_permissions` already allow any `https://` server, and the API
already answers CORS for `chrome-extension://` origins.

---

## Operations

| Task | Command |
|---|---|
| Live logs | `npx wrangler tail resume-helper` |
| Roll back to the previous version | `npx wrangler rollback` (or Dashboard → Deployments) |
| New database migration | `pnpm db:generate` locally → commit → `DATABASE_URL=<session pooler> pnpm db:migrate` → deploy |
| Change a secret | `npx wrangler secret put NAME` (takes effect immediately) |
| Resume template changed | `pnpm --filter resume-helper-server render:precompile`, commit the regenerated file |
| Run the server tests against the R2 driver | `TEST_STORAGE=r2 pnpm --filter resume-helper-server test` (PowerShell: `$env:TEST_STORAGE="r2"; …`) |

### Troubleshooting

| Problem | Fix |
|---|---|
| `DATABASE_URL is not set …` in logs | `wrangler secret put DATABASE_URL` (for the right `--env`) |
| `ENCRYPTION_KEY is not set` / profiles fail to open | the secret is missing or differs from the original `.env.local` value |
| Cron runs fail with 401 | `CRON_SECRET` secret missing |
| `prepared statement … does not exist` | `DATABASE_URL` uses the transaction pooler on a port other than 6543; use port 6543 or Hyperdrive |
| `cf-build` says a local secret was found | do not deploy; report it (the OpenNext output changed) |
| Exceeded CPU time | Workers Paid plan needed (step 1) |
| `pnpm cf:build` fails on Windows | run it in WSL (OpenNext does not support building on native Windows) |
