/**
 * Autofill in the background: links tabs to Todo jobs, injects the page script, reads all frames,
 * answers (work history / education from the job's resume -> profile -> answer memory -> DeepSeek apply chat), fills in
 * rounds (follow-up questions),
 * real clicks via the debugger when normal events don't work, Train-mode recipes, resume upload, Done.
 */
import {
  answerFromMemory,
  AppError,
  buildApplyContext,
  buildQuestionMessage,
  checkAnswers,
  detectPlatform,
  fieldsForPrompt,
  findMemory,
  isCountryCodeLabel,
  isGpaQuestion,
  isLinkQuestion,
  isPhoneTypeQuestion,
  isSalaryQuestion,
  isSecondaryPhone,
  jobPayRange,
  matchOption,
  nationalPhone,
  noDashes,
  normText,
  resumeHistory,
  notApplicableWord,
  phoneCountryCode,
  phoneDigits,
  pickText,
  profileFieldFor,
  safeYesNo,
  PROFILE_FIELDS,
  profileValue,
  recipeKeys,
  sameValue,
  salaryTarget,
  salaryWords,
  stateName,
  TEXT_KINDS,
  toErrorInfo,
  type FieldAnswer,
  type FieldOption,
  type FormField,
  type MemoryEntry,
  type RecipeData,
  type ResumeData,
  toResumeFormat
} from 'resume-helper-shared';
import { renderResumeHtml } from 'resume-helper-shared/render/html';
import { apiCall } from '../common/api';
import { serverOrigin } from '../common/dashboard-bridge';
import { fetchResume } from '../common/resume-files';
import { getSettings, onSettingsChanged } from '../common/settings';
import type { AgentHub } from '../runner/agent-hub';
import { printHtmlToPdf, printHtmlToPdfInWindow } from '../runner/pdf';
import { ApplyChat } from './apply-chat';
import type { FillAnswer, FillResult } from './filler';
import { finalCount } from './final-check';
import { historyAnswers, showsAnswer } from './history';
import { AF_PAGE_TYPES, AF_PANEL_TYPES, type AutofillFrameMessage, type AutofillPageMessage, type AutofillPanelMessage, type AutofillState, type PanelField, type PreviewDataMessage, type TabLink } from './protocol';
import type { ScannedField } from './reader';
import type { BidField } from '../bid/plan';
import { cleanAnswer, factDiffers, isAutofillUpload, isPictureUpload, isSourceQuestion, isUploadButton, resumeFirstBox, ruleAnswer, securityQuestions, uploadPurpose } from './rules';

const SCRIPT = 'content-scripts/autofill.js';
const LINKS_KEY = 'afLinks';
const MAX_ROUNDS = 3;
const MAX_STEPS = 12;
/** Workday: "You already have a draft application for this job. … delete 1 of the draft job applications to continue." */
const DRAFT_RE = /already have a draft application|delete (one|1) of the draft/i;
/** The reason an upload gets when the site was still busy with it (waited for before the final count). */
const STILL_UPLOADING_RE = /still uploading/i;
/** The fill reason for a box that left the page between the read and the fill (the site redrew or removed it). */
const GONE_RE = /field is gone|not on the page/i;
/**
 * Errors that would stop every job the same way, so a failed question must not be swallowed (they pause the whole
 * Auto bid run instead: see runProblem / runnerProblem in bid/plan.ts). Anything else — a timeout, a broken tab —
 * only costs the questions DeepSeek was asked; the profile's own answers are still filled.
 */
/** What a place box asks for: inside a work / education entry these belong to the job or the school. */
const PLACE_MEANINGS = new Set(['city', 'state', 'country', 'location', 'address1', 'address2', 'postalCode']);
const RUN_WIDE_CODES = new Set(['LOGGED_OUT', 'CAPTCHA', 'USAGE_LIMIT', 'UNAUTHORIZED', 'ACCOUNT_SUSPENDED', 'MAIL_LOGIN', 'NETWORK', 'CONNECTION_FAILED', 'SERVER_BUSY', 'SERVER_OFFLINE']);

/** Is this URL written somewhere in the profile data or the resume? ("linkedin.com/in/jane" matches "https://www.linkedin.com/in/jane/") */
export function knownLink(ctx: { profile: { fields: Record<string, string> }; resume: { json: unknown } | null }, url: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/https?:\/\//g, '').replace(/(^|[\s"'(])www\./g, '$1').replace(/\/+(?=["'\s),]|$)/g, '');
  const want = norm(url.trim());
  if (want.length < 6 || !want.includes('.')) return false;
  const hay = norm(`${Object.values(ctx.profile.fields).join(' ')} ${JSON.stringify(ctx.resume?.json ?? '')}`);
  return hay.includes(want);
}

/**
 * Web addresses in a written answer that are in neither the profile nor the resume are taken out (DeepSeek makes up
 * "https://www.github.com/brian"); the sentence around it is tidied. Known addresses stay.
 */
type FieldKeyed = Pick<PanelField, 'frameId' | 'sig' | 'required' | 'kind' | 'answer' | 'fill' | 'current' | 'invalid'>;
const fieldKey = (f: { frameId: number; sig: string }) => `${f.frameId}|${f.sig}`;

/** Required fields of this step with no usable answer of ours (or a failed fill). */
/**
 * A required box we could not fill AND cannot say anything useful about: it has no name of its own ("(no label)"),
 * or it is a list whose options the site never let us read. Stopping on one of those tells the user nothing and
 * leaves a finished-looking form unsent (SmartRecruiters' Achieve form, 2026-12-30: `Step 1: 1 required field(s)
 * need you (✗): "(no label)"` while every box on the page was filled). The SITE is the judge instead: Next is
 * pressed and its own answer decides — its error stops the step (and names the box), a step that goes on was fine.
 * A box the site itself has flagged is never "blind": it really wants that one.
 */
export function blindField(f: Pick<PanelField, 'label' | 'kind' | 'options' | 'invalid'>): boolean {
  if (f.invalid) return false;
  if (!f.label || f.label === '(no label)' || !/[a-z0-9]/i.test(f.label)) return true;
  const choice = f.kind === 'single_choice' || f.kind === 'multi_choice';
  return choice && !f.options?.length;
}

export function openRequired<T extends FieldKeyed>(fields: T[], stepIds: Set<string>): T[] {
  return fields.filter((f) => stepIds.has(fieldKey(f)) && f.required && f.kind !== 'file' && (!f.answer || f.answer.status !== 'ok' || f.fill?.status === 'failed'));
}

/**
 * Of those, the ones the page (read again now: `now`) shows EMPTY or flagged by the site. A box showing a value is
 * fine, a box gone from the page does not count. The fresh value is kept on the panel entry.
 */
export function needYouNow<T extends FieldKeyed>(fields: T[], stepIds: Set<string>, now: Array<Pick<PanelField, 'frameId' | 'sig' | 'current' | 'invalid'>>): T[] {
  const byKey = new Map(now.map((f) => [fieldKey(f), f]));
  return openRequired(fields, stepIds).filter((f) => {
    const n = byKey.get(fieldKey(f));
    if (!n) return false;
    f.current = n.current;
    f.invalid = n.invalid;
    return !n.current || !!n.invalid;
  });
}

/**
 * Right before Submit: does the page still show what was filled? A tab Chrome reloaded or put to sleep while it
 * waited shows the form empty again (Afresh, 2026-12-07: Submit was pressed on an empty form, the site answered
 * "required" on every field). Lost = most of the answers we typed that are on this page (2 at least) are empty
 * now; when the page's fields cannot be matched to ours any more (read again after a reload), 2 or more empty
 * required boxes on a form that was ready.
 */
export function formLost(
  fields: FieldKeyed[],
  now: Array<Pick<PanelField, 'frameId' | 'sig' | 'current' | 'kind' | 'required'>>
): { lost: boolean; empty: number; of: number } {
  const TYPED = new Set<string>(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date']);
  const byKey = new Map(now.map((f) => [fieldKey(f), f]));
  const ours = fields.filter((f) => f.fill?.status === 'filled' && f.answer?.status === 'ok' && f.kind !== 'file');
  const seen = ours.map((f) => byKey.get(fieldKey(f))).filter((n): n is NonNullable<typeof n> => !!n);
  const typed = seen.filter((n) => TYPED.has(n.kind));
  const list = typed.length >= 2 ? typed : seen;
  if (list.length >= 2) {
    const empty = list.filter((n) => !(n.current ?? '').trim()).length;
    return { lost: empty >= 2 && empty / list.length >= 0.6, empty, of: list.length };
  }
  if (ours.length < 2 || seen.length) return { lost: false, empty: 0, of: seen.length };
  const req = now.filter((n) => n.required && n.kind !== 'file' && n.kind !== 'checkbox');
  const empty = req.filter((n) => !(n.current ?? '').trim()).length;
  return { lost: empty >= 2 && empty / Math.max(1, req.length) >= 0.6, empty, of: req.length };
}

/**
 * Required uploads of this step that we do not have (a photo ID, a transcript, a portfolio: no file of ours fits),
 * still empty on the page. `files` = this step's upload boxes; their panel entries say what happened.
 */
export function missingUploads<T extends Pick<PanelField, 'frameId' | 'sig' | 'kind' | 'required' | 'current' | 'fill' | 'attached' | 'label'>>(panel: T[], files: T[]): T[] {
  return files
    .map((f) => panel.find((x) => x.frameId === f.frameId && x.sig === f.sig) ?? f)
    .filter((f) => f.kind === 'file' && f.required && !(f.current ?? '').trim() && !f.attached && f.fill?.status === 'failed' && /do not have/i.test(f.fill.reason ?? ''));
}

/** The sentence of a long upload label that says what to upload ("… submission of a government issued photo ID."). */
export function uploadAsk(label: string): string {
  const l = label.replace(/\s+/g, ' ').trim();
  if (l.length <= 100) return l;
  const s = /[^.?!]*\b(upload|attach|photo id|identification|submission of|copy of)\b[^.?!]*[.?!]?/i.exec(l)?.[0]?.trim();
  return (s && s.length <= 200 ? s : l.slice(0, 100).trim() + '…');
}

/**
 * The frames of a tab that have no page script yet (see injectNewFrames). Only http(s) ones: a frame drawn from the
 * page itself (about:blank, srcdoc, an ad's data: frame) takes no script and holds no application form.
 */
export function framesToInject(all: Array<{ frameId: number; url: string }>, known: Iterable<number>): number[] {
  const have = new Set(known);
  return all.filter((f) => /^https?:/i.test(f.url) && !have.has(f.frameId)).map((f) => f.frameId);
}

export function dropUnknownLinks(ctx: Parameters<typeof knownLink>[0], text: string): string {
  const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b(?:github\.com|gitlab\.com|linkedin\.com|codepen\.io|behance\.net|dribbble\.com)\/[^\s<>"')\]]+/gi;
  let changed = false;
  const out = text.replace(URL_RE, (m) => {
    const url = m.replace(/[.,;:!?]+$/, '');
    if (knownLink(ctx, url)) return m;
    changed = true;
    return m.slice(url.length); // (keeps a full stop that ended the sentence)
  });
  if (!changed) return text;
  return out
    .replace(/[ \t]*:[ \t]*(?=[.,;]|\n|$)/g, '') // "Kiosk platform at Popshap: ." → "Kiosk platform at Popshap."
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]+([.,;])/g, '$1')
    .replace(/([.,;])\1+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[\s.,;:]+/, '')
    .trim();
}

/** How a full autofill run ended (Auto bid decides the tab's state from it). */
export interface FillOutcome {
  result: 'ready' | 'needs' | 'error' | 'stopped';
  message: string;
  /** Steps gone through (1 = single page). */
  steps: number;
  /** Error code when result = 'error' (Auto bid pauses the whole run for DeepSeek / Outlook / server problems). */
  code?: string;
  /**
   * The page itself is broken (the site's own upload failed: its page did not load fully): a reload fixes it.
   * Auto bid reloads the page and fills it again; the Apply tab says so.
   */
  reload?: string;
}

interface ApplyContext {
  job: { id: string; title: string; company: string; location: string | null; workModel: string | null; employmentType: string | null; salaryText: string | null; description: string; url: string; applyUrl: string | null };
  company: Record<string, unknown> | null;
  profile: { id: string; name: string; email: string; fields: Record<string, string> };
  /** `ready`: finished (the PDF is printed from the JSON when a form needs it). */
  resume: { id: string; json: unknown; ready: boolean } | null;
  coverLetter: string | null;
}

export class AutofillService {
  private links = new Map<number, TabLink>();
  private frames = new Map<number, Map<number, string>>();
  private states = new Map<number, AutofillState>();
  private aborts = new Map<number, AbortController>();
  /** Files Autofill page attached, by "<tabId>|<field id>" (for the preview). */
  private attachedFiles = new Map<string, { fileName: string; base64: string; mime: string }>();
  /** Per tab: uploads already put back once after the site dropped them (no endless re-uploading). */
  private reUploaded = new Map<number, Set<string>>();
  /** Files waiting for their preview tab, by one-time token. */
  private previews = new Map<string, { fileName: string; base64: string; mime: string }>();
  /** Resume PDFs printed from the JSON, by resume id (the newest few: a form can ask for the file on several pages). */
  private pdfCache = new Map<string, string>();
  private ctxCache = new Map<string, { at: number; data: ApplyContext }>();
  private memCache = new Map<string, { at: number; list: MemoryEntry[] }>();
  private debugged = new Set<number>();
  /** Tabs already marked Applied after the site's "thank you" page. */
  private submitted = new Set<number>();
  /** Tab -> until when a long step (reading, DeepSeek, filling, uploading) may run without logging (Auto bid's no-progress timer). */
  private busy = new Map<number, number>();
  private chat: ApplyChat;
  private loaded: Promise<void>;

  constructor(hub: AgentHub) {
    this.chat = new ApplyChat(hub);
    this.loaded = chrome.storage.session.get(LINKS_KEY).then((r) => {
      for (const [k, v] of Object.entries((r[LINKS_KEY] as Record<string, TabLink>) ?? {})) this.links.set(Number(k), v);
    });

    chrome.tabs.onUpdated.addListener((tabId, info) => {
      if (info.status === 'loading') this.frames.delete(tabId);
      if (info.status === 'complete') {
        void this.loaded.then(async () => {
          if (!this.links.has(tabId)) return;
          await this.inject(tabId).catch(() => undefined);
          void this.checkSubmitted(tabId);
        });
      } else if (info.url && this.links.has(tabId)) setTimeout(() => void this.checkSubmitted(tabId), 2500); // single-page sites
    });
    chrome.tabs.onCreated.addListener((tab) => {
      // apply forms often open in a new tab: it belongs to the same job
      void this.loaded.then(() => {
        const parent = tab.openerTabId !== undefined ? this.links.get(tab.openerTabId) : undefined;
        if (parent && tab.id !== undefined) void this.setLink(tab.id, parent);
      });
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      this.frames.delete(tabId);
      this.states.delete(tabId);
      this.debugged.delete(tabId);
      if (this.links.delete(tabId)) void this.saveLinks();
    });
    // tooltip checkbox: apply to open linked tabs at once (no page reload)
    let lastTooltip: boolean | null = null;
    onSettingsChanged((s) => {
      const on = s.autofill?.tooltip ?? true;
      if (on === lastTooltip) return;
      lastTooltip = on;
      void this.loaded.then(async () => {
        for (const tabId of this.links.keys()) {
          if (on && !this.frames.get(tabId)?.size) await this.inject(tabId).catch(() => undefined);
          else await this.broadcast(tabId, { type: 'af-frame-tooltip', enabled: on });
        }
      });
    });
    chrome.debugger.onDetach.addListener((src) => src.tabId !== undefined && this.debugged.delete(src.tabId));

    chrome.runtime.onMessage.addListener((msg: { type?: string }, sender, sendResponse) => {
      if (!msg?.type) return undefined;
      let p: Promise<unknown> | null = null;
      if (msg.type === 'af-preview-data' && sender.url?.startsWith(chrome.runtime.getURL('/preview.html'))) {
        const file = this.previews.get((msg as PreviewDataMessage).token);
        p = file ? Promise.resolve({ file }) : Promise.reject(new AppError('NOT_FOUND', 'This preview is gone: click the field in the panel again.'));
      } else if (msg.type === 'dash-resume-pdf' && sender.tab?.windowId !== undefined) {
        // the dashboard's PDF button (src/common/dashboard-bridge.ts): only from the server address in Settings
        const tab = sender.tab;
        p = getSettings().then((s) => {
          if (!sender.url || serverOrigin(s.serverUrl) !== new URL(sender.url).origin) throw new AppError('FORBIDDEN', 'This page is not your Resume Helper server (see the extension Settings).');
          return this.openResumePdf((msg as { resumeId: string }).resumeId, tab.windowId, tab.index + 1);
        });
      } else if (AF_PAGE_TYPES.has(msg.type) && sender.tab?.id !== undefined) p = this.onPage(msg as AutofillPageMessage, sender);
      else if (AF_PANEL_TYPES.has(msg.type) && !sender.tab) p = this.onPanel(msg as AutofillPanelMessage);
      if (!p) return undefined;
      p.then(
        (v) => sendResponse({ ok: true, ...((v as object) ?? {}) }),
        (e) => {
          const info = toErrorInfo(e);
          sendResponse({ ok: false, code: info.code, message: info.message });
        }
      );
      return true;
    });
  }

  // ---------------------------------------------------------------- links + injection

  private async saveLinks() {
    await chrome.storage.session.set({ [LINKS_KEY]: Object.fromEntries(this.links) });
  }

  private async setLink(tabId: number, link: TabLink | null) {
    await this.loaded;
    if (link) this.links.set(tabId, link);
    else this.links.delete(tabId);
    await this.saveLinks();
    const st = this.states.get(tabId);
    if (st) st.link = link;
  }

  private async inject(tabId: number) {
    const tab = await chrome.tabs.get(tabId);
    if (!/^https?:/i.test(tab.url ?? '')) throw new AppError('NOT_A_JOB_PAGE', 'Autofill works on web pages only (http/https).');
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [SCRIPT] });
    for (let i = 0; i < 20 && !this.frames.get(tabId)?.size; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 200)); // late iframes
    const s = await getSettings();
    await this.broadcast(tabId, { type: 'af-frame-tooltip', enabled: s.autofill.tooltip && this.links.has(tabId) });
  }

  private async ensureInjected(tabId: number) {
    if (!this.frames.get(tabId)?.size) await this.inject(tabId);
  }

  private frameIds(tabId: number): number[] {
    return [...(this.frames.get(tabId)?.keys() ?? [])].sort((a, b) => a - b);
  }

  private async toFrame<T = any>(tabId: number, frameId: number, msg: AutofillFrameMessage): Promise<T | null> {
    try {
      const r = (await chrome.tabs.sendMessage(tabId, msg, { frameId })) as ({ ok: boolean; message?: string } & T) | undefined;
      if (!r) return null;
      if (r.ok === false) throw new AppError('UNKNOWN', r.message);
      return r;
    } catch (e) {
      if (e instanceof AppError) throw e;
      this.frames.get(tabId)?.delete(frameId); // frame is gone
      return null;
    }
  }

  private async broadcast(tabId: number, msg: AutofillFrameMessage) {
    await Promise.all(this.frameIds(tabId).map((f) => this.toFrame(tabId, f, msg)));
  }

  // ---------------------------------------------------------------- data

  private async context(link: TabLink): Promise<ApplyContext> {
    const key = `${link.jobId}:${link.profileId}`;
    const c = this.ctxCache.get(key);
    if (c && Date.now() - c.at < 5 * 60_000) return c.data;
    const data = await apiCall<ApplyContext>(`/apply/context?jobId=${link.jobId}&profileId=${link.profileId}`);
    this.ctxCache.set(key, { at: Date.now(), data });
    return data;
  }

  private async memory(profileId: string, fresh = false): Promise<MemoryEntry[]> {
    const c = this.memCache.get(profileId);
    if (!fresh && c && Date.now() - c.at < 60_000) return c.list;
    const r = await apiCall<{ memory: MemoryEntry[] }>(`/apply/memory?profileId=${profileId}`);
    this.memCache.set(profileId, { at: Date.now(), list: r.memory });
    return r.memory;
  }

  private async learn(link: TabLink, items: Array<{ question: string; kind: FormField['kind']; answer: string }>) {
    const answers = items.filter((i) => i.answer.trim() && i.question.trim().length > 1 && i.kind !== 'file').slice(0, 200);
    if (!answers.length) return { saved: 0, skipped: 0 };
    const r = await apiCall<{ saved: number; skipped: number }>('/apply/memory', { body: { profileId: link.profileId, company: link.company, answers } });
    this.memCache.delete(link.profileId);
    return r;
  }

  private async recipesFor(url: string): Promise<{ list: RecipeData[]; raw: Array<{ key: string; version: number; data: RecipeData }> }> {
    const keys = recipeKeys(url);
    if (!keys.length) return { list: [], raw: [] };
    const r = await apiCall<{ recipes: Array<{ key: string; version: number; data: RecipeData }> }>(`/recipes?keys=${encodeURIComponent(keys.join(','))}`).catch(() => ({ recipes: [] }));
    // apply general (platform) first, then the site's own fixes
    return { list: [...r.recipes].reverse().map((x) => x.data), raw: r.recipes };
  }

  // ---------------------------------------------------------------- state for the panel

  private state(tabId: number, url = ''): AutofillState {
    let s = this.states.get(tabId);
    if (!s) {
      s = { tabId, url, link: this.links.get(tabId) ?? null, phase: 'idle', message: '', log: [], fields: [], updatedAt: Date.now() };
      this.states.set(tabId, s);
    }
    if (url) s.url = url;
    s.link = this.links.get(tabId) ?? null;
    return s;
  }

  private log(tabId: number, text: string, phase?: AutofillState['phase']) {
    const s = this.state(tabId);
    s.log = [...s.log.slice(-80), { at: Date.now(), text }];
    s.message = text;
    if (phase) s.phase = phase;
    s.updatedAt = Date.now();
  }

  private async activeTab(): Promise<chrome.tabs.Tab> {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const runnerish = tab?.url?.startsWith('https://chat.deepseek.com');
    const t = runnerish ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0] : tab;
    if (!t?.id) throw new AppError('TAB_CLOSED', 'No active tab.');
    return t;
  }

  // ---------------------------------------------------------------- reading

  /**
   * Read every frame. `skip` = "<frameId>|<sig>" keys of fields already answered in this run: their dropdowns are
   * not opened again (only the missing ones are read in full). `harvest: false` = no dropdown is opened at all.
   */
  private async scan(tabId: number, opts: { skip?: Set<string>; harvest?: boolean } = {}): Promise<PanelField[]> {
    await this.ensureInjected(tabId);
    const out: PanelField[] = [];
    for (const frameId of this.frameIds(tabId)) {
      const url = this.frames.get(tabId)?.get(frameId) ?? '';
      const { list } = await this.recipesFor(url);
      const skip = [...(opts.skip ?? [])].filter((k) => k.startsWith(`${frameId}|`)).map((k) => k.slice(String(frameId).length + 1));
      const r = await this.toFrame<{ fields: ScannedField[] }>(tabId, frameId, { type: 'af-frame-scan', recipes: list, skip, harvest: opts.harvest });
      for (const f of r?.fields ?? []) out.push({ ...f, frameId, localId: f.id, id: `${frameId}:${f.id}` });
    }
    return out;
  }

  // ---------------------------------------------------------------- answering

  /**
   * Work history / education entries from the resume made for this job -> profile -> answer memory -> DeepSeek (one
   * message for all the rest). `page`: every question of the page in page order (which entry a question belongs to
   * depends on the questions around it); the panel's list when not given.
   */
  private async answer(tabId: number, link: TabLink, fields: PanelField[], signal: AbortSignal, page?: PanelField[]): Promise<Map<string, FieldAnswer>> {
    const ctx = await this.context(link);
    const mem = await this.memory(link.profileId).catch(() => [] as MemoryEntry[]);
    const out = new Map<string, FieldAnswer>();
    let rest: PanelField[] = [];
    // a separate "Country code" field on the page = phone fields get the number only
    const all = this.state(tabId).fields.length ? this.state(tabId).fields : fields;
    const pageHasCode = all.some((f) => isCountryCodeLabel(f.label));
    // work history / education entries (Company name, Title, Start date month / year, Current role, School, Degree…):
    // from the resume made for THIS job, entry by entry. Never from the memory: the resume differs from job to job
    const hist = historyAnswers(page ?? all, fields, ctx.resume?.json);
    let fromResume = 0;
    let leftEmpty = 0;
    for (const f of fields) {
      if (f.kind === 'file') continue;
      // (or left empty on purpose: the end date of a current job, an entry the resume does not have: never guessed)
      const h = hist.answers.get(f.id);
      if (h) {
        out.set(f.id, h);
        if (h.status === 'ok') fromResume++;
        else leftEmpty++;
        continue;
      }
      const ruled = ruleAnswer(f, ctx, pageHasCode);
      // a place box INSIDE a work or education entry (City, State/Province, Country of that job or school) is
      // never the applicant's own address: all four jobs and the school got the profile's "Longwood" on Dayforce
      // (2026-12-30). The resume's own entry answers it above; with nothing there it goes to DeepSeek, which has
      // the employer and the school
      if (ruled?.status === 'ok' && ruled.source === 'profile' && hist.slots.has(f.id) && PLACE_MEANINGS.has(f.meaning ?? '')) {
        rest.push(f);
        continue;
      }
      if (ruled) {
        out.set(f.id, ruled);
        continue;
      }
      const m = hist.slots.has(f.id) ? null : findMemory(f.label, mem, link.company);
      if (m) {
        const a = answerFromMemory(f, m);
        if (a.status === 'ok') {
          out.set(f.id, cleanAnswer(f, { ...a, id: f.id }));
          continue;
        }
      }
      rest.push(f);
    }
    // the salary given (the reference extension's rule): its amount and why, once
    if (fields.some((f) => { const a = out.get(f.id); return a?.status === 'ok' && a.source === 'profile' && isSalaryQuestion(f.label); })) {
      const pay = salaryTarget(ctx.profile.fields, jobPayRange(ctx.job));
      if (pay) this.log(tabId, `Salary: ${salaryWords(pay)}, ${pay.why}.`);
    }
    if (fromResume || leftEmpty) {
      this.log(tabId, `Work history / education: ${fromResume} question(s) answered from the resume for this job${leftEmpty ? `, ${leftEmpty} left empty (see each field)` : ''}.`);
    }
    // THE SECURITY QUESTIONS of a new account (Dayforce asks for three before it makes one): a fixed question and
    // a fixed answer by position ("aaaa", "bbbb", "cccc"), never DeepSeek's — the account has to answer the same
    // questions the same way at the next sign-in, and only a fixed order does that.
    const secu = securityQuestions(rest);
    if (secu.size) {
      this.log(tabId, `${secu.size} security question(s) of the new account: a fixed question and answer each, so the same answers still work at the next sign-in.`);
      for (const [id, a] of secu) out.set(id, a);
      rest = rest.filter((f) => !secu.has(f.id));
    }
    // THE SAME QUESTION TWICE on one page (Jobvite shows the short form and the full application form in one
    // page, so "Gender", "Where did you hear about us?" and "Are you presently employed by …?" were each read
    // several times): it is asked ONCE and every copy gets that same answer. Each copy used to get an answer of
    // its own — Gender came back Male, Male, Female and "Decline to Self Identify", and eight copies of "Where
    // did you hear about us?" ticked eight different answers, so the site kept asking for the information and
    // "Next" did nothing (Xcelerate Solutions, 2026-12-30).
    const twins = new Map<string, string>();
    const asked1: PanelField[] = [];
    const seen = new Map<string, string>();
    for (const f of rest) {
      const key = `${f.kind}|${normText(f.label)}|${(f.options ?? []).map((o) => normText(o.t)).join('~')}`;
      const first = seen.get(key);
      if (first && normText(f.label).length >= 8) twins.set(f.id, first);
      else {
        seen.set(key, f.id);
        asked1.push(f);
      }
    }
    /** Every copy of a question gets the answer its first one got. */
    const spread = (m: Map<string, FieldAnswer>) => {
      for (const [copy, first] of twins) {
        const a = m.get(first);
        if (a) m.set(copy, { ...a, id: copy });
      }
      return m;
    };
    if (twins.size) this.log(tabId, `${twins.size} question(s) are on this page twice: each copy gets the same answer.`);
    rest = asked1;
    this.log(tabId, `${out.size - fromResume - leftEmpty} answered from the profile / saved answers, ${rest.length} for DeepSeek`);
    if (!rest.length) return spread(out);

    // short ids for DeepSeek: q1, q2…
    // (an entry's question says which entry of WORK HISTORY AND EDUCATION it is)
    // (and WHOSE entry it is: "School 1 of WORK HISTORY AND EDUCATION (Nanjing University)". A City or
    // State/Province box of an entry is the school's or the employer's own place — Nanjing, Jiangsu — and without
    // the name in the question there was nothing to go by, 2026-12-30)
    const entries = resumeHistory(ctx.resume?.json);
    const sectionOf = (f: PanelField) => {
      const s = hist.slots.get(f.id);
      if (!s) return f.section;
      const e = s.kind === 'work' ? entries.work[s.index] : entries.education[s.index];
      const name = (e && ('company' in e ? e.company : e.school)) || '';
      return `${f.section ? `${f.section}: ` : ''}${s.kind === 'work' ? 'Job' : 'School'} ${s.index + 1} of WORK HISTORY AND EDUCATION${name ? ` (${name})` : ''}`;
    };
    /** "Where Nanjing University is: its own city…" — the place of THAT school or employer, from its name. */
    const placeHint = (f: PanelField): string | undefined => {
      const s = hist.slots.get(f.id);
      if (!s || !(s.part === 'city' || s.part === 'state' || s.part === 'country' || s.part === 'location')) return f.hint;
      const e = s.kind === 'work' ? entries.work[s.index] : entries.education[s.index];
      const name = (e && ('company' in e ? e.company : e.school)) || '';
      if (!name) return f.hint;
      const what = s.part === 'country' ? 'country' : s.part === 'state' ? 'state / province / region' : s.part === 'city' ? 'city' : 'place';
      return `The real ${what} of ${name} (where it is), never my home address.${f.options?.length ? ' Choose the option that names it.' : ''}`;
    };
    const asked: FormField[] = rest.map(
      (f, i) => ({ ...f, id: `q${i + 1}`, sig: undefined, frameId: undefined, localId: undefined, section: sectionOf(f), hint: placeHint(f) }) as FormField
    );
    const back = new Map(asked.map((f, i) => [f.id, rest[i]!.id]));
    let reply: Record<string, unknown> | null | undefined;
    try {
      ({ reply } = await this.chat.ask({
        jobId: link.jobId,
        profileId: link.profileId,
        context: async () => buildApplyContext({ job: ctx.job, company: ctx.company as never, profile: ctx.profile, resume: ctx.resume?.json }),
        question: buildQuestionMessage(asked),
        signal,
        onStep: (t) => this.log(tabId, t, 'asking'),
        onNeedHuman: (k) => k && this.log(tabId, k === 'login' ? 'DeepSeek is logged out: log in in the DeepSeek apply tab (press "Show DeepSeek").' : 'DeepSeek shows a human check: solve it in the apply tab.')
      }));
    } catch (e) {
      // DeepSeek did not answer THIS one (it timed out, its tab broke): everything the profile and the saved
      // answers did answer is still filled, and only its questions are left for the person. Before this, one
      // timeout threw the whole fill away and the form stayed completely empty (3YOURMIND on BambooHR,
      // 2026-12-30: "No complete answer after 180 seconds" twice, 11 of 14 boxes answered from the profile,
      // nothing typed at all). A problem that would stop every job (logged out, a human check, no network,
      // the usage limit) still stops the run — see runProblem in bid/plan.ts.
      const info = toErrorInfo(e);
      if (info.code === 'ABORTED' || RUN_WIDE_CODES.has(info.code)) throw e;
      this.log(tabId, `DeepSeek could not answer (${info.message}): its ${rest.length} question(s) are left for you; everything from the profile is still filled.`, 'error');
      for (const f of rest) out.set(f.id, { id: f.id, status: 'none', reason: `DeepSeek could not answer this one (${info.message})` });
      return spread(out);
    }
    if (!reply) {
      this.log(tabId, 'DeepSeek did not return JSON: these fields are left for you.');
      for (const f of rest) out.set(f.id, { id: f.id, status: 'none', reason: 'DeepSeek gave no usable answer.' });
      return spread(out);
    }
    let checked = checkAnswers(asked, reply);
    const bad = checked.filter((a) => a.status === 'invalid');
    if (bad.length) {
      this.log(tabId, `${bad.length} answer(s) were not valid options: asking again for those`);
      const again = await this.chat
        .ask({
          jobId: link.jobId,
          profileId: link.profileId,
          context: async () => '',
          question:
            `These answers were not valid. Answer again ONLY for these ids, using option keys from the list:\n` +
            bad.map((b) => `${b.id}: ${b.status === 'invalid' ? b.reason : ''}`).join('\n') +
            `\nReply only with JSON {"<id>": answer}.`,
          signal,
          onStep: (t) => this.log(tabId, t, 'asking')
        })
        .catch(() => ({ reply: null }));
      if (again.reply) {
        const fixed = checkAnswers(asked.filter((f) => bad.some((b) => b.id === f.id)), again.reply);
        checked = checked.map((a) => fixed.find((x) => x.id === a.id) ?? a);
      }
    }
    // never leave a field empty: ask once more for every question without an answer
    // (a link that is not in the profile / resume stays empty: no made-up URLs)
    const missing = checked.filter((a) => {
      const f = asked.find((x) => x.id === a.id)!;
      return a.status !== 'ok' && !isLinkQuestion(f) && !isGpaQuestion(f.label);
    });
    if (missing.length && !signal.aborted) {
      this.log(tabId, `${missing.length} question(s) without an answer: asking DeepSeek to answer them all`, 'asking');
      const again = await this.chat
        .ask({
          jobId: link.jobId,
          profileId: link.profileId,
          context: async () => '',
          question:
            `You did not answer these questions. Answer EVERY one now — never null, "None" or "not sure". ` +
            `For choices use one of the option keys (the closest one); for text write the answer a strong qualified candidate would give, consistent with my resume.\n` +
            JSON.stringify(fieldsForPrompt(asked.filter((f) => missing.some((m) => m.id === f.id)))) +
            `\nReply only with JSON {"<id>": answer}.`,
          signal,
          onStep: (t) => this.log(tabId, t, 'asking')
        })
        .catch(() => ({ reply: null }));
      if (again.reply) {
        const fixed = checkAnswers(asked.filter((f) => missing.some((m) => m.id === f.id)), again.reply);
        checked = checked.map((a) => fixed.find((x) => x.id === a.id && x.status === 'ok') ?? a);
      }
    }
    for (const a of checked) {
      let ans = a;
      const f = asked.find((x) => x.id === a.id)!;
      // a link DeepSeek "answered" must really be in the profile or the resume (no made-up profile URLs)
      if (ans.status === 'ok' && isLinkQuestion(f) && ans.text && !knownLink(ctx, ans.text)) {
        ans = { id: a.id, status: 'none', reason: 'x' };
      }
      // a web address inside a written answer ("Kiosk platform: https://www.github.com/brian") must be real too: one
      // that is not in the profile or the resume is taken out
      else if (ans.status === 'ok' && ans.text && !isLinkQuestion(f) && !f.options?.length) {
        const text = dropUnknownLinks(ctx, ans.text);
        if (text !== ans.text) {
          this.log(tabId, `"${f.label.slice(0, 60)}": a web address that is not in your profile or resume was taken out of the answer.`);
          ans = text ? { ...ans, text } : { id: a.id, status: 'none', reason: 'The answer was only a web address that is not in your profile or resume: answer it here.' };
        }
      }
      // a required link that is in neither the profile nor the resume: never made up — you add it once to the profile
      if (ans.status !== 'ok' && isLinkQuestion(f)) {
        ans = f.required
          ? { id: a.id, status: 'none', reason: 'Required link not in the profile or resume: add it on the dashboard profile page (Links), or type it here.' }
          : { id: a.id, status: 'none', reason: 'Optional link, not in your profile or resume: left empty.', optional: true };
      }
      // a required GPA that is in neither the resume nor the profile: never made up
      else if (ans.status !== 'ok' && isGpaQuestion(f.label)) {
        ans = { id: a.id, status: 'none', reason: 'Required GPA is not in your resume or profile: type it here.' };
      }
      // "If you have no familial relationships please write 'n/a'" and DeepSeek gave nothing usable: the question's own words
      else if (ans.status !== 'ok' && TEXT_KINDS.has(f.kind) && notApplicableWord(f.label)) {
        ans = { id: a.id, status: 'ok', text: notApplicableWord(f.label)!, source: 'ai' };
      }
      // last resort for a voluntary / choice question: the "decline / prefer not to say" option
      else if (ans.status !== 'ok' && f.options?.length && (f.kind === 'single_choice' || f.kind === 'search_choice')) {
        const k = matchOption('decline', f.options);
        if (k) ans = { id: a.id, status: 'ok', pick: [k], source: 'ai' };
        // a required "How did you hear about us?" is never left empty: its first option (deeper levels are chosen
        // when it is filled)
        else if (f.required && isSourceQuestion(f.label)) ans = { id: a.id, status: 'ok', pick: [f.options[0]!.k], source: 'ai' };
      }
      out.set(back.get(a.id)!, cleanAnswer(f, { ...ans, id: back.get(a.id)! }));
    }
    return spread(out);
  }

  // ---------------------------------------------------------------- full autofill

  private async fillPage(tabId: number, opts: { allSteps?: boolean } = {}): Promise<FillOutcome> {
    await this.loaded;
    const link = this.links.get(tabId);
    if (!link) throw new AppError('VALIDATION', 'Link this tab to a Todo job first (choose the job above).');
    let outcome: FillOutcome = { result: 'needs', message: '', steps: 0 };
    this.aborts.get(tabId)?.abort();
    const abort = new AbortController();
    this.aborts.set(tabId, abort);
    const st = this.state(tabId);
    st.fields = [];
    st.log = [];
    const handled = new Set<string>();
    const attachedSigs = new Set<string>();
    /** Questions the site itself flagged after Next ("This field is required"): answered as required. */
    const forced = new Set<string>();
    const s = await getSettings();
    const autoSteps = opts.allSteps || s.autofill.autoSteps;
    let lastStep = false;
    let stopNote = '';
    /** The site's own upload failed (its page did not load fully): a reload is the fix. */
    let uploadBroke: string | null = null;
    try {
      let step = 1;
      let errorRetried = false;
      /** Save and Continue pressed again after Workday's passing "draft application" message. */
      let draftRetries = 0;
      let uploadPass = false;
      /** Fields answered on this step (kept when the step runs again after an upload or the site's errors). */
      let stepIds = new Set<string>();
      /** Fields whose failed fill was already tried a second time (once per field per step). */
      let retried = new Set<string>();
      /** Next already pressed once on this step although boxes we cannot name were still empty (see blindField). */
      let blindPressed = false;
      /** "<frameId>|resume" / "|cover": attached on this step (a box drawn again never gets a second copy). */
      let attachedKinds = new Set<string>();
      /** Uploads already put back once because the site had dropped them (never an endless round of re-uploads). */
      const reUploaded = new Set<string>();
      // "Start Your Application: Autofill with Resume / Apply Manually / Use My Last Application" (Workday): Autofill with Resume
      await this.chooseManual(tabId);
      while (step <= MAX_STEPS) {
        outcome.steps = step;
        const stepFiles = new Map<string, PanelField>();
        if (step > 1) this.log(tabId, `Step ${step}`, 'reading');
        await this.fillRounds(tabId, link, st, { handled, forced, stepIds, stepFiles, attachedSigs, attachedKinds, signal: abort.signal, trusted: s.autofill.trusted });

        // ---- uploads of this step, after its fields: the resume, and the cover letter when it is required
        if (stepFiles.size) {
          const before = this.shownValues(st);
          this.log(tabId, 'Attaching resume / cover letter…', 'filling');
          const broke = await this.whileBusy(tabId, 8 * 60_000, () => this.autoAttach(tabId, link, [...stepFiles.values()], st, abort.signal, attachedKinds, forced));
          stepFiles.forEach((_, k) => attachedSigs.add(k));
          if (broke) {
            uploadBroke = broke;
            stopNote = `The site's own upload failed (it says: "${broke.slice(0, 140)}"): its page did not load fully.`;
            this.log(tabId, `${stopNote} Reload the page, then press Autofill page again.`);
            break;
          }
          // the site may read the resume (Rippling, Lever, Workday) and fill or EMPTY fields with what it found, also
          // many seconds later: watched for a while, every changed field is put back, new questions are answered
          const extra = await this.whileBusy(tabId, 3 * 60_000, () => this.watchAfterUpload(tabId, before, handled, s.autofill.trusted, attachedSigs));
          await this.recheckUploads(tabId, st);
          if (extra && !uploadPass) {
            uploadPass = true;
            this.log(tabId, `${extra} new question(s) showed up after the upload: answering them.`);
            continue; // the same step again (files are not attached twice)
          }
        }
        // ---- next step (multi-step forms like Workday): only when nothing required is left for the human
        if (!autoSteps) {
          stopNote = 'Going through steps is switched off.';
          break;
        }
        // last look at this page before going on: a value the site emptied meanwhile is put back
        await this.whileBusy(tabId, 2 * 60_000, () => this.afterUpload(tabId, this.shownValues(st), handled, s.autofill.trusted, attachedSigs)).catch(() => 0);
        // a required "How did you hear about us?" still empty (Workday's list with levels did not take the answer, or
        // there was none): a choice is made now (the answer, else the first option at each level), never left empty
        await this.whileBusy(tabId, 2 * 60_000, () => this.sourcePick(tabId, st, s.autofill.trusted)).catch(() => undefined);
        // a required box the site did not take ("Could not choose the option."): filled again on a box read again
        await this.whileBusy(tabId, 3 * 60_000, () => this.retryFailed(tabId, st, stepIds, s.autofill.trusted, retried)).catch(() => undefined);
        // a required Yes / No box still empty (nothing in the profile, no saved answer, DeepSeek left it out of its
        // reply): the usual answer is chosen now, so one box never stops the whole application
        await this.whileBusy(tabId, 2 * 60_000, () => this.safePick(tabId, st, stepIds, s.autofill.trusted)).catch(() => undefined);
        const needList = await this.whileBusy(tabId, 60_000, () => this.stillNeeded(tabId, st, stepIds)).catch(() => [] as PanelField[]);
        const needHere = needList.length;
        if (needHere) {
          // boxes we cannot even name, or lists the site never let us read: the site decides, not us — Next is
          // pressed once and its own answer stops the step or takes it on (the user, 2026-12-30: "when we click
          // the next button it should go in to next form exactly")
          if (!blindPressed && needList.every((f) => blindField(f))) {
            blindPressed = true;
            this.log(tabId, `${needHere} required box(es) we could not fill or even name (${needList.map((f) => `"${f.label.slice(0, 60)}"`).join(', ')}): pressing Next and letting the site say whether it really wants them.`);
          } else {
            const gaps = await this.profileGaps(link, needList);
            stopNote = `Step ${step}: ${needHere} required field(s) need you (✗): ${needList.map((f) => `"${f.label.slice(0, 60)}"`).join(', ')}.${gaps}`;
            this.log(tabId, `${stopNote} Fill them, then press Autofill page again to go on.`);
            break;
          }
        }
        // a required upload we do not have (a government photo ID, a transcript: Evolent 2026-12-07): the site does not
        // go on without it (its long error line was not read: "Clicked Save and Continue but the page did not change")
        const noFile = missingUploads(st.fields, [...stepFiles.values()]);
        if (noFile.length) {
          stopNote = `Step ${step}: the site requires an upload we do not have: ${noFile.map((f) => `"${uploadAsk(f.label)}"`).join(', ')}. Attach it by hand, then press Autofill page again to go on.`;
          this.log(tabId, stopNote);
          break;
        }
        // the files are still on the page (a site can drop one it took: Dayforce's resume box was empty again with
        // "'Resume' is required." under it): attached once more before the step is sent
        if (await this.whileBusy(tabId, 8 * 60_000, () => this.keepUploads(tabId, link, st, { handled, attachedSigs, attachedKinds, signal: abort.signal, tried: reUploaded })).catch(() => false)) {
          continue; // the page is read again: the new box and whatever the upload changed
        }
        // up to 1.5 min for a greyed-out Workday button before the click, 1.5 min for the next step to be drawn after it
        let nx = await this.whileBusy(tabId, 5 * 60_000, () => this.nextStep(tabId));
        if (!nx.clicked && nx.busy) {
          // Workday still saving / drawing: once more (3 min in all), never "no button" while its button is there
          this.log(
            tabId,
            nx.greyed
              ? `Step ${step}: "${nx.greyed}" is still greyed out (the site waits for an upload or its own check). Waiting…`
              : `Step ${step}: Workday's "Save and Continue" is still greyed out (it is saving or loading). Waiting…`
          );
          nx = await this.whileBusy(tabId, 5 * 60_000, () => this.nextStep(tabId));
        }
        if (!nx.clicked) {
          // the last page only when its Submit button is really there
          if (nx.submit) {
            lastStep = true;
            this.log(tabId, 'Last page: the Submit button is on this page. Review the form and press Submit yourself.');
          } else if (nx.busy) {
            stopNote = nx.greyed
              ? `Step ${step}: "${nx.greyed}" stayed greyed out for 3 min (the site still waits for something: an upload that did not finish, or an answer it wants). Check the page.`
              : `Step ${step}: Workday's "Save and Continue" stayed greyed out for 3 min (the site did not finish saving or loading). Check the page.`;
            this.log(tabId, stopNote);
          } else {
            stopNote = `Step ${step}: no "Next" or "Submit" button found. Check the page.`;
            this.log(tabId, stopNote);
          }
          break;
        }
        if (nx.errors) {
          // Workday "You already have a draft application for this job … delete 1 of the draft job applications": a
          // passing state while it saves the new draft (SEH and McGough, 2026-12-07, went on at the next try): a few
          // seconds, then Save and Continue again (twice at most)
          if (DRAFT_RE.test(nx.errors) && draftRetries < 2) {
            draftRetries++;
            this.log(tabId, `Workday says a draft application for this job is there already: waiting a moment, then "${nx.label || 'Save and Continue'}" again (${draftRetries} of 2)…`);
            await new Promise((r) => setTimeout(r, 8000));
            continue;
          }
          // the site says what is missing or wrong: answer those fields (as required), then Next once more
          if (!errorRetried) {
            errorRetried = true;
            const flagged = await this.whileBusy(tabId, 3 * 60_000, () => this.flagErrors(tabId, handled, forced));
            if (flagged) {
              this.log(tabId, `The site says: ${nx.errors}. Answering the ${flagged} field(s) it points to, then Next again.`);
              continue;
            }
          }
          stopNote = `The site shows a problem on step ${step}: ${nx.errors}`;
          this.log(tabId, stopNote);
          break;
        }
        if (!nx.moved) {
          stopNote = `Clicked "${nx.label}" but the page did not change.`;
          this.log(tabId, `${stopNote} Check the page.`);
          break;
        }
        this.log(tabId, `Clicked "${nx.label}" → next step`);
        step++;
        errorRetried = false;
        blindPressed = false;
        uploadPass = false;
        stepIds = new Set<string>();
        retried = new Set<string>();
        attachedKinds = new Set<string>();
      }
      // only required fields can need you (an optional one that could not be filled is left empty)
      await this.recheckUploads(tabId, st, 90_000).catch(() => undefined);
      const { done, check, need } = finalCount(st.fields);
      this.log(tabId, `Done: ${done} filled ✓, ${check} to check ✎, ${need} need you ✗. Nothing was submitted.`, 'done');
      if (lastStep && !need && !uploadBroke) outcome = { ...outcome, result: 'ready', message: `Ready to submit: ${done} filled, ${check} to check.` };
      else outcome = { ...outcome, result: 'needs', message: stopNote || (need ? `${need} field(s) need you (✗).` : `Stopped after ${MAX_STEPS} steps.`), reload: uploadBroke ? stopNote : undefined };
    } catch (e) {
      const info = toErrorInfo(e);
      this.log(tabId, info.code === 'ABORTED' ? 'Stopped.' : `Error: ${info.message}`, 'error');
      outcome = { ...outcome, result: info.code === 'ABORTED' ? 'stopped' : 'error', message: info.message, code: info.code };
    } finally {
      this.aborts.delete(tabId);
      await this.detach(tabId);
    }
    return outcome;
  }

  /** Read → answer → fill, in rounds (follow-up questions show up after answers). */
  private async fillRounds(
    tabId: number,
    link: TabLink,
    st: AutofillState,
    o: { handled: Set<string>; forced: Set<string>; stepIds: Set<string>; stepFiles: Map<string, PanelField>; attachedSigs: Set<string>; attachedKinds: Set<string>; signal: AbortSignal; trusted: boolean }
  ) {
    const key = (f: { frameId: number; sig: string }) => `${f.frameId}|${f.sig}`;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      if (o.signal.aborted) throw new AppError('ABORTED');
      this.log(tabId, round === 1 ? 'Reading the page (opening each dropdown to read its options)…' : `Round ${round}: looking for new follow-up questions…`, 'reading');
      // fields answered earlier in this run are not opened again: only the missing ones are read in full
      const skip = new Set([...o.handled].filter((k) => !o.forced.has(k)));
      const fields = await this.whileBusy(tabId, 3 * 60_000, () => this.scan(tabId, { skip }));
      for (const f of fields) if (o.forced.has(key(f))) f.required = true;
      // keep the panel list: update existing, add new (a dropdown not opened again keeps the options read before)
      for (const f of fields) {
        const old = st.fields.find((x) => x.sig === f.sig && x.frameId === f.frameId);
        if (old) Object.assign(old, { ...f, options: f.options?.length ? f.options : old.options, kind: f.options?.length ? f.kind : old.kind, answer: old.answer, fill: old.fill });
        else st.fields.push(f);
      }
      // a field the site drew again (Greenhouse's Education block after an answer: "school0" became "school1", a new
      // place on the page): its old entry is gone from the page and is replaced, not kept as a second row (its old
      // "filled" / "failed" state belonged to a box that no longer exists). Its answer is used again (DeepSeek is
      // not asked twice).
      const reused = new Map<string, FieldAnswer>();
      for (const f of fields) {
        if (f.kind === 'file') continue;
        const mine = st.fields.find((x) => x.sig === f.sig && x.frameId === f.frameId);
        const stale = st.fields.find(
          (x) => x !== mine && x.frameId === f.frameId && x.label === f.label && x.kind !== 'file' && o.stepIds.has(key(x)) && !fields.some((y) => y.frameId === x.frameId && y.sig === x.sig)
        );
        if (!mine || !stale) continue;
        if (stale.answer?.status === 'ok' && !(stale.answer.pick?.length && !sameOptions(stale.options, f.options))) reused.set(f.id, { ...stale.answer, id: f.id });
        st.fields.splice(st.fields.indexOf(stale), 1);
      }
      // (an empty upload the site now flags as missing, e.g. a cover letter it requires without a "*": once more)
      for (const f of fields) if (f.kind === 'file' && (!o.attachedSigs.has(key(f)) || (!f.current && (f.invalid || o.forced.has(key(f)))))) o.stepFiles.set(key(f), f);
      // THE RESUME FIRST: a page (or a dialog over it) that says it fills the application from the resume —
      // Paylocity's "Apply with resume: Upload your resume and we'll automatically fill out your application"
      // stands over its own form and nothing can be typed until it is gone (2026-12-30). The resume goes in before
      // the questions are even read; the site then fills much of the form itself and the rest is read again.
      const first = fields.find((f) => f.kind === 'file' && !f.current && !o.attachedSigs.has(key(f)) && resumeFirstBox(f));
      if (first && round < MAX_ROUNDS) {
        this.log(tabId, `${first.label}: this page fills the application from the resume, so the resume goes in first…`, 'filling');
        o.attachedSigs.add(key(first));
        o.stepFiles.delete(key(first));
        await this.autoAttach(tabId, link, [first], st, o.signal, o.attachedKinds).catch((e) => this.log(tabId, `The resume could not be attached first: ${toErrorInfo(e).message}`));
        await this.waitUploads(tabId).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 2500)); // the site reads it and fills the form
        continue;
      }
      // "Add Resume" / "Select Cover Letter" menus next to an upload box open the upload: not questions
      const frameHasUpload = new Set(fields.filter((f) => f.kind === 'file').map((f) => f.frameId));
      for (const f of fields) {
        if (!frameHasUpload.has(f.frameId) || !isUploadButton(f)) continue;
        o.handled.add(key(f));
        const pf = st.fields.find((x) => x.sig === f.sig && x.frameId === f.frameId);
        if (pf && !pf.fill) pf.fill = { id: f.localId, status: 'skipped', reason: 'A button that opens the upload: the file goes into the upload box.' };
      }
      // empty ones, the ones the site flagged after Next / Submit, and the ones it marks wrong (filled, but the site
      // did not take it: a location typed without its suggestion picked). Never a multi-select again (a 2nd pick).
      const marked = (f: PanelField) => !!f.invalid && f.kind !== 'multi_choice' && f.kind !== 'checkbox';
      // a contact box the site filled itself with something that is not the profile's (Workday reads the resume and
      // typed Postal Code "62443" for a Longwood, FL address): put right with the profile's value
      const profile = fields.some((f) => f.current && (f.meaning || isCountryCodeLabel(f.label))) ? (await this.context(link).catch(() => null))?.profile : undefined;
      const wrongFact = (f: PanelField) => !!profile && factDiffers(f, profile);
      // a work history / education box that shows something else than the resume made for this job (the site filled
      // it from the resume and read it wrong, or an earlier run typed a wrong year): put right with the resume's
      const shownNow = fields.filter((f) => f.current && f.kind !== 'file' && !o.handled.has(key(f)));
      const resumeJson = shownNow.length ? (await this.context(link).catch(() => null))?.resume?.json : undefined;
      const fromResume = resumeJson ? historyAnswers(fields, shownNow, resumeJson) : null;
      const wrongEntry = (f: PanelField) => !!f.current && !!fromResume && !showsAnswer(f, fromResume.answers.get(f.id), fromResume.guessed.has(f.id));
      const todo = fields.filter((f) => !o.handled.has(key(f)) && f.kind !== 'file' && (!f.current || o.forced.has(key(f)) || marked(f) || wrongFact(f) || wrongEntry(f)));
      for (const f of todo) {
        if (f.current && wrongFact(f)) this.log(tabId, `${f.label}: the site put "${f.current.slice(0, 60)}" there itself, which is not the profile's: replaced with the profile's.`);
        else if (wrongEntry(f)) this.log(tabId, `${f.label}: the page shows "${f.current!.slice(0, 60)}", which is not what the resume for this job says: replaced with the resume's.`);
      }
      fields.forEach((f) => o.handled.add(key(f)));
      todo.forEach((f) => o.stepIds.add(key(f)));
      if (!todo.length) {
        this.log(tabId, round === 1 ? 'No empty fields found. (Already filled? Or press "Train" if fields are missing.)' : 'No new questions.');
        break;
      }
      // the form REQUIRES a cover letter (upload or text box) and there is none yet: write it first
      const wantsCover = fields.some(
        (f) => (f.required || f.invalid || o.forced.has(key(f))) && !f.current && (f.kind === 'file' ? uploadPurpose(f) === 'cover' : (f.kind === 'textarea' || f.kind === 'text') && /cover letter/i.test(f.label))
      );
      if (wantsCover && !(await this.context(link)).coverLetter) {
        await this.whileBusy(tabId, 6 * 60_000, () => this.writeCover(tabId, link, o.signal)).catch((e) => this.log(tabId, `Cover letter: ${toErrorInfo(e).message}`));
      }
      this.log(tabId, `${todo.length} empty field(s) to answer`, 'asking');
      const ask = todo.filter((f) => !reused.has(f.id));
      const answers = ask.length ? await this.whileBusy(tabId, 9 * 60_000, () => this.answer(tabId, link, ask, o.signal, fields)) : new Map<string, FieldAnswer>();
      for (const [id, a] of reused) if (todo.some((f) => f.id === id)) answers.set(id, a);
      if (reused.size) this.log(tabId, `${reused.size} field(s) the site drew again: filled again with the same answers.`);
      // an option KEY ("o2") as the text of a box with no options read is no answer: never typed (the box is read
      // again without typing afterwards, see rescueLists)
      for (const f of todo) {
        const a = answers.get(f.id);
        if (a?.status === 'ok' && !f.options?.length && !a.pick?.length && /^o\d{1,3}$/i.test((a.text ?? '').trim())) {
          answers.set(f.id, { id: f.id, status: 'none', reason: `DeepSeek answered with an option code ("${a.text}") but no options were read: the list is read again.` });
        }
      }
      for (const f of todo) {
        const pf = st.fields.find((x) => x.id === f.id && x.sig === f.sig);
        if (pf) pf.answer = answers.get(f.id) ?? { id: f.id, status: 'none', reason: 'No answer.' };
      }
      // fill frame by frame
      this.log(tabId, 'Filling…', 'filling');
      for (const frameId of [...new Set(todo.map((f) => f.frameId))]) {
        const list: FillAnswer[] = [];
        const marks: Array<{ id: string; status: 'none' }> = [];
        for (const f of todo.filter((x) => x.frameId === frameId)) {
          const a = answers.get(f.id);
          if (a?.status === 'ok') list.push(fillAnswer(f, a));
          // (an optional box left empty on purpose, "Phone Extension", gets no red outline: red = needs you)
          else if (!a?.optional && f.required) marks.push({ id: f.localId, status: 'none' });
        }
        if (list.length) {
          // (6 min for all the fields of a frame: Workday's long lists over a slow connection took over 4, Fresenius 2026-12-07)
          const r = await this.whileBusy(tabId, 6 * 60_000, () => this.toFrame<{ results: FillResult[] }>(tabId, frameId, { type: 'af-frame-fill', answers: list, trusted: o.trusted }));
          for (const res of r?.results ?? []) {
            // (by the field itself: an older entry of the panel list may carry the same id from an earlier read)
            const t = todo.find((x) => x.frameId === frameId && x.localId === res.id);
            const pf = t && st.fields.find((x) => x.frameId === frameId && x.sig === t.sig);
            if (pf) pf.fill = res;
          }
        }
        if (marks.length) await this.toFrame(tabId, frameId, { type: 'af-frame-mark', marks });
        await this.whileBusy(tabId, 4 * 60_000, () => this.rescueLists(tabId, link, st, frameId, todo, o.signal, o.trusted)).catch(() => undefined);
      }
    }
  }

  /**
   * "Type to search" boxes (no options read) where typing the answer found nothing, or that were not answered at
   * all: opened again WITHOUT typing. A plain list whose options were not read the first time (Greenhouse Conga
   * "Are you related to anyone who works at Conga?": DeepSeek answered "o2", typed, no suggestion) gets its options
   * now, DeepSeek answers it again with them, and it is filled.
   */
  private async rescueLists(tabId: number, link: TabLink, st: AutofillState, frameId: number, todo: PanelField[], signal: AbortSignal, trusted: boolean) {
    const stuck = st.fields.filter(
      (f) =>
        f.frameId === frameId &&
        f.kind === 'search_choice' &&
        !f.options?.length &&
        todo.some((t) => t.id === f.id && t.sig === f.sig) &&
        (f.fill?.status === 'failed' || (!f.fill && f.answer?.status !== 'ok'))
    );
    if (!stuck.length) return;
    const r = await this.toFrame<{ fields: Array<{ id: string; kind: FormField['kind']; options: Array<{ k: string; t: string }> }> }>(tabId, frameId, {
      type: 'af-frame-options',
      ids: stuck.map((f) => f.localId)
    }).catch(() => null);
    const found = (r?.fields ?? []).map((x) => ({ x, pf: stuck.find((f) => f.localId === x.id) })).filter((y) => !!y.pf);
    if (!found.length) return;
    for (const { x, pf } of found) Object.assign(pf!, { kind: x.kind, options: x.options });
    this.log(tabId, `${found.length} list(s) read again without typing (${found.map((y) => `"${y.pf!.label.slice(0, 50)}"`).join(', ')}): answering with their options…`, 'asking');
    const again = found.map((y) => y.pf!);
    const answers = await this.answer(tabId, link, again, signal);
    const list: FillAnswer[] = [];
    for (const f of again) {
      const a = answers.get(f.id);
      f.answer = a ?? { id: f.id, status: 'none', reason: 'No answer.' };
      if (a?.status === 'ok') list.push(fillAnswer(f, a));
    }
    if (!list.length) return;
    const res = await this.toFrame<{ results: FillResult[] }>(tabId, frameId, { type: 'af-frame-fill', answers: list, trusted });
    for (const x of res?.results ?? []) {
      const pf = again.find((f) => f.localId === x.id);
      if (pf) pf.fill = x;
    }
  }

  /**
   * A "how do you want to apply?" window before the form (Workday: Autofill with Resume / Apply Manually / Use My
   * Last Application): Apply Manually is clicked, then the form is waited for.
   */
  private async chooseManual(tabId: number): Promise<void> {
    await this.ensureInjected(tabId).catch(() => undefined);
    for (const frameId of this.frameIds(tabId)) {
      const r = await this.toFrame<{ info: { kind: string; label?: string } }>(tabId, frameId, { type: 'af-frame-page' }).catch(() => null);
      if (r?.info.kind !== 'choose_method') continue;
      this.log(tabId, `The site asks how to apply: clicking "${r.info.label ?? 'Apply Manually'}".`, 'reading');
      const a = await this.toFrame(tabId, frameId, { type: 'af-frame-act', action: { act: 'manual' } }).catch(() => null);
      if (a === null) this.frames.delete(tabId); // the page navigated
      for (let i = 0; i < 40; i++) {
        await new Promise((res) => setTimeout(res, 500));
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab || tab.status === 'complete') break;
      }
      await new Promise((res) => setTimeout(res, 1500));
      await this.ensureInjected(tabId);
      return;
    }
  }

  /**
   * Required fields of this step that really need you before Next: our answer is missing / not usable (or the fill
   * failed), AND the page, read again now, shows the box empty or flagged by the site. A required box that shows a
   * value (Workday filled it from the resume, or a box drawn again in a new place) is fine: counting it stopped
   * ServiceTitan at "Step 2: 1 required field(s) need you" while the panel and the page showed every box filled.
   * A box no longer on the page does not count either. What is read now is kept on the panel list.
   */
  private async stillNeeded(tabId: number, st: AutofillState, stepIds: Set<string>): Promise<PanelField[]> {
    const open = openRequired(st.fields, stepIds);
    if (!open.length) return [];
    const now = await this.scan(tabId, { harvest: false });
    const need = needYouNow(st.fields, stepIds, now);
    // the open ones that do NOT need you: the box shows a value now, or it left the page (Workday removes a question
    // its own answers made pointless, and redraws whole blocks). The step goes on without them, so they are settled
    // here — a box still counted as empty at the very end said "1 need you" on an application that was complete
    // (Sourcewell, 2026-12-29: "Have you ever failed to be rehired…" was gone when the fill was tried again).
    const onPage = new Set(now.map((f) => `${f.frameId}|${f.sig}`));
    for (const f of open) {
      if (need.includes(f)) continue;
      const here = onPage.has(`${f.frameId}|${f.sig}`);
      f.gone = !here;
      if (here) {
        if (f.current) f.fill = { id: f.localId, status: 'filled', value: f.current };
      } else {
        f.fill = { id: f.localId, status: 'skipped', reason: 'This box is not on the page any more (the site redrew or removed it).' };
      }
    }
    return need;
  }

  /** Required source lists ("How did you hear about us?") still empty on this page: chosen now in every frame. */
  private async sourcePick(tabId: number, st: AutofillState, trusted: boolean): Promise<void> {
    const open = st.fields.filter((f) => f.required && isSourceQuestion(f.label) && (f.fill?.status !== 'filled' || f.answer?.status !== 'ok'));
    if (!open.length) return;
    for (const frameId of [...new Set(open.map((f) => f.frameId))]) {
      const r = await this.toFrame<{ picked: Array<{ label: string; value: string }> }>(tabId, frameId, { type: 'af-frame-source-pick', trusted }).catch(() => null);
      for (const p of r?.picked ?? []) {
        const pf = open.find((f) => f.frameId === frameId && f.label === p.label);
        if (pf) {
          pf.answer = { id: pf.id, status: 'ok', text: p.value, source: 'ai' };
          pf.fill = { id: pf.localId, status: 'filled', value: p.value };
        }
        this.log(tabId, `${p.label}: nothing was chosen, so "${p.value}" was picked (a required list).`);
      }
    }
  }

  /**
   * A required box whose fill FAILED, with an answer of ours that is fine ("Could not choose the option."): filled
   * once more, on a box read again from the page. Workday redraws a question block (after its own resume reading,
   * or while a long list closes), and the click then went to an element that was already replaced — Sourcewell's
   * "Sourcewell is not hiring in the following states: …" stayed at "Select One" that way (2026-12-29).
   * Once per field per step; what still fails stays "need you".
   */
  private async retryFailed(tabId: number, st: AutofillState, stepIds: Set<string>, trusted: boolean, tried: Set<string>): Promise<void> {
    const again = st.fields.filter((f) => {
      const k = `${f.frameId}|${f.sig}`;
      return stepIds.has(k) && !tried.has(k) && f.required && f.kind !== 'file' && f.answer?.status === 'ok' && f.fill?.status === 'failed';
    });
    if (!again.length) return;
    for (const f of again) tried.add(`${f.frameId}|${f.sig}`);
    this.log(tabId, `${again.length} required field(s) the site did not take: filling again on a box read again (${again.map((f) => `"${f.label.slice(0, 50)}"`).join(', ')}).`, 'filling');
    for (const frameId of [...new Set(again.map((f) => f.frameId))]) {
      const here = again.filter((f) => f.frameId === frameId);
      const list = here.map((f) => fillAnswer(f, f.answer as { text?: string; pick?: string[] }));
      const res = await this.toFrame<{ results: FillResult[] }>(tabId, frameId, { type: 'af-frame-fill', answers: list, trusted }).catch(() => null);
      for (const f of here) {
        const r = res?.results.find((x) => x.id === f.localId);
        if (!r) continue;
        // the site took the question off the page meanwhile: nothing to fill, and it cannot need you
        if (r.status === 'failed' && GONE_RE.test(r.reason ?? '')) {
          f.gone = true;
          f.fill = { id: f.localId, status: 'skipped', reason: 'This box is not on the page any more (the site redrew or removed it).' };
          this.log(tabId, `${f.label.slice(0, 60)}: not on the page any more (the site removed it): nothing to fill.`);
          continue;
        }
        f.fill = r;
        if (r.status === 'filled' || r.status === 'check') this.log(tabId, `${f.label.slice(0, 60)}: taken at the second try ("${(r.value ?? '').slice(0, 40)}").`);
      }
    }
  }

  /**
   * LAST RESORT, right before a step would stop on "N required field(s) need you": every required Yes / No
   * question still empty is answered from the question itself (`safeYesNo`) — consent and willingness with Yes,
   * "have you ever been …" with No — so one unanswered box never holds a whole application up. SECU (Workday,
   * 2026-12-29) stopped three runs in a row, each on a single Yes / No box DeepSeek had left out of its reply:
   * "Have you ever been refused or denied bond coverage?", "Are you willing to relocate?", "Are you authorized
   * to work in the United States?". Each answer is logged and marked "check ✎", never a silent "filled ✓".
   * Anything that is not a plain Yes / No pair is left for the human.
   */
  private async safePick(tabId: number, st: AutofillState, stepIds: Set<string>, trusted: boolean): Promise<void> {
    const open = openRequired(st.fields, stepIds).filter((f) => f.kind === 'single_choice' && (f.options?.length ?? 0) > 0);
    if (!open.length) return;
    const picks = open
      .map((f) => ({ f, safe: safeYesNo(f.label, f.options ?? []) }))
      .filter((p): p is { f: PanelField; safe: { key: string; yes: boolean } } => !!p.safe);
    if (!picks.length) return;
    for (const frameId of [...new Set(picks.map((p) => p.f.frameId))]) {
      const here = picks.filter((p) => p.f.frameId === frameId);
      const list = here.map((p) => fillAnswer(p.f, { pick: [p.safe.key] }));
      const res = await this.toFrame<{ results: FillResult[] }>(tabId, frameId, { type: 'af-frame-fill', answers: list, trusted }).catch(() => null);
      for (const { f, safe } of here) {
        const r = res?.results.find((x) => x.id === f.localId);
        const text = f.options?.find((o) => o.k === safe.key)?.t ?? (safe.yes ? 'Yes' : 'No');
        if (r?.status === 'failed' && GONE_RE.test(r.reason ?? '')) {
          f.gone = true;
          f.fill = { id: f.localId, status: 'skipped', reason: 'This box is not on the page any more (the site redrew or removed it).' };
          this.log(tabId, `${f.label.slice(0, 60)}: not on the page any more (the site removed it): nothing to answer.`);
          continue;
        }
        if (!r || r.status === 'failed') {
          this.log(tabId, `${f.label.slice(0, 60)}: "${text}" could not be chosen${r?.reason ? ` (${r.reason})` : ''}.`);
          continue;
        }
        f.answer = { id: f.id, status: 'ok', pick: [safe.key], source: 'profile' };
        f.fill = { id: f.localId, status: 'check', value: text, reason: 'Nothing in the profile or the saved answers answered this required question: the usual answer was chosen so the application can go on. Check it.' };
        this.log(tabId, `${f.label.slice(0, 60)}: nothing answered this required question, so "${text}" was chosen (check it).`);
      }
    }
  }

  /**
   * Of the required fields that were left empty, which ones the PROFILE could have answered and does not. SECU's
   * "Are you authorized to work in the United States?" (Workday, 2026-12-29) stopped a whole application on one
   * box: the line now says what to fill in once, on the profile page, so the same question never stops a job again.
   * '' when none of them is a profile question (then it is one for you, or for DeepSeek).
   */
  private async profileGaps(link: TabLink, need: PanelField[]): Promise<string> {
    const fields = await this.context(link)
      .then((c) => c.profile.fields)
      .catch(() => null);
    if (!fields) return '';
    const keys = [...new Set(need.map((f) => profileFieldFor(f.label)).filter((k) => k && !String(fields[k] ?? '').trim()))];
    if (!keys.length) return '';
    const names = keys.map((k) => PROFILE_FIELDS.find((p) => p.key === k)?.label ?? k);
    return ` The profile says nothing for ${names.map((n) => `"${n}"`).join(', ')}: set ${names.length > 1 ? 'them' : 'it'} on the dashboard profile page and this question answers itself next time.`;
  }

  /**
   * Uploads that did not show the file in time (a slow connection: Greenhouse shows the name only when its upload is
   * done) are looked at again: the page showing the file's name now = attached.
   */
  /**
   * ARE THE FILES STILL THERE? Checked right before Next / Submit, because a site can DROP a file it took:
   * Dayforce showed "Import Resume" empty again with "'Resume' is required." under it a while after the resume
   * went in, and the step was refused (2026-12-30, the user: "the extension imported resume but after a while
   * resume field become empty … whenever try to go next or submit please check the resume uploading status and
   * if failed reupload resume"). A file the page no longer shows is attached once more, on a box read again.
   * True = something was attached again (the caller looks at the page afresh).
   */
  private async keepUploads(
    tabId: number,
    link: TabLink,
    st: AutofillState,
    o: { handled: Set<string>; attachedSigs: Set<string>; attachedKinds: Set<string>; signal: AbortSignal; tried: Set<string> }
  ): Promise<boolean> {
    const key = (f: { frameId: number; sig: string }) => `${f.frameId}|${f.sig}`;
    const mine = st.fields.filter((f) => f.kind === 'file' && f.attached && f.fill?.status === 'filled' && !!f.fill.value && !f.gone && !o.tried.has(key(f)));
    if (!mine.length) return false;
    const gone: PanelField[] = [];
    for (const f of mine) {
      if (o.signal.aborted) return false;
      const name = f.attached!.fileName || f.fill!.value!;
      const r = await this.toFrame<{ shown: boolean }>(tabId, f.frameId, { type: 'af-frame-shows', text: name }).catch(() => null);
      if (r && r.shown === false) gone.push(f);
    }
    if (!gone.length) return false;
    this.log(tabId, `${gone.map((f) => `"${f.label.slice(0, 50)}"`).join(', ')}: the page does not show the file any more (the site dropped it): attaching it again before going on…`, 'filling');
    // the boxes read again (the site drew its own upload box anew), and the marks that say "this one has it
    // already" cleared, so the file really goes in a second time
    const fresh = (await this.scan(tabId, { skip: new Set([...o.handled].filter((k) => !gone.some((g) => key(g) === k))) })).filter((f) => f.kind === 'file');
    const want: PanelField[] = [];
    for (const g of gone) {
      o.tried.add(key(g));
      const now = fresh.find((x) => x.frameId === g.frameId && x.sig === g.sig) ?? fresh.find((x) => x.frameId === g.frameId && x.label === g.label);
      const box = now ?? g;
      // it IS there after all (the page only words it differently): left alone
      if (box.current) continue;
      o.attachedSigs.delete(key(box));
      o.attachedKinds.delete(`${box.frameId}|${g.attached!.kind}`);
      const pf = st.fields.find((x) => x.frameId === box.frameId && x.sig === box.sig);
      if (pf) {
        pf.attached = undefined;
        pf.fill = undefined;
      }
      want.push({ ...box, required: true });
    }
    if (!want.length) return false;
    await this.autoAttach(tabId, link, want, st, o.signal, o.attachedKinds).catch((e) => this.log(tabId, `The file could not be attached again: ${toErrorInfo(e).message}`, 'error'));
    await this.waitUploads(tabId).catch(() => undefined);
    await this.recheckUploads(tabId, st, 20_000);
    for (const f of want) o.attachedSigs.add(key(f));
    return true;
  }

  private async recheckUploads(tabId: number, st: AutofillState, waitMs = 0): Promise<void> {
    const open = () => st.fields.filter((f) => f.kind === 'file' && (f.fill?.status === 'failed' || f.fill?.status === 'check') && !!f.fill.value && /\.\w{2,5}$/.test(f.fill.value));
    // an upload the site was still busy with when we stopped waiting (Greenhouse behind a slow proxy needs a minute
    // and more): waited for here, up to `waitMs`, before the final count calls it "check" or "failed"
    const pending = () => open().filter((f) => f.fill?.status === 'check' && STILL_UPLOADING_RE.test(f.fill.reason ?? ''));
    const end = Date.now() + waitMs;
    let said = false;
    for (;;) {
      for (const f of open()) {
        const r = await this.toFrame<{ shown: boolean }>(tabId, f.frameId, { type: 'af-frame-shows', text: f.fill!.value! }).catch(() => null);
        if (!r?.shown) continue;
        f.fill = { id: f.localId, status: 'filled', value: f.fill!.value };
        const kind = uploadPurpose(f) === 'cover' ? 'cover' : 'resume';
        f.attached = { kind, fileName: f.fill.value! };
        this.log(tabId, `${f.label}: the page shows ${f.fill.value} now (the upload finished late): attached.`);
      }
      if (!pending().length || Date.now() >= end) return;
      if (!said) {
        said = true;
        this.log(tabId, 'The site is still uploading the file (slow connection): waiting for it to show on the page…', 'filling');
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  /** What every filled field shows now (to see what the site changes after an upload). */
  private shownValues(st: AutofillState): Map<string, { want: string; answer: FillAnswer }> {
    const m = new Map<string, { want: string; answer: FillAnswer }>();
    for (const f of st.fields) {
      if (f.kind === 'file' || f.fill?.status !== 'filled' || f.answer?.status !== 'ok') continue;
      const want = f.fill.value || f.answer.text || pickText(f, f.answer.pick);
      if (want) m.set(`${f.frameId}|${f.sig}`, { want, answer: fillAnswer(f, f.answer) });
    }
    return m;
  }

  /**
   * After an upload: sites that read the resume fill or change fields by themselves (a wrong job title from
   * their parsing, an emptied box). Our answers are put back. Returns how many new empty questions showed up.
   */
  private async afterUpload(tabId: number, before: Map<string, { want: string; answer: FillAnswer }>, handled: Set<string>, trusted: boolean, attached?: Set<string>): Promise<number> {
    // only the values are compared: no dropdown is opened (that is slow and can undo answers)
    const now = await this.scan(tabId, { harvest: false });
    // an upload the site now shows as missing (it dropped the file): say so instead of "attached"
    const st = this.state(tabId);
    for (const f of now) {
      if (f.kind !== 'file' || !attached?.has(`${f.frameId}|${f.sig}`) || f.current) continue;
      const pf = st.fields.find((x) => x.frameId === f.frameId && x.sig === f.sig);
      if (pf?.fill?.status !== 'filled' || pf.fill.value === 'already attached') continue;
      // the site says it is missing = failed; the box just does not show a file any more = check it
      pf.fill = f.invalid
        ? { ...pf.fill, status: 'failed', reason: 'The site shows the upload as missing: attach the file by hand.' }
        : { ...pf.fill, status: 'check', reason: 'The upload box does not show the file now: check it (attach it by hand if it is empty).' };
      this.log(tabId, `${f.label}: the page does not show the uploaded file${f.invalid ? ' (the site marks it missing)' : ''}. Check it.`);
    }
    // what we filled is kept as "picked | shown" ("+1 | +1", "No | No"): either part counts, so short answers are
    // not "changed by the site" every time (that refilled the same dropdowns again and again)
    const same = (a: string, b: string) => sameValue(a, b, true);
    const byFrame = new Map<number, FillAnswer[]>();
    for (const f of now) {
      const b = before.get(`${f.frameId}|${f.sig}`);
      if (!b || (f.current && same(f.current, b.want))) continue;
      byFrame.set(f.frameId, [...(byFrame.get(f.frameId) ?? []), { ...b.answer, id: f.localId }]);
    }
    let n = 0;
    for (const [frameId, list] of byFrame) {
      await this.toFrame(tabId, frameId, { type: 'af-frame-fill', answers: list, trusted });
      n += list.length;
    }
    if (n) this.log(tabId, `The site changed ${n} field(s) after the upload (it read the resume): our answers are back in.`);
    this.lastRestored = n;
    return now.filter((f) => f.kind !== 'file' && !f.current && !handled.has(`${f.frameId}|${f.sig}`)).length;
  }

  /** How many fields the last `afterUpload` put back. */
  private lastRestored = 0;

  /**
   * After an upload: check at 2.5 s, then every 4 s, up to about 16 s; stops early after two quiet checks in a row
   * (nothing changed). Returns the number of new empty questions.
   */
  private async watchAfterUpload(tabId: number, before: Map<string, { want: string; answer: FillAnswer }>, handled: Set<string>, trusted: boolean, attached: Set<string>): Promise<number> {
    let extra = 0;
    let quiet = 0;
    const waits = [1200, 2000, 3000, 4000];
    for (const ms of waits) {
      await new Promise((r) => setTimeout(r, ms));
      extra = Math.max(extra, await this.afterUpload(tabId, before, handled, trusted, attached));
      quiet = this.lastRestored ? 0 : quiet + 1;
      if (quiet >= 2) break;
    }
    return extra;
  }

  /** After Next showed errors: the fields the site flags (or required and empty) are answered again, as required. */
  private async flagErrors(tabId: number, handled: Set<string>, forced: Set<string>): Promise<number> {
    let n = 0;
    for (const f of await this.scan(tabId, { harvest: false })) {
      // an empty cover-letter upload the site flags: the letter is written and attached on the next pass
      if (f.kind === 'file' && f.invalid && !f.current && uploadPurpose(f) === 'cover') {
        forced.add(`${f.frameId}|${f.sig}`);
        n++;
        continue;
      }
      if (f.kind === 'file' || !(f.invalid || (f.required && !f.current))) continue;
      // a list that already shows a pick is not answered again (that added a second, different pick)
      if (f.current && (f.kind === 'multi_choice' || f.kind === 'single_choice' || f.kind === 'search_choice' || f.kind === 'checkbox')) continue;
      const k = `${f.frameId}|${f.sig}`;
      forced.add(k);
      handled.delete(k);
      n++;
    }
    return n;
  }

  /**
   * After YOU press Submit: the site shows "Thank you for applying" -> the job is marked Applied.
   * Only on tabs that were autofilled (so a job page that says "already applied" is not counted).
   */
  private async checkSubmitted(tabId: number) {
    const link = this.links.get(tabId);
    const st = this.states.get(tabId);
    if (!link || !st?.fields.length || this.submitted.has(tabId)) return;
    for (const frameId of this.frameIds(tabId)) {
      const r = await this.toFrame<{ info: { kind: string } }>(tabId, frameId, { type: 'af-frame-page' }).catch(() => null);
      if (r?.info.kind !== 'submitted') continue;
      this.submitted.add(tabId);
      await apiCall('/applications', { body: { jobId: link.jobId, profileId: link.profileId, status: 'applied' } })
        .then(() => this.log(tabId, 'The site confirms the application was submitted: marked Applied ✓', 'done'))
        .catch((e) => this.log(tabId, `Submitted, but marking it Applied failed: ${toErrorInfo(e).message}`));
      this.onSubmitted?.(tabId);
      return;
    }
  }

  /** Auto bid: told when the site thanks you on one of its tabs (you pressed Submit), so the tab is closed. */
  onSubmitted?: (tabId: number) => void;

  /** Auto bid: look now whether this tab shows the site's "thank you" (sites that answer without a new page). */
  bidCheckSubmitted(tabId: number): Promise<void> {
    return this.checkSubmitted(tabId);
  }

  // ---------------------------------------------------------------- for Auto bid (src/bid)

  /** Link a tab to a job + profile and put the page script in. */
  async bidLink(tabId: number, link: TabLink): Promise<void> {
    await this.setLink(tabId, link);
    await this.inject(tabId).catch(() => undefined);
  }

  /** Frame ids of a tab with the page script in (injects it when needed, also into frames added since). */
  async bidFrames(tabId: number): Promise<number[]> {
    await this.loaded;
    await this.ensureInjected(tabId).catch(() => undefined);
    await this.injectNewFrames(tabId).catch(() => undefined);
    return this.frameIds(tabId);
  }

  /**
   * The page script goes into frames that appeared after the first injection. A company page puts the ATS form in an
   * iframe its own script adds (Greenhouse's "embed/job_app", Lever, SmartRecruiters), often a second or two later or
   * only when the form is scrolled to — and until this, such a frame was never asked anything: ensureInjected does
   * nothing once ONE frame (the page itself) has answered. Entrupy's Greenhouse form (2026-12-29) was read as "no
   * form fields and no Apply button" with the company site's own menu as the page's buttons, while the whole
   * application was sitting in that iframe.
   */
  private async injectNewFrames(tabId: number) {
    const all = await chrome.webNavigation?.getAllFrames?.({ tabId }).catch(() => null);
    if (!all) return;
    const missing = framesToInject(all, this.frames.get(tabId)?.keys() ?? []);
    if (!missing.length) return;
    await chrome.scripting.executeScript({ target: { tabId, frameIds: missing }, files: [SCRIPT] }).catch(() => undefined);
    for (let i = 0; i < 15 && missing.some((f) => !this.frames.get(tabId)?.has(f)); i++) await new Promise((r) => setTimeout(r, 100));
  }

  /** Send one frame message (null = frame gone, e.g. the page navigated). */
  bidCall<T = any>(tabId: number, frameId: number, msg: AutofillFrameMessage): Promise<T | null> {
    return this.toFrame<T>(tabId, frameId, msg);
  }

  /** The page changed (navigation): forget the frames so the script is injected again. */
  bidForget(tabId: number): void {
    this.frames.delete(tabId);
  }

  /** Auto bid: wait until no file uploads on the page (before Submit). */
  bidWaitUploads(tabId: number, ms?: number): Promise<boolean> {
    return this.waitUploads(tabId, ms);
  }

  /**
   * Auto bid, right before Submit: are the files this run attached still on the page? One the site has dropped
   * (Dayforce empties its resume box again a while after the import) is attached once more, so the application
   * is never sent without the resume. True = something was attached again.
   */
  async bidKeepUploads(tabId: number): Promise<boolean> {
    const link = this.links.get(tabId);
    if (!link) return false;
    const tried = this.reUploaded.get(tabId) ?? new Set<string>();
    this.reUploaded.set(tabId, tried);
    const ctl = new AbortController();
    return this.keepUploads(tabId, link, this.state(tabId), {
      handled: new Set<string>(),
      attachedSigs: new Set<string>(),
      attachedKinds: new Set<string>(),
      signal: ctl.signal,
      tried
    }).catch(() => false);
  }

  /** Auto bid, right before Submit: whether the page still shows the filled answers (see formLost). */
  async bidFormLost(tabId: number): Promise<{ lost: boolean; empty: number; of: number }> {
    const now = await this.scan(tabId, { harvest: false });
    return formLost(this.state(tabId).fields, now);
  }

  /** Full autofill through all steps; resolves when it stops (never submits). */
  bidFill(tabId: number): Promise<FillOutcome> {
    if (this.aborts.has(tabId)) throw new AppError('CONFLICT', 'Autofill is already running on this tab.');
    return this.fillPage(tabId, { allSteps: true });
  }

  bidStop(tabId: number): void {
    this.aborts.get(tabId)?.abort();
  }

  bidLog(tabId: number, text: string): void {
    this.log(tabId, text);
  }

  /**
   * For Auto bid's no-progress timer: when the engine last logged on this tab, until when a long step
   * may still run quietly (reading the page, DeepSeek answering, filling, uploading), and the last line.
   */
  bidActivity(tabId: number): { at: number; busyUntil?: number; last: string } {
    const st = this.states.get(tabId);
    return { at: st?.updatedAt ?? 0, busyUntil: this.busy.get(tabId), last: st?.message ?? '' };
  }

  /** Ask one question in the job's DeepSeek apply chat (Auto bid: which part of an email is the verification link / code). */
  async bidAsk(jobId: string, profileId: string, question: string): Promise<Record<string, unknown> | null> {
    await this.loaded;
    const link: TabLink = { jobId, profileId, title: '', company: '', profileName: '' };
    const ctx = await this.context(link);
    const { reply } = await this.chat.ask({
      jobId,
      profileId,
      context: async () => buildApplyContext({ job: ctx.job, company: ctx.company as never, profile: ctx.profile, resume: ctx.resume?.json }),
      question
    });
    return reply;
  }

  /** The form as the last autofill left it (Auto bid job details) and the engine's log. */
  bidReport(tabId: number): { fields: BidField[]; log: Array<{ at: number; text: string }> } {
    const st = this.states.get(tabId);
    if (!st) return { fields: [], log: [] };
    // a field the site drew again after we filled it is read a second time under a new signature: shown once
    const answeredLabels = new Set(st.fields.filter((f) => f.answer || f.fill).map((f) => `${f.frameId}|${normText(f.label)}`));
    const list = st.fields.filter((f) => f.answer || f.fill || f.kind === 'file' || !answeredLabels.has(`${f.frameId}|${normText(f.label)}`));
    const fields = list.map((f): BidField => {
      const a = f.answer;
      const required = !!f.required;
      if (f.kind === 'file') {
        const st2 = f.fill?.status;
        const status: BidField['status'] = st2 === 'failed' || st2 === 'check' || st2 === 'skipped' ? st2 : f.attached || f.current ? 'filled' : 'empty';
        return { label: f.label || '(upload)', value: f.attached?.fileName ?? f.current ?? '', source: f.attached?.kind ?? '', status, required, note: f.fill?.reason };
      }
      const answered = a?.status === 'ok' ? (a.text ?? pickText(f, a.pick)) : '';
      const value = String(f.fill?.value || answered || f.current || '').slice(0, 300);
      const fill = f.fill?.status;
      let status: BidField['status'];
      if (fill === 'filled' || fill === 'check' || fill === 'failed') status = fill;
      else if (fill === 'skipped') status = 'skipped';
      else if (a && a.status !== 'ok') status = a.optional ? 'skipped' : 'empty';
      else status = f.current ? 'filled' : 'empty';
      const source = a?.status === 'ok' ? a.source : !a && f.current ? 'site' : '';
      const note = f.fill?.reason ?? (a && a.status !== 'ok' ? a.reason : undefined);
      return { label: f.label || '(no label)', value, source, status, required, note };
    });
    return { fields, log: st.log };
  }

  /** Run a long step: Auto bid's no-progress timer waits up to `capMs` for it. */
  private async whileBusy<T>(tabId: number, capMs: number, fn: () => Promise<T>): Promise<T> {
    this.busy.set(tabId, Date.now() + capMs);
    try {
      return await fn();
    } finally {
      this.busy.delete(tabId);
      this.state(tabId).updatedAt = Date.now();
    }
  }

  /**
   * Click Next/Continue in the frame that has it; wait for the new step (also after a full page load).
   * Nothing clicked: `submit` says whether the final Submit button is on the page (the real last page).
   */
  /**
   * Until no file is uploading any more on the page (at most `ms`): a Next / Submit pressed while the resume still
   * uploads sends the form without it. True = it had to wait.
   */
  async waitUploads(tabId: number, ms = 60_000): Promise<boolean> {
    const busy = async () => {
      for (const frameId of this.frameIds(tabId)) {
        const r = await this.toFrame<{ busy: boolean }>(tabId, frameId, { type: 'af-frame-uploads' }).catch(() => null);
        if (r?.busy) return true;
      }
      return false;
    };
    if (!(await busy())) return false;
    this.log(tabId, 'A file is still uploading: waiting for it to finish before going on…');
    const end = Date.now() + ms;
    while (Date.now() < end && (await busy())) await new Promise((r) => setTimeout(r, 1000));
    await new Promise((r) => setTimeout(r, 1000)); // the site takes the finished upload in
    return true;
  }

  private async nextStep(tabId: number): Promise<{ clicked: boolean; label: string; moved: boolean; errors?: string; submit: boolean; busy?: boolean; greyed?: string }> {
    await this.waitUploads(tabId);
    let submit = false;
    let busy = false;
    let greyed = '';
    for (const frameId of this.frameIds(tabId)) {
      let r: { clicked: boolean; label?: string; submit: boolean; moved?: boolean; errors?: string; busy?: boolean; greyed?: string } | null;
      try {
        r = await this.toFrame(tabId, frameId, { type: 'af-frame-next' });
      } catch {
        r = null;
      }
      if (r === null && !this.frames.get(tabId)?.has(frameId)) {
        // the page navigated while we waited: wait for the new page and its script
        for (let i = 0; i < 60; i++) {
          await new Promise((res) => setTimeout(res, 500));
          const tab = await chrome.tabs.get(tabId).catch(() => null);
          if (tab?.status === 'complete') break;
        }
        await this.ensureInjected(tabId);
        return { clicked: true, label: 'Next', moved: true, submit: false };
      }
      if (r?.clicked) return { clicked: true, label: r.label ?? 'Next', moved: !!r.moved, errors: r.errors, submit: false };
      if (r?.submit) submit = true;
      if (r?.busy) busy = true;
      if (r?.greyed) greyed ||= r.greyed;
    }
    return { clicked: false, label: '', moved: false, submit, busy: busy && !submit, greyed: submit ? undefined : greyed || undefined };
  }

  /** The resume PDF of this job + profile as base64 (null when there is none yet). */
  private async resumeFile(link: TabLink): Promise<{ fileName: string; base64: string } | null> {
    const ctx = await this.context(link);
    if (!ctx.resume?.ready) return null;
    const base64 = await this.resumePdf(ctx.resume.id, ctx.resume.json as ResumeData, null);
    return { fileName: `${ctx.profile.name.replace(/[^\w .-]+/g, '').trim() || 'Resume'} Resume.pdf`, base64 };
  }

  /**
   * The resume as a PDF (base64), printed by Chrome from its JSON. `windowId`: null = the DeepSeek window (waits
   * while an answer streams there), else that window (the bidder's own).
   */
  private async resumePdf(resumeId: string, json: ResumeData, windowId: number | null): Promise<string> {
    // in the resume format chosen in the side panel (a change of format makes a new PDF)
    const format = toResumeFormat((await getSettings()).resumeFormat);
    const key = `${resumeId}:${format}`;
    const cached = this.pdfCache.get(key);
    if (cached) return cached;
    const html = renderResumeHtml(json, format);
    const base64 = windowId === null ? await printHtmlToPdf(await this.chat.printWindow(), html) : await printHtmlToPdfInWindow(windowId, html);
    // a PDF starts with "%PDF": never upload anything else as the resume
    if (!atob(base64.slice(0, 8)).startsWith('%PDF')) throw new AppError('PRINT_FAILED', 'Chrome did not make a PDF of the resume.');
    this.pdfCache.set(key, base64);
    while (this.pdfCache.size > 5) this.pdfCache.delete(this.pdfCache.keys().next().value!);
    return base64;
  }

  /** A finished resume printed to PDF (from its JSON) and shown in the preview tab, in this window. */
  private async openResumePdf(resumeId: string, windowId: number, index?: number): Promise<object> {
    await this.loaded;
    const { resume, fileBase } = await fetchResume(resumeId);
    if (!resume.ready) throw new AppError('NOT_FOUND', 'This resume is not finished yet.');
    const base64 = await this.resumePdf(resume.id, resume.json, windowId);
    const token = crypto.randomUUID();
    this.previews.set(token, { fileName: `${fileBase}.pdf`, base64, mime: 'application/pdf' });
    setTimeout(() => this.previews.delete(token), 10 * 60_000);
    await chrome.tabs.create({ windowId, index, url: chrome.runtime.getURL(`/preview.html#${token}`), active: true });
    return {};
  }

  /** Write the cover letter in the apply chat and save it on the server. */
  private async writeCover(tabId: number, link: TabLink, signal?: AbortSignal): Promise<string> {
    const ctx = await this.context(link);
    this.log(tabId, 'Writing a cover letter in the DeepSeek apply chat…', 'asking');
    const { reply, text } = await this.chat.ask({
      jobId: link.jobId,
      profileId: link.profileId,
      context: async () => buildApplyContext({ job: ctx.job, company: ctx.company as never, profile: ctx.profile, resume: ctx.resume?.json }),
      question:
        `Write my cover letter for this job. 3-4 short paragraphs, 220-320 words, confident and specific to the job description and the company. ` +
        `Use only facts from my data and my resume for this job; never invent employers, numbers or degrees. No placeholders like [Company] and no address block. ` +
        `Start with "Dear Hiring Manager," (or the hiring manager's name if the job description gives it). End with "Sincerely," and my full name on the next line. ` +
        `Never use dash punctuation (an em dash, an en dash or a spaced hyphen): use commas or periods. ` +
        `Reply ONLY with JSON: {"cover_letter": "<the letter, paragraphs separated by \\n\\n>"}`,
      signal,
      onStep: (t) => this.log(tabId, t, 'asking')
    });
    const letter = noDashes(String((reply?.cover_letter ?? reply?.coverLetter ?? '') || '').trim() || (reply ? '' : text.trim()));
    if (letter.length < 80) throw new AppError('EMPTY_ANSWER', 'DeepSeek did not return a cover letter. Try again.');
    await apiCall('/apply/cover-letter', { method: 'PUT', body: { jobId: link.jobId, profileId: link.profileId, text: letter } });
    this.ctxCache.delete(`${link.jobId}:${link.profileId}`);
    return letter;
  }

  private async coverFile(link: TabLink, text: string): Promise<{ fileName: string; base64: string }> {
    const ctx = await this.context(link);
    const base64 = await printHtmlToPdf(await this.chat.printWindow(), await this.coverHtml(link, text));
    return { fileName: `${ctx.profile.name.replace(/[^\w .-]+/g, '').trim() || 'Applicant'} Cover Letter.pdf`, base64 };
  }

  /**
   * Upload fields of this step: the resume goes into resume/CV fields, the cover letter PDF into
   * cover-letter fields (written first when there is none yet). Other uploads (transcript, portfolio…) are left alone.
   */
  private async autoAttach(tabId: number, link: TabLink, files: PanelField[], st: AutofillState, signal: AbortSignal, done: Set<string>, forcedSigs?: Set<string>): Promise<string | null> {
    let resume: { fileName: string; base64: string } | null | undefined;
    let cover: { fileName: string; base64: string } | null | undefined;
    let genericUsed = false;
    /** The site's own upload failed (its words): returned so the page is reloaded. */
    let siteError: string | null = null;
    // a box that only pre-fills the form from a resume (Ashby "Autofill from resume"): skipped when the form has its
    // own Resume upload (its parsing overwrites answers and it keeps "uploading" for long)
    const realResume = files.some((x) => uploadPurpose({ label: x.label }) === 'resume' && !isAutofillUpload(x));
    for (const f of files) {
      if (signal.aborted) return siteError;
      const purpose = uploadPurpose(f);
      const pf0 = this.state(tabId).fields.find((x) => x.id === f.id && x.sig === f.sig);
      if (realResume && isAutofillUpload(f)) {
        if (pf0) pf0.fill = { id: f.localId, status: 'skipped', reason: 'A box that only pre-fills the form from a resume: skipped (the resume goes into the Resume upload).' };
        continue;
      }
      // the cover letter goes ONLY into a cover-letter upload (never the resume there), and only when required
      // (one the site marks as missing after Next / Submit counts as required: "Cover Letter is required")
      if (purpose === 'cover' && !f.required && !f.invalid && !forcedSigs?.has(`${f.frameId}|${f.sig}`)) {
        if (pf0) pf0.fill = { id: f.localId, status: 'skipped', reason: 'Optional cover letter: not attached (only required ones are).' };
        this.log(tabId, `${f.label}: optional cover letter, not attached.`);
        continue;
      }
      if (purpose === 'other') {
        // a photo / avatar box takes no document at all: said plainly (the resume used to land in it)
        if (isPictureUpload(f)) {
          if (pf0) pf0.fill = { id: f.localId, status: 'skipped', reason: 'A photo box (it takes pictures only): no resume or cover letter goes there.' };
          continue;
        }
        if (f.required && pf0 && !f.current) pf0.fill = { id: f.localId, status: 'failed', reason: 'A required upload we do not have (transcript, portfolio…): attach it by hand.' };
        continue;
      }
      const isCover = purpose === 'cover';
      const named = purpose === 'resume';
      // an upload with no clear name ("Upload either DOC, DOCX…") gets the resume, but only one such field
      const isResume = named || (purpose === 'unknown' && !genericUsed);
      if (!isCover && !isResume) continue;
      if (isResume && !named) genericUsed = true;
      // this frame got this file already on this step: a box the site drew again after the upload (Rippling) or a
      // second upload box for the same thing, never a second copy
      const kindKey = `${f.frameId}|${isCover ? 'cover' : 'resume'}`;
      if (done.has(kindKey)) {
        if (pf0) pf0.fill = { id: f.localId, status: 'skipped', reason: `The ${isCover ? 'cover letter' : 'resume'} is attached already (in the other upload box).` };
        continue;
      }
      try {
        let file: { fileName: string; base64: string } | null = null;
        if (isResume) {
          if (resume === undefined) resume = await this.resumeFile(link);
          file = resume;
          if (!file) {
            this.log(tabId, 'No resume PDF for this job yet: resume upload left for you.');
            if (pf0 && f.required) pf0.fill = { id: f.localId, status: 'failed', reason: 'No resume PDF for this job yet: attach it by hand (or make the resume first).' };
          }
        } else {
          if (cover === undefined) {
            let text = (await this.context(link)).coverLetter;
            if (!text) text = await this.writeCover(tabId, link, signal);
            this.log(tabId, 'Making the cover letter PDF (written by DeepSeek for this job)…');
            cover = await this.coverFile(link, text);
          }
          file = cover;
        }
        if (!file) continue;
        const r = await this.toFrame<{ attached: boolean; already?: boolean; pending?: boolean; error?: string; reason?: string }>(tabId, f.frameId, {
          type: 'af-frame-attach',
          kind: isCover ? 'cover' : 'resume',
          fileName: file.fileName,
          base64: file.base64,
          mime: 'application/pdf',
          localId: f.localId
        });
        const pf = st.fields.find((x) => x.id === f.id && x.sig === f.sig);
        if (r?.error) {
          // the site's own upload broke (Greenhouse "Cannot read properties of undefined (reading 'uploadFile')"
          // when its page did not load fully): it does NOT have the file, even though the box got it
          if (pf) pf.fill = { id: f.localId, status: 'failed', reason: `The site did not take the file (it says: "${r.error.slice(0, 160)}").`, value: '' };
          this.log(tabId, `${f.label}: the site did not take ${file.fileName} (it says: "${r.error.slice(0, 160)}").`);
          siteError ??= r.error;
          continue;
        }
        if (pf) {
          pf.fill = r?.pending
            ? { id: f.localId, status: 'check', reason: 'The site was still uploading the file: check that it shows (attach it by hand if not).', value: file.fileName }
            : {
                id: f.localId,
                status: r?.attached ? 'filled' : 'failed',
                // why it did not work, in plain words ("that box takes only .PNG,.JPG…", "no upload box on the
                // page took the file"), so the row is not a bare "Upload did not work"
                reason: r?.attached ? undefined : `Upload did not work${r?.reason ? ` (${r.reason})` : ''}: attach it by hand.`,
                value: r?.already ? 'already attached' : file.fileName
              };
          // only a file the site really has counts as attached (the job report reads this)
          if (r?.attached || r?.pending) pf.attached = { kind: isCover ? 'cover' : 'resume', fileName: file.fileName };
        }
        if (r?.attached || r?.pending) done.add(kindKey);
        // kept for "click the row to see the file"
        this.attachedFiles.set(`${tabId}|${f.id}`, { ...file, mime: 'application/pdf' });
        this.log(
          tabId,
          r?.pending
            ? `${f.label}: the site is still uploading ${file.fileName} (slow connection): it is checked again before the end.`
            : r?.attached
              ? r.already
                ? `${f.label}: a file is already attached`
                : `Attached ${file.fileName} → ${f.label}`
              : `Could not attach to "${f.label}"${r?.reason ? ` (${r.reason})` : ''}`
        );
      } catch (e) {
        const info = toErrorInfo(e);
        // the server cannot be reached / the login expired: every job would fail the same way (the run pauses)
        if (info.code === 'SERVER_OFFLINE' || info.code === 'UNAUTHORIZED' || info.code === 'ABORTED') throw e;
        const pf = st.fields.find((x) => x.id === f.id && x.sig === f.sig);
        if (pf) pf.fill = { id: f.localId, status: 'failed', reason: `${isCover ? 'Cover letter' : 'Resume'} upload did not work: ${info.message.replace(/\.$/, '')}. Attach it by hand.` };
        this.log(tabId, `Upload "${f.label}": ${info.message}`);
      }
    }
    return siteError;
  }

  private async attachToPage(tabId: number, kind: 'resume' | 'cover', fileName: string, base64: string, text?: string) {
    await this.ensureInjected(tabId);
    for (const frameId of this.frameIds(tabId)) {
      const r = await this.toFrame<{ attached: boolean; filledText?: boolean }>(tabId, frameId, { type: 'af-frame-attach', kind, fileName, base64, mime: 'application/pdf', text });
      if (r?.attached) return 'attached';
      if (r?.filledText) return 'text';
    }
    return null;
  }

  private async coverHtml(link: TabLink, text: string): Promise<string> {
    const ctx = await this.context(link);
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const f = ctx.profile.fields;
    const contact = [ctx.profile.email, f.phone, f.location || [f.city, f.state].filter(Boolean).join(', '), f.linkedin].filter(Boolean).map(esc).join(' · ');
    const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const paras = text
      .split(/\n\s*\n/)
      .map((p) => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`)
      .join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Cover letter</title><style>
@page { size: Letter; margin: 0.9in 1in; }
body { font-family: Calibri, "Segoe UI", Arial, sans-serif; font-size: 11.5pt; line-height: 1.45; color: #111; margin: 0; }
.name { font-size: 18pt; font-weight: 700; }
.contact { color: #444; font-size: 10pt; margin: 2pt 0 16pt; padding-bottom: 8pt; border-bottom: 1px solid #ccc; }
.meta { margin-bottom: 12pt; }
p { margin: 0 0 10pt; }
</style></head><body><div class="name">${esc(ctx.profile.name)}</div><div class="contact">${contact}</div>
<div class="meta">${esc(date)}<br>${esc(ctx.job.company)}<br>Re: ${esc(ctx.job.title)}</div>${paras}</body></html>`;
  }

  // ---------------------------------------------------------------- real input (debugger)

  private async attach(tabId: number): Promise<boolean> {
    if (this.debugged.has(tabId)) return true;
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
      this.debugged.add(tabId);
      return true;
    } catch {
      return false;
    }
  }

  private async detach(tabId: number) {
    if (!this.debugged.has(tabId)) return;
    this.debugged.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }

  private async trusted(msg: Extract<AutofillPageMessage, { type: 'af-trusted' }>, sender: chrome.runtime.MessageSender): Promise<{ done: boolean }> {
    const tabId = sender.tab!.id!;
    // a real click / key from the page = the fill is working (a long fill on a slow connection is not "no progress":
    // Fresenius on Workday, 2026-12-07, stopped at "Filling…" while it was still picking)
    const live = this.states.get(tabId);
    if (live) live.updatedAt = Date.now();
    if (!(await getSettings()).autofill.trusted) return { done: false };
    if (!(await this.attach(tabId))) return { done: false };
    const target = { tabId };
    const send = (method: string, params: Record<string, unknown>) => chrome.debugger.sendCommand(target, method, params);
    if (msg.op === 'insertText') {
      await send('Input.insertText', { text: msg.text });
      return { done: true };
    }
    if (msg.op === 'keys') {
      // one real key press per character (sites that only listen to the keyboard: Workday date boxes)
      for (const ch of msg.text) {
        const tab = ch === '\t';
        // "\r" = Enter: only ever sent to a Workday search box outside any <form> (its "search" key, see filler searchPrompt)
        const enter = ch === '\r';
        // "\u001b" = Escape: closes a list the site left open (Workday), see page-kind closeStrayLists
        const esc = ch === '\u001b';
        const key = tab ? 'Tab' : enter ? 'Enter' : esc ? 'Escape' : ch;
        const code = tab ? 'Tab' : enter ? 'Enter' : esc ? 'Escape' : /\d/.test(ch) ? `Digit${ch}` : /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : '';
        const vk = tab ? 9 : enter ? 13 : esc ? 27 : ch.toUpperCase().charCodeAt(0);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, ...(tab || esc ? {} : { text: ch, unmodifiedText: ch }) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
      }
      return { done: true };
    }
    let { x, y } = msg;
    if (sender.frameId) {
      const off = await this.toFrame<{ x: number; y: number }>(tabId, 0, { type: 'af-frame-rect', url: sender.url ?? '' }).catch(() => null);
      if (!off) return { done: false };
      x += off.x;
      y += off.y;
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    return { done: true };
  }

  // ---------------------------------------------------------------- page messages

  private async onPage(msg: AutofillPageMessage, sender: chrome.runtime.MessageSender): Promise<unknown> {
    await this.loaded;
    const tabId = sender.tab!.id!;
    const link = this.links.get(tabId) ?? null;
    switch (msg.type) {
      case 'af-hello': {
        const m = this.frames.get(tabId) ?? new Map<number, string>();
        m.set(sender.frameId ?? 0, msg.url);
        this.frames.set(tabId, m);
        return {};
      }
      case 'af-tooltip-data':
        return { profile: link ? (await this.context(link)).profile : null };
      case 'af-generate': {
        if (!link) throw new AppError('VALIDATION', 'Link this tab to a Todo job first (side panel → Apply).');
        const f = { ...msg.field, frameId: sender.frameId ?? 0, localId: msg.field.id, id: `${sender.frameId ?? 0}:${msg.field.id}` } as PanelField;
        const abort = new AbortController();
        const answers = await this.answer(tabId, link, [f], abort.signal);
        return { answer: answers.get(f.id) ?? { id: f.id, status: 'none', reason: 'No answer.' } };
      }
      case 'af-learn':
        if (!link) return { saved: 0 };
        return this.learn(link, msg.items);
      case 'af-trusted':
        return this.trusted(msg, sender);
      case 'af-recipe-load':
        return { recipes: (await this.recipesFor(msg.url)).list };
      case 'af-recipe-save': {
        const keys = recipeKeys(msg.url);
        const key = keys.find((k) => k.startsWith(`${msg.scope}:`));
        if (!key) throw new AppError('VALIDATION', msg.scope === 'platform' ? 'This site is not a known application platform: save it for this site.' : 'No site address.');
        const { raw } = await this.recipesFor(msg.url);
        const cur = raw.find((r) => r.key === key);
        const merged = mergeRecipe(cur?.data, msg.data);
        await apiCall('/recipes', { method: 'PUT', body: { key, name: detectPlatform(msg.url) ?? '', data: merged, baseVersion: cur?.version } });
        return { message: `Saved for ${key.replace(':', ' ')} — every bidder gets it now.`, recipes: (await this.recipesFor(msg.url)).list };
      }
    }
  }

  // ---------------------------------------------------------------- panel messages

  private async onPanel(msg: AutofillPanelMessage): Promise<unknown> {
    await this.loaded;
    if (msg.type === 'af-open') {
      const tab = await chrome.tabs.create({ url: msg.url, active: true });
      if (tab.id !== undefined) await this.setLink(tab.id, { jobId: msg.jobId, profileId: msg.profileId, title: msg.title, company: msg.company, profileName: msg.profileName });
      return {};
    }
    if (msg.type === 'af-show-chat') {
      await this.chat.show();
      return {};
    }
    if (msg.type === 'af-resume-pdf') {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      if (win.id === undefined) throw new AppError('PRINT_FAILED', 'No browser window to print in.');
      return this.openResumePdf(msg.resumeId, win.id);
    }
    const tab = await this.activeTab();
    const tabId = tab.id!;
    switch (msg.type) {
      case 'af-state': {
        const st = this.state(tabId, tab.url ?? '');
        return { state: { ...st, platform: detectPlatform(tab.url ?? ''), running: this.aborts.has(tabId) } };
      }
      case 'af-link':
        await this.setLink(tabId, msg.link);
        if (msg.link) await this.inject(tabId).catch(() => undefined);
        else await this.broadcast(tabId, { type: 'af-frame-tooltip', enabled: false });
        return {};
      case 'af-scan': {
        const st = this.state(tabId, tab.url ?? '');
        this.log(tabId, 'Reading the page…', 'reading');
        st.fields = await this.scan(tabId);
        this.log(tabId, `Found ${st.fields.length} field(s) in ${this.frameIds(tabId).length} frame(s).`, 'idle');
        return {};
      }
      case 'af-fill-page':
        if (this.aborts.has(tabId)) throw new AppError('CONFLICT', 'Autofill is already running on this tab.');
        void this.fillPage(tabId);
        return {};
      case 'af-stop':
        this.aborts.get(tabId)?.abort();
        return {};
      case 'af-preview': {
        const file = this.attachedFiles.get(`${tabId}|${msg.id}`);
        if (!file) throw new AppError('NOT_FOUND', 'Nothing attached to this field yet. Press Autofill page first.');
        const token = crypto.randomUUID();
        this.previews.set(token, file);
        setTimeout(() => this.previews.delete(token), 10 * 60_000);
        await chrome.tabs.create({ url: chrome.runtime.getURL(`/preview.html#${token}`), active: true });
        return {};
      }
      case 'af-focus': {
        const [frame, local] = msg.id.split(':');
        await this.toFrame(tabId, Number(frame), { type: 'af-frame-focus', id: local! });
        return {};
      }
      case 'af-train': {
        await this.ensureInjected(tabId);
        for (const frameId of this.frameIds(tabId)) {
          const url = this.frames.get(tabId)?.get(frameId) ?? '';
          await this.toFrame(tabId, frameId, { type: 'af-frame-train', on: msg.on, recipes: msg.on ? (await this.recipesFor(url)).list : [] });
        }
        this.log(tabId, msg.on ? 'Train mode: click a number on the page to fix it, or "Add missed field".' : 'Train mode off.');
        return {};
      }
      case 'af-cover-generate': {
        const link = this.links.get(tabId);
        if (!link) throw new AppError('VALIDATION', 'Link this tab to a Todo job first.');
        const letter = await this.writeCover(tabId, link);
        this.log(tabId, `Cover letter written (${letter.split(/\s+/).length} words) and saved.`, 'idle');
        return { text: letter };
      }
      case 'af-cover-attach': {
        const link = this.links.get(tabId);
        if (!link) throw new AppError('VALIDATION', 'Link this tab to a Todo job first.');
        await apiCall('/apply/cover-letter', { method: 'PUT', body: { jobId: link.jobId, profileId: link.profileId, text: msg.text } });
        this.ctxCache.delete(`${link.jobId}:${link.profileId}`);
        this.log(tabId, 'Making the cover letter PDF…');
        const pdf = await printHtmlToPdf(await this.chat.printWindow(), await this.coverHtml(link, msg.text));
        const ctx = await this.context(link);
        const fileName = `${ctx.profile.name.replace(/[^\w .-]+/g, '').trim() || 'Applicant'} Cover Letter.pdf`;
        const how = await this.attachToPage(tabId, 'cover', fileName, pdf, msg.text);
        if (!how) throw new AppError('NOT_FOUND', 'No cover letter upload or "Cover letter" text box found on this page (saved anyway).');
        this.log(tabId, how === 'attached' ? `Cover letter attached: ${fileName}` : 'Cover letter typed into the "Cover letter" box.');
        return { how };
      }
      case 'af-done': {
        const link = this.links.get(tabId);
        if (!link) throw new AppError('VALIDATION', 'Link this tab to a Todo job first.');
        const st = this.state(tabId);
        const items: Array<{ question: string; kind: FormField['kind']; answer: string }> = [];
        let byHand = 0;
        for (const frameId of this.frameIds(tabId)) {
          const r = await this.toFrame<{ fields: Array<{ label: string; kind: FormField['kind']; current: string; sig: string }> }>(tabId, frameId, { type: 'af-frame-collect' });
          for (const f of r?.fields ?? []) {
            if (!f.current || f.kind === 'file') continue;
            const known = st.fields.find((x) => x.sig === f.sig && x.frameId === frameId);
            if (known?.meaning) continue; // contact data is in the profile already
            if (known && known.answer && (known.answer.status !== 'ok' || known.fill?.status === 'failed')) byHand++;
            items.push({ question: f.label, kind: f.kind, answer: f.current.split('; ').join(' | ') });
          }
        }
        const r = await this.learn(link, items);
        if (msg.markApplied) {
          const ctx = await this.context(link);
          await apiCall('/applications', { body: { jobId: link.jobId, profileId: link.profileId, status: 'applied', resumeVersionId: ctx.resume?.id ?? null } });
        }
        this.log(
          tabId,
          `Saved ${r.saved} answer(s) for next time${r.skipped ? ` (${r.skipped} job-specific skipped)` : ''}.${byHand ? ` You filled ${byHand} field(s) by hand — press "Train" to teach this site.` : ''}${msg.markApplied ? ' Marked applied ✓' : ''}`,
          'done'
        );
        await this.broadcast(tabId, { type: 'af-frame-clear' });
        return { saved: r.saved, byHand };
      }
    }
    return {};
  }
}

/** Two option lists say the same (the keys of an answer mean the same options). No options read on either side = same. */
function sameOptions(a?: Array<{ k: string; t: string }>, b?: Array<{ k: string; t: string }>): boolean {
  if (!a?.length || !b?.length) return true;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i]!.k !== b[i]!.k || a[i]!.t !== b[i]!.t) return false;
  return true;
}

/** What the page script gets for one answer: the option texts go along, so a dropdown read without its options can still be filled. */
export function fillAnswer(f: Pick<FormField, 'kind' | 'options'> & { localId: string; sig?: string; label?: string }, a: { text?: string; pick?: string[] }): FillAnswer {
  const out: FillAnswer = { id: f.localId, text: a.text, pick: a.pick };
  if (f.sig) out.sig = f.sig;
  if (f.label) out.label = f.label;
  if (a.pick?.length && f.kind !== 'checkbox') {
    const texts = a.pick.map((k) => f.options?.find((o) => o.k === k)?.t).filter((t): t is string => !!t);
    if (texts.length) out.texts = texts;
  }
  return out;
}

/** Add a Train-mode draft to a saved recipe (newest wins per element). */
export function mergeRecipe(base: RecipeData | undefined, draft: RecipeData): RecipeData {
  const b: RecipeData = base ?? { add: [], fix: [], ignore: [], macros: [] };
  const bySig = <T extends { sig: string }>(a: T[], c: T[]) => [...a.filter((x) => !c.some((y) => y.sig === x.sig)), ...c];
  return {
    add: bySig(b.add, draft.add),
    fix: bySig(b.fix, draft.fix),
    ignore: [...new Set([...b.ignore, ...draft.ignore])],
    macros: bySig(b.macros, draft.macros)
  };
}
