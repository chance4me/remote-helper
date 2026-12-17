# Resume Helper — Version 3 plan: Autofill (hybrid + full)

2026-11-18 · Builds on v1 (PLAN.md) and v2 (PLAN-v2.md). Replaces v2 steps 2–4 ("Resume upload", "Autofill v2", "Teaching new forms").
Test IDs: `V3-…` (U = unit test, I = server integration test, M = manual test by you in Chrome).

## Status (2026-11-18)

| Step | Status |
|---|---|
| 1 Application answers | **Built** — new profile fields (preferred name, GitHub, citizenship, clearance, relocation, work model, start date, notice, years, education); `/api/apply/context` |
| 2 Form reader | **Built** — `src/autofill/reader.ts` (+ "Show fields"); fixture tests pass; needs your real pages |
| 3 Apply chat | **Built** — `src/autofill/apply-chat.ts`, `apply_sessions` table |
| 4 Answer engine | **Built** — `resume-helper-shared/src/autofill.ts`, `answer_memory` table (encrypted answers) |
| 5 Hybrid tooltip | **Built** — `src/autofill/tooltip.ts` |
| 6 Full autofill | **Built** — `src/autofill/filler.ts` + `service.ts` (3 rounds, real clicks via debugger as fallback) |
| 7 Train mode + recipes | **Built** — `src/autofill/page-ui.ts`, `form_recipes` table, dashboard page "Autofill recipes" |
| 8 Done / snapshot / attach resume | **Built** — Apply tab buttons; saved answers listed on the dashboard profile page |
| Manual tests (M) on real sites | **Waiting for you** — see the V3 table in TEST_CASES.md |

**Setup after updating:** `pnpm db:migrate` (new tables), restart `pnpm dev`, `pnpm ext:build`, reload the extension (it asks for the new "scripting" permission).

## Decisions

| Topic | Decision |
|---|---|
| DeepSeek for apply questions | **Its own "Apply" tab** in the runner window. Resume generation keeps running in the other tab. |
| Recipes (what Train mode learns) | **Shared by all bidders.** Anyone can train; only the admin can delete. |
| Choosing options | **Your idea is the core:** read every field with **all its possible options** (dropdown items, radio/checkbox texts, toggles…) and let DeepSeek pick the exact option. Example: profile says "Man" → the site offers "Male / Female / Decline" → DeepSeek picks "Male". |
| Sensitive questions (gender, race, veteran, disability) | Follow your example: they go to DeepSeek with their options like any other field. Rule in the prompt: if the profile has no value, choose the "decline / prefer not to say" option. *(Can be switched to "never send" later with one profile setting.)* |
| Answer memory | **Per profile** (assumed; tell me if you want it shared). |
| Resume upload | Included as the last step; a button, not automatic (assumed). |
| Submitting | **Never automatic.** You always press Submit yourself. |

## How it works (one picture in words)

```
Todo tab ──click title──► job site opens in a tab linked to (job + profile)
                                   │
            ┌──────────────────────┴───────────────────────┐
     HYBRID (one field)                           FULL (whole page)
  click a field → tooltip                      press "Autofill page"
            │                                            │
            └──────────────► FORM READER ◄───────────────┘
                     every field + label + ALL options
                                   │
                          ANSWER ENGINE (fast → slow)
             1 profile data  2 answer memory  3 DeepSeek apply chat
                                   │
                    FILLER (real clicks/typing) + CHECK
                     wrong/empty → red outline, list for you
                                   │
                    TRAIN MODE fixes what the reader missed
                    → recipe saved on the server for everyone
```

---

## Step 1 — Application answers in the profile (dashboard)

The better the profile, the better DeepSeek's picks. Today profile `fields` is free-form; add a structured section.

- **Dashboard → Profile → "Application answers"** form:
  - Contact: first / last / preferred name, email, phone, address (street, city, state, ZIP, country), LinkedIn, GitHub, website.
  - Work: work authorization (US citizen / green card / visa type), needs sponsorship now / in future, willing to relocate, remote/hybrid/onsite preference, earliest start date, notice period, salary min / max / expected, years of experience.
  - Education: highest degree, school, major, graduation year (from the profile facts, never invented).
  - Voluntary (EEO): gender, pronouns, race/ethnicity, Hispanic/Latino, veteran status, disability — each with "not set".
  - Defaults: "Have you worked for {company} before?" → No; "Agree to privacy policy" → Yes/No.
  - Free notes: anything else DeepSeek may use.
- Stored encrypted like other profile data. Old profiles keep working (all optional).
- **Server:** `profileInput.fields.application` schema (Zod), `GET /api/apply/context?jobId&profileId` → job + company + application answers + contact + the resume JSON made for this job (one bundle for the extension).

| ID | Type | Check |
|---|---|---|
| V3-01 | U | Application-answers schema accepts empty, rejects bad email/phone/ZIP formats |
| V3-02 | I | `/apply/context` returns job, company, answers, resume JSON; a bidder without access to the profile gets 403 |
| V3-03 | M | Fill the form on the dashboard, reload, values are there |

## Step 2 — Form reader (the heart of full autofill)

Reads the page and produces a **form model**: a clean list of questions, each with **all possible options**. No site-specific code in the core; recipes (step 7) only add corrections.

**2a. Find questions and their labels** (standard rules first, then fallbacks):
1. Accessible name the way screen readers compute it (`aria-labelledby`, `aria-label`, `<label for>`, wrapping `<label>`, `<legend>`) using the `dom-accessibility-api` library (W3C algorithm, testable in unit tests).
2. Fallbacks: nearest text above/left of the control, placeholder, the question container's heading, `name`/`id` turned into words.
3. Group radios/checkboxes into one question (same `name`, `role=radiogroup`, `<fieldset>`, or same container).
4. Required: `required`, `aria-required`, `*` in the label.

**2b. Read every kind of control and ALL its options**:

| Kind | How it is found | How options are read |
|---|---|---|
| Text / email / phone / number / textarea | `input`, `textarea`, `contenteditable`, `role=textbox` | — |
| Native dropdown | `<select>` | all `<option>` texts directly |
| Radio group | `input[type=radio]`, `role=radio` | each option's own label text |
| Checkbox group / single checkbox | `input[type=checkbox]`, `role=checkbox` | each label text |
| Toggle / switch | `role=switch`, `aria-pressed` buttons | on/off (+ visible text) |
| Yes/No button pills (Ashby style) | button groups inside a question | the button texts |
| Custom dropdown (React-Select, Workday, MUI, Ant…) | `role=combobox`, `aria-haspopup=listbox`, "select one" triggers | **open it**, watch what appears in the page (any new list, `role=option`, `li`), scroll the list to load all items, read them, close it (Esc) |
| Search-as-you-type (city, school) | combobox with no options until typing | marked "type-then-pick": filled in 2 rounds (step 6) |
| Date | `type=date` or date pickers | format detected (MM/DD/YYYY…) |
| File (resume, cover letter) | `input[type=file]`, drop zones | — (step 8) |

- **Opening dropdowns silently:** done once per page during reading, then everything is put back. Very long lists (countries, 250 items) are sent short: top matches for the profile value + "type to search" mode.
- **Hidden / follow-up questions:** after filling, the page is read again; new questions that appeared ("If yes, which visa?") go through the same flow (max 3 rounds).
- **Iframes:** the reader runs in every frame (Greenhouse is often embedded in company sites).
- **Form model** (what gets sent): `[{ id: "f7", kind: "single_choice", label: "Gender", required: true, options: [{k:"o1",t:"Male"},{k:"o2",t:"Female"},{k:"o3",t:"Decline to self-identify"}], current: "" }, …]` — short keys save tokens and stop DeepSeek from retyping option text.

| ID | Type | Check |
|---|---|---|
| V3-10 | U | Fixture pages (Greenhouse-, Lever-, Ashby-, Workday-like, React-Select, MUI, plain HTML): every field found with the right label, kind, required |
| V3-11 | U | Radio/checkbox groups become one question each; option texts correct |
| V3-12 | U | Custom dropdown: reader opens it, reads all options (incl. a virtual list that loads on scroll), closes it, page unchanged |
| V3-13 | U | Long list (250 countries) is shortened; "type to search" mode set |
| V3-14 | U | Follow-up question that appears after "Yes" is found on the second read |
| V3-15 | M | Real Greenhouse, Lever, Ashby, Workday pages: "Show what you see" overlay numbers every field; you compare with the page |

## Step 3 — Apply chat (DeepSeek "Apply" tab)

- **Second DeepSeek tab** in the runner window, driven by the same tested driver (`runChat`), with its own queue; it never waits for resume tasks.
- **One chat per job + profile.** On the first question for a job:
  1. Open a new chat, send the **context message**: job (title, company, type, location, founded year, size, salary, description) + profile application answers + contact + the resume made for this job + the rules:
     > "Based on the information above, answer my questions shortly and clearly. Use only these facts; never invent employers, degrees, dates or licenses. For choice questions pick only from the given option keys. If you are not sure, answer None. Reply only with JSON."
  2. Save the chat link on the server (`apply_sessions`: jobId, profileId, chatUrl, createdBy, createdAt).
- Later questions (same day or later, after reload) **reuse the same chat**, so answers stay consistent.
- If the chat is gone or broken → new chat with the context again, automatically.
- The context message also goes in the server log, never your SSN/DOB (not stored anyway).

| ID | Type | Check |
|---|---|---|
| V3-20 | U | Context message contains all job/profile parts; missing parts are left out, not "undefined" |
| V3-21 | I | `apply_sessions` create/get per job+profile; another bidder can't read it |
| V3-22 | U | Driver (fake page): reuse saved chat; broken chat → new chat + context |
| V3-23 | M | Resume queue runs while you ask apply questions — neither waits for the other |

## Step 4 — Answer engine

For each question, the cheapest source that knows the answer:
1. **Profile data, no AI** — name, email, phone, address, LinkedIn… (fixed mapping by field meaning). Instant.
2. **Answer memory, no AI** — every answer you accept or edit is saved per profile (`answer_memory`: profileId, normalized question, kind, answer, option text). Similar wording also matches ("Are you legally authorized…" ≈ "Are you authorized to work…"). Job-specific questions ("Why this company?") are never reused. For choice questions the memory stores the **option text** and is re-matched to the new page's options (or DeepSeek picks if no clear match).
3. **DeepSeek apply chat** — everything left, **in one message per page**: the form model JSON. Reply format: `{"f7":{"pick":["o1"]},"f9":{"text":"..."},"f12":null}`.
4. **Check the reply:** picked keys must exist in that field's options; required + `null` → highlighted for you; invalid JSON → repaired (jsonrepair) or asked again once.

| ID | Type | Check |
|---|---|---|
| V3-30 | U | Profile mapping fills name/email/phone/address fields without DeepSeek |
| V3-31 | U | Answer memory: same / similar question matches; job-specific ones never reused; option text re-matched to new options |
| V3-32 | U | Reply checker: unknown key rejected, `None`/`null` → empty + highlighted, broken JSON repaired |
| V3-33 | U | Example: profile gender "Man", options Male/Female/Decline → DeepSeek reply `o1` accepted; reply "Man" (not a key) → matched to "Male" or highlighted |

## Step 5 — Hybrid autofill (tooltip, your screenshots)

- Click a field on any job site linked to a Todo item (or press "Autofill here" in the side panel on any other tab).
- Tooltip under the field (drawn in its own isolated layer so site CSS can't break it):
  - Label chip (LAST NAME, OPEN QUESTION, GENDER…) + "Required".
  - **Profile field:** value + **Insert** + **Copy** (screenshot 1).
  - **Question:** question text (editable) + **Generate** → answer from memory or the apply chat → shown editable → **Insert**. Choice fields show the options with the suggested one selected.
  - × closes; Esc closes; it never covers the field you type in.
- Every inserted/edited answer goes into answer memory.

| ID | Type | Check |
|---|---|---|
| V3-40 | U | Tooltip shows the right chip and buttons per kind |
| V3-41 | M | Greenhouse: Last Name → Insert; "Compensation expectations?" → Generate → answer filled, you can edit it |

## Step 6 — Full autofill (whole page)

Button **"Autofill page"** (side panel + small floating button on linked tabs):
1. Read the page (step 2) → answers (step 4).
2. **Fill with real clicks and typing**: Chrome debugger input (`Input.dispatchMouseEvent`, `Input.insertText`), so React/Workday forms accept the values (the reference project used fake events — main reason it "isn't working well"). Fallback: native value setter + events.
3. **Per kind:** type text; choose `<select>` option; click radio/checkbox/toggle; custom dropdown = open → click the option whose text matches → check; type-then-pick = type the answer → read the suggestions → pick the best (DeepSeek asked once more if unclear).
4. **Check every field** after filling (read the value back). Not stuck → second method → still not → **red outline**.
5. **Read again** for new follow-up questions (max 3 rounds).
6. Panel shows a checklist: ✓ filled · ✎ check (low confidence) · ✗ needs you. Click an item → page scrolls to it.
7. Multi-page forms (Workday): press Next yourself, then Autofill page again (same chat).
- While filling, Chrome shows the yellow "debugging this browser" bar; it goes away after.

| ID | Type | Check |
|---|---|---|
| V3-50 | U | Fixtures: every kind filled and checked (text, select, radio, checkbox, toggle, custom dropdown, type-then-pick, date) |
| V3-51 | U | Value that doesn't stick → second method → red outline + listed |
| V3-52 | U | Follow-up question after "Yes" filled in round 2 |
| V3-53 | M | Real Greenhouse, Lever, Ashby, Workday (2 pages) — count filled / needs-you; nothing submitted |

## Step 7 — Train mode + shared recipes

For the sites where the reader gets something wrong:
- **Train** button → every detected question gets a numbered badge with its label and kind.
- You can:
  - click a **missed** element → "This is a field" → type its label;
  - fix a **wrong label or kind**, or **merge** two badges into one question;
  - mark **ignore** (search boxes, newsletters…);
  - **teach a strange dropdown**: "Record" → you open it and pick an option by hand → the extension remembers the clicks and repeats them next time.
- Saved on the server as a **recipe** for that site or platform (`form_recipes`: match = platform (detected: Workday, Greenhouse, Lever, Ashby, iCIMS, SmartRecruiters, Taleo, SuccessFactors, BambooHR, Jobvite…) or host + page path pattern; field fixes by stable element signature; recorded click macros; version, createdBy).
- Recipes **add to** the automatic reader, never replace it, so a small site redesign doesn't break everything.
- Shared: trained once by any bidder → everyone gets it. Admin can view/delete recipes on the dashboard (Recipes page).

| ID | Type | Check |
|---|---|---|
| V3-60 | U | Recipe applied: missed field added, wrong label fixed, ignored field skipped |
| V3-61 | U | Element signature still matches after small page changes (class names changed) |
| V3-62 | U | Recorded dropdown macro replays on a fixture |
| V3-63 | I | Recipes API: anyone creates/updates; only admin deletes; match by platform/host |
| V3-64 | M | Train a field on a real site, reload, Autofill page uses it; a second bidder gets it too |

## Step 8 — Learning, snapshots and resume upload

- **Done button** (after you submit yourself): compares the final page with what was filled → your edits go to answer memory; fields you had to fill by hand are listed as "train this site?". Optionally marks the job **Applied** (same toggle as the Todo tab).
- **Save form snapshot**: page HTML + form model saved on the server → I turn it into a fixture test for that platform, so fixes never break again.
- **Attach resume**: puts this job's PDF from the server into the resume upload field (no download by hand). Cover letter field → later.
- Stats on the dashboard: fields filled automatically vs by hand per platform → shows which site to train next.

| ID | Type | Check |
|---|---|---|
| V3-70 | U | Done: edited answers saved to memory, hand-filled fields listed |
| V3-71 | I | Snapshot saved under `storage/snapshots/forms` |
| V3-72 | M | Attach resume on Greenhouse and Workday: the PDF appears as uploaded |

---

## Build order and what you test at each stop

| # | Build | You test |
|---|---|---|
| 1 | Application answers (step 1) | fill one profile on the dashboard |
| 2 | Form reader + "Show what you see" overlay (step 2) | open 4–5 real apply pages, tell me what's wrong, save snapshots |
| 3 | Apply chat + answer engine (steps 3–4) | ask a question from the side panel, check the chat is reused |
| 4 | Hybrid tooltip (step 5) | your screenshots' flow on a real site |
| 5 | Full autofill (step 6) | the 4 big platforms |
| 6 | Train mode + recipes (step 7) | train one site that failed |
| 7 | Learning, snapshots, resume upload (step 8) | a full application from Todo to Applied |

Step 2 goes first on purpose: if the reader sees every field and every option correctly, the rest is reliable. Real page snapshots from you are the most useful input there.

## Permissions / technical notes

- Add the `scripting` permission: the autofill script is injected **only** into tabs linked to a Todo item or when you press "Autofill here" (not on every website).
- New server tables: `apply_sessions`, `answer_memory`, `form_recipes`; new routes under `/api/apply/*`, `/api/recipes/*`.
- Not done by the extension: captchas, site logins/account creation, pressing Submit.
- Honest limit: no filler is perfect on every site. Target: most fields right on the big platforms on the first try, clear red marks for the rest, and better after each site is trained.
