# Version 6: the Auto agent (Auto bid runs by itself)

Written 2026-12-07. Builds on Version 5 (docs/PLAN-v5-autobid.md): the Auto bid line, one job at a time.

> **Changed 2026-12-19: the Auto bid tab is a queue.** Where this changes what is written below, this box wins.
>
> - The agent no longer fetches. The Jobs tab's Auto-fetch brings the jobs (it now runs while the agent is on);
>   the agent looks at the Jobs list every N minutes (the setting next to Auto-fetch, 10 by default), with the
>   Jobs tab's filters as they are saved (`jobFilters` in chrome.storage.local), not a copy taken at Start.
> - No job age limit and no working hours (07:00 to 23:00 removed). The daily limit stays.
> - Jobs the agent picks and jobs sent with the Auto bid button (Jobs / Todo tab) are claimed on the server
>   (`/agent/claim`, `/agent/hold`) and leave the Jobs list (`hideQueued=1`). The line keeps its claims fresh
>   (`/agent/refresh`, about every 30 min); a claim not refreshed for 12 h may go to another computer.
>   × or Delete in the Auto bid tab releases the claim (`/agent/release`): the job is back in the Jobs list.
> - The 10-job limit counts only jobs waiting or being worked on; Failed and Needs-you jobs do not count.
> - Agent jobs only: a Failed job is tried once more after 30 min; if it fails again, or a job waits for a person
>   24 h, the agent gives up: the job leaves the line (its tab closes), the server marks the claim given up with
>   the reason (`agent_claims.gave_up_at`, `gave_up_reason`, migration 0014), and the job is back in the Jobs list
>   with a red "Auto bid failed" badge. No agent picks it again on any computer; a person may send it again (which
>   clears the mark). A job whose tab a person is using is never given up on. A person's own jobs stay until
>   the person acts.
> - The pause after 3 Failed in a row (15 min) stays. The pause for "no board can be read" is gone.

## 1. Goal

Press **Start** once. From then on the extension finds new jobs, keeps the ones on sites Auto bid can handle,
and feeds them to the Auto bid line, all day, without a person. A person only handles the jobs that end in
"Needs you", and the pauses the agent reports.

## 2. Decisions (the user answered "use your defaults", 2026-12-07)

| # | Question | Decision |
|---|----------|----------|
| 1 | Who owns the site list | ONE list for everyone, edited only by the admin on the dashboard. The extension shows it read-only. |
| 2 | Which filters | The agent keeps its own copy of the Jobs tab filters, taken when Start is pressed. Later changes in the Jobs tab do not change it (press Stop and Start to take the new ones). |
| 3 | Line size | At most 10 jobs waiting in the line. Newest posted first. Jobs posted more than 3 days ago are skipped. |
| 4 | Fetch rhythm | Flexible: every 5 min while new jobs keep coming, then 10, 15, 30 min when a round finds nothing new. Back to 5 as soon as something new comes. |
| 5 | Needs-you tabs | Closed by the agent after 30 min, at most 10 open (oldest closed first). The job stays in the list; "Open tab" opens its page again. |
| 6 | Daily limit and hours | Set on the server (2026-12-07): the admin sets a default for every profile (100 until set) and, if wanted, a profile's own limit (0 to 1000; 0 = the agent adds nothing), on the dashboard's Auto agent page. The agent reads it every round; the server's claim never hands out more than the limit minus today's applications. Limit reached: it checks again every 15 min (so a raised limit counts the same day). With two computers on one profile the day can go a few over (jobs already in the other computer's line). Work only from 07:00 to 23:00 (this computer's time). |
| 7 | Resumes marked "needs review" | The agent does not apply with them: the job stops in Needs you; "Again" (by a person) uses the resume. |
| 8 | Two computers | The server hands each job to one computer only (a "claim" that lasts 12 hours). |
| 9 | Alerts | A Chrome notification when the agent pauses. |
| 10 | Chrome restart | The agent starts again by itself if it was on. |

Also included from the ideas list, because they are small and make the agent safer:
- the site list has **Allow** and **Block** entries; a Block entry wins (a company or host that always fails);
- "greenhouse" also matches Greenhouse forms hidden on company sites (links with `gh_jid=`);
- the dashboard shows how many jobs of the last 14 days each entry matches, a box to test a link,
  and the busiest sites not on the list yet (what to build next);
- one automatic "Again", 30 min later, for a job that **Failed** for a technical reason;
- the computer is kept awake while the agent is on.

## 3. What the agent does

### 3.1 A round (every 5 to 30 min)

1. **Can it add jobs now?** It waits (and says why on its card) when:
   - it is outside 07:00 to 23:00;
   - the profile reached its daily limit today (set on the dashboard);
   - the Auto bid line is paused or stopped by a person or by a problem (DeepSeek, Outlook, internet);
   - a line of another profile is still running on this computer.
2. **Room in the line.** Room = 10 minus the jobs waiting or being worked on, and never more than what is left
   of today's 100. No room: no fetch this round (Jobright is not opened for nothing).
3. **Fetch.** Up to 50 of the newest Jobright jobs, the same background fetch as "Fetch now".
   - Jobright shows no jobs at all (logged out) or 3 captures fail in a row: the agent pauses and notifies.
   - A manual import is running: no fetch this round.
4. **The list.** The server gives the jobs that fit the agent's filters, with the fixed rules of the Jobs tab
   (remote only; applied jobs, applied companies, resumed and deleted jobs hidden).
5. **Choose.** Keep jobs whose apply link contains an **Allow** entry and no **Block** entry, posted (or saved)
   within 3 days, never added by the agent before, not in the line. Newest first.
6. **Claim.** The server gives this computer up to "room" of them. A job another computer claimed in the last
   12 hours is not given.
7. **Add.** They go to the end of the Auto bid line (the agent's profile). The line works as in Version 5.
8. **Next round.** 5 min when the fetch found new jobs or jobs were added; otherwise 10, 15, then 30 min.

### 3.2 Every minute while the agent is on (housekeeping)

- Needs-you / Failed tabs older than 30 min are closed; never more than 10 such tabs open.
- A Failed job (technical: page did not load, resume failed…) gets one automatic "Again" after 30 min.
- 3 agent jobs in a row Failed: the agent pauses, notifies, and tries again by itself after 15 min.
- The line keeps the newest 150 finished jobs; older finished ones (no open tab) leave the list
  (applications stay on the server and in the dashboard).
- A round is started when its time has come.

### 3.3 Pauses (with a Chrome notification)

| Why | What happens |
|-----|--------------|
| Jobright logged out / limit | Agent pauses. Log in to Jobright, press Start. |
| 3 jobs in a row Failed | Agent pauses; tries again by itself after 15 min (or press Start). |
| Server unreachable 3 rounds in a row | Agent pauses; tries again by itself after 15 min. |
| The extension is logged out of Resume Helper | Agent pauses. Log in in the side panel, press Start. |
| Auto bid line paused by a problem (DeepSeek, Outlook, internet) | The line itself pauses and notifies (Version 5); the agent waits for it. |

When it pauses for 3 Failed in a row it also pauses the Auto bid line (quietly: one notification, the agent's), and
both go on by themselves after 15 min. Stop on the agent leaves the jobs already in the line going.

## 4. Server

### 4.1 Tables (migration `0007_autobid_agent`)

- `autobid_sites`: id, pattern (unique, lowercase), kind (`allow` / `block`), enabled, note, created_by,
  updated_by, created_at, updated_at. Filled at first with: greenhouse, ashby, lever, workday, gusto (allow).
- `agent_claims`: profile_id + job_id (the key), runner_id (the computer), claimed_at.

### 4.2 API

| Call | Who | What |
|------|-----|------|
| `GET /autobid-sites` | everyone | The list. `?stats=1`: plus matches in the last 14 days per entry and the busiest sites not on the list. |
| `POST /autobid-sites` | admin | Add `{ pattern, kind, note }`. |
| `PATCH /autobid-sites/:id` | admin | Change pattern / kind / on-off / note. |
| `DELETE /autobid-sites/:id` | admin | Remove. |
| `POST /agent/claim` | everyone | `{ profileId, jobIds (in order), want, since }` → `{ granted, limit, applied }`: the jobs this computer (header X-Runner-Id) may take, never more than the limit leaves. |
| `GET /agent/today` | everyone | `?profileId&since` → `{ applied, limit }`: applications of the profile since this computer's midnight, and its daily limit. |
| `GET /agent/limits` | everyone | `?since` → `{ defaultLimit, profiles: [{ id, name, color, status, dailyLimit, limit, appliedToday }] }` (the profiles this user sees). |
| `PUT /agent/limits` | admin | `{ dailyLimit }` → `{ defaultLimit }`: the default for every profile (table app_settings). |
| `PUT /agent/limits/:profileId` | admin | `{ dailyLimit \| null }` → `{ profileId, dailyLimit, limit }`: a profile's own limit (null = the default). |

Pattern rules: 3 to 60 characters; letters, digits, `.` `-` `_` `/` `=`; never a word that matches almost
everything (`jobs`, `careers`, `apply`, `http`, `www`, `com`…). Every change goes to the audit log.

### 4.3 Matching

Lowercase "contains" on the whole apply link, the same rule as the Jobs tab's Site box: `workday` matches
`myworkdayjobs.com`; `jazzhr` also matches `applytojob.com`; `greenhouse` also matches `gh_jid=` links.
Block beats Allow. Switched-off entries are ignored. No apply link = not allowed.

### 4.4 Dashboard page "Auto bid sites"

Table (pattern, Allow/Block, on/off, jobs in 14 days, note, last change), an "Add" form and the on/off /
delete buttons for the admin; a "Test a link" box; "Busiest sites not on the list". Bidders see it read-only.

## 5. Extension

- `src/bid/agent-plan.ts`: the pure decisions (rhythm, hours, room, choosing jobs, tabs to close, retries,
  failure streak). Tested without Chrome.
- `src/bid/auto-agent.ts`: the agent (alarm every minute, rounds, notifications, keep awake). Its state is
  saved in `chrome.storage.local` (`autoAgent`), so it continues after Chrome restarts.
- `src/common/job-filters.ts`: the Jobs tab filters as server parameters (shared by the Jobs tab and the agent).
- Auto bid line (bid-runner): jobs added by the agent are marked (an "agent" tag in the Bid tab); a "needs review"
  resume stops such a job ("Again" by a person goes on with that resume); "Open tab" on a job whose tab was closed
  opens its last page again; no "Auto bid finished" notification while the agent is on (the line empties often).
  The agent never starts a paused or stopped line and never puts a job of the line back in it; its automatic
  "Again" is not forced (a job applied meanwhile is not done again).
- `src/capture/batch.ts`: `fetchJobs` = the "Fetch now" fetch, also saying how many new jobs were saved and whether
  Jobright looked logged out (no jobs shown, or 3 captures failed in a row).
- The Jobs tab's own Auto-fetch does nothing while the agent is on (the agent fetches).
- Jobs tab: an **Auto agent** card at the top: Start / Stop / Round now, its state and reason, next round,
  today's count, the filters it uses, its rules, and the site list (read-only, link to the dashboard).

## 6. Deploy

1. Server: `cd resume-helper-server`, `pnpm db:migrate` (adds the two tables and the first 5 sites), restart the server.
2. Extension: copy `resume-helper-extension\.output\chrome-mv3`, press Reload in chrome://extensions.

## 7. Test cases

Automated: V6-1 … V6-15 in docs/TEST_CASES.md (shared `test/autobid.test.ts`, server `tests/autobid-agent.test.ts`,
extension `tests/v6-agent-plan.test.ts`, `tests/v6-agent.test.ts`, `tests/v6-line.test.ts`). Manual: V6-M1 … V6-M9.
