/**
 * Watches the profile's Outlook inbox (and Junk) for verification emails, in a pinned Outlook tab.
 * Only emails that showed up AFTER a job started waiting are used (old links are never reused),
 * and every email (and every code / link in it) is used once.
 *
 * - Each email is remembered by its conversation + its newest message (`mailId`): a code that arrives in a
 *   conversation that is already in the mailbox ("Resend", an old email with the same subject) is still new.
 * - Folders are switched inside the open Outlook page (fast); the page is loaded fully only every few minutes,
 *   or when it does not answer. Outlook that does not load (a dropped connection) is loaded again, 3 tries, then
 *   CONNECTION_FAILED (the run pauses and tries again by itself) instead of silently "no email".
 */
import { AppError, extractCode, extractLink, mailId, mailQuestion, mailScore, maskMail, matchWaiting, otherTenantLink, readMailReply, type MailBody, type MailSummary, type WaitingFor } from 'resume-helper-shared';

export interface MailWait extends WaitingFor {
  jobId: string;
  /** When the job started waiting (ms). */
  since: number;
  /** Characters the site's code boxes take (a code of this length is preferred). */
  codeLength?: number;
}

export interface MailHit {
  jobId: string;
  link?: string;
  code?: string;
  subject: string;
}

/** v2: emails remembered by `mailId` (conversation + newest message), not by conversation only. */
const SEEN_KEY = 'bidMailSeen2';
const OLD_SEEN_KEY = 'bidMailSeen';
const URLS = ['https://outlook.live.com/*', 'https://outlook.office.com/*', 'https://outlook.office365.com/*'];
/**
 * A full load of the Outlook page at least this often (a page left open long can stop getting new mail). A load
 * takes 10 to 30 s on a slow connection, and it used to fall right into a code wait every 3 min; the page that
 * answers is reused in between (it is loaded at once when it does not answer).
 */
const FULL_LOAD_EVERY_MS = 10 * 60_000;
/** An email shown as older than this before the wait began is never used (a safety net; time zones may differ). */
const TOO_OLD_MS = 26 * 3600_000;
const LOAD_TRIES = 3;
/** Junk is looked at this often while waiting (the inbox every time: most codes land there). */
const JUNK_EVERY_MS = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The code as the Outlook list shows it (subject + the first words of the email), when it is surely whole there:
 * the length the site's code boxes take, or (length unknown) more text after it. The list cuts its preview after a
 * few hundred letters, so a code at its very end may be cut: then the email is opened.
 */
export function codeInPreview(m: Pick<MailSummary, 'subject' | 'preview'>, codeLength?: number): string | null {
  const text = `${m.subject}\n${m.preview}`;
  const code = extractCode(text, codeLength);
  if (!code) return null;
  if (codeLength) return code.length === codeLength ? code : null;
  const at = text.indexOf(code);
  return at >= 0 && text.slice(at + code.length).trim().length >= 3 ? code : null;
}

/** Personal Microsoft addresses use outlook.live.com; work/school ones outlook.office.com. */
export function outlookBase(email: string, existingUrl?: string): 'live' | 'office' {
  if (existingUrl) return /outlook\.live\.com/i.test(existingUrl) ? 'live' : 'office';
  return /@(outlook|hotmail|live|msn|passport)\.[a-z.]+$/i.test(email) ? 'live' : 'office';
}

export function folderUrl(base: 'live' | 'office', folder: 'inbox' | 'junk'): string {
  const root = base === 'live' ? 'https://outlook.live.com/mail/0/' : 'https://outlook.office.com/mail/';
  return folder === 'inbox' ? root : `${root}junkemail`;
}

type Msg = { type: string; key?: string; stamp?: string; folder?: 'inbox' | 'junk' };

export class MailWatcher {
  private tabId: number | null = null;
  private base: 'live' | 'office' = 'live';
  /** mailId -> when we first saw it (0 = was already there before any job waited). */
  private seen = new Map<string, number>();
  private consumed = new Set<string>();
  /** Codes / links already used (never typed or opened twice, whichever email they come from). */
  private used = new Set<string>();
  /** No v2 memory yet (first start after the update): the first look only learns what is there. */
  private fresh = false;
  private loaded: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  /** Emails already shown to DeepSeek (asked once each). */
  private aiTried = new Set<string>();
  /** Last full load of the Outlook page. */
  private loadedAt = 0;
  /** Last look at Junk. */
  private junkAt = 0;
  /** Waiting for the next "the list changed" signal of the Outlook tab. */
  private changeWaiters: Array<() => void> = [];
  private changeListeners: Array<() => void> = [];

  constructor(
    private opts: {
      windowId: () => Promise<number | undefined>;
      email: () => string;
      log: (t: string) => void;
      /** Ask DeepSeek (the job's apply chat) when the email's link / code is not found by the rules. */
      ask?: (question: string, jobId: string) => Promise<Record<string, unknown> | null>;
    }
  ) {
    this.loaded = chrome.storage.local.get([SEEN_KEY, OLD_SEEN_KEY]).then((r) => {
      const v = r[SEEN_KEY] as { seen?: Array<[string, number]>; consumed?: string[]; used?: string[]; tabId?: number } | undefined;
      const old = r[OLD_SEEN_KEY] as { tabId?: number } | undefined;
      this.seen = new Map(v?.seen ?? []);
      this.consumed = new Set(v?.consumed ?? []);
      this.used = new Set(v?.used ?? []);
      this.tabId = v?.tabId ?? old?.tabId ?? null;
      this.fresh = !v;
    });
    // the Outlook tab says an email showed up / changed: whoever waits looks at once
    chrome.runtime?.onMessage?.addListener((msg: { type?: string; ms?: number }, sender, sendResponse) => {
      // the Outlook tab's pauses (Chrome stretches timers in a hidden tab, ours run on time): see outlook-page sleep
      if (msg?.type === 'mail-tick') {
        setTimeout(() => sendResponse({ ok: true }), Math.min(Math.max(Number(msg.ms) || 0, 0), 10_000));
        return true;
      }
      if (msg?.type !== 'mail-changed' || (this.tabId !== null && sender.tab?.id !== this.tabId)) return undefined;
      const list = this.changeWaiters;
      this.changeWaiters = [];
      list.forEach((w) => w());
      this.changeListeners.forEach((l) => l());
      return undefined;
    });
    chrome.tabs.onRemoved.addListener((id) => {
      if (id === this.tabId) {
        this.tabId = null;
        this.loadedAt = 0;
      }
    });
  }

  private async save() {
    const seen = [...this.seen.entries()].slice(-1500);
    await chrome.storage.local.set({ [SEEN_KEY]: { seen, consumed: [...this.consumed].slice(-400), used: [...this.used].slice(-400), tabId: this.tabId } });
  }

  /** One thing at a time in the Outlook tab. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async ensureTab(): Promise<number> {
    await this.loaded;
    if (this.tabId !== null) {
      const t = await chrome.tabs.get(this.tabId).catch(() => null);
      if (t?.id !== undefined && /^https:\/\/(outlook\.(live|office|office365)\.com|login\.(live|microsoftonline)\.com)\//i.test(t.url ?? t.pendingUrl ?? '')) {
        this.base = outlookBase(this.opts.email(), /outlook\./i.test(t.url ?? '') ? t.url : undefined);
        return t.id;
      }
      this.tabId = null;
      this.loadedAt = 0;
    }
    const existing = (await chrome.tabs.query({ url: URLS }))[0];
    if (existing?.id !== undefined) {
      this.tabId = existing.id;
      this.base = outlookBase(this.opts.email(), existing.url);
      this.loadedAt = 0;
      return existing.id;
    }
    this.base = outlookBase(this.opts.email());
    const windowId = await this.opts.windowId();
    const tab = await chrome.tabs.create({ url: folderUrl(this.base, 'inbox'), active: false, pinned: true, ...(windowId !== undefined ? { windowId } : {}) });
    this.tabId = tab.id!;
    await this.save();
    if (await this.waitLoaded(tab.id!)) this.loadedAt = Date.now();
    return tab.id!;
  }

  /** The page loaded and its reader answers (false = it did not: an error page, a login page, still loading). */
  private async waitLoaded(tabId: number): Promise<boolean> {
    for (let i = 0; i < 60; i++) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) throw new AppError('TAB_CLOSED', 'The Outlook tab was closed.');
      if (t.status === 'complete') break;
      await sleep(500);
    }
    for (let i = 0; i < 30; i++) {
      const r = await this.send<{ ok: boolean }>(tabId, { type: 'mail-ping' });
      if (r?.ok) return true;
      await sleep(500);
    }
    return false;
  }

  private async send<T>(tabId: number, msg: Msg): Promise<T | null> {
    try {
      return ((await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 })) as T) ?? null;
    } catch {
      return null;
    }
  }

  /** The folder on screen: switched inside the open page when it answers; else (or every few minutes) loaded. */
  private async goto(folder: 'inbox' | 'junk'): Promise<number> {
    const tabId = await this.ensureTab();
    if (Date.now() - this.loadedAt < FULL_LOAD_EVERY_MS) {
      const r = await this.send<{ ok: boolean; shown?: boolean; login?: boolean }>(tabId, { type: 'mail-folder', folder });
      if (r?.login) throw new AppError('MAIL_LOGIN', `Outlook is not logged in: log into ${this.opts.email()} in the pinned Outlook tab.`);
      if (r?.shown) return tabId;
    }
    return this.load(tabId, folder);
  }

  /** Load a folder's address. Outlook that does not load (a dropped connection) is loaded again, 3 tries. */
  private async load(tabId: number, folder: 'inbox' | 'junk'): Promise<number> {
    for (let tryNo = 1; ; tryNo++) {
      await chrome.tabs.update(tabId, { url: folderUrl(this.base, folder) });
      await sleep(800);
      if (await this.waitLoaded(tabId)) {
        this.loadedAt = Date.now();
        return tabId;
      }
      const url = (await chrome.tabs.get(tabId).catch(() => null))?.url ?? '';
      if (/login\.(live|microsoftonline)\.com|account\.live\.com|signup\.live\.com/i.test(url)) {
        throw new AppError('MAIL_LOGIN', `Outlook is not logged in: log into ${this.opts.email()} in the pinned Outlook tab.`);
      }
      if (tryNo >= LOAD_TRIES) throw new AppError('CONNECTION_FAILED', `Outlook does not load (${LOAD_TRIES} tries): check the internet connection / proxy / VPN`);
      this.opts.log(`Outlook did not load: loading it again (try ${tryNo + 1} of ${LOAD_TRIES})…`);
      await sleep(3000 * tryNo);
    }
  }

  private async list(folder: 'inbox' | 'junk'): Promise<{ tabId: number; items: MailSummary[] }> {
    let tabId = await this.goto(folder);
    type ListReply = { ok: boolean; login: boolean; items: MailSummary[] };
    let r = await this.send<ListReply>(tabId, { type: 'mail-list' });
    if (!r?.ok) {
      // the page went away meanwhile (it reloaded, the connection dropped): the folder once more, loaded
      tabId = await this.load(tabId, folder);
      r = await this.send<ListReply>(tabId, { type: 'mail-list' });
    }
    if (r?.login) throw new AppError('MAIL_LOGIN', `Outlook is not logged in: log into ${this.opts.email()} in the pinned Outlook tab.`);
    if (!r?.ok) throw new AppError('CONNECTION_FAILED', 'Outlook does not answer: check the internet connection / proxy / VPN');
    return { tabId, items: r.items ?? [] };
  }

  /**
   * Put the Outlook tab ON SCREEN (in the window of `nextTo`, the job's tab) while a job waits for its email. A hidden
   * tab is not drawn by Chrome: Outlook then adds a new email to its list, and draws an opened email, only when the
   * tab is shown again (the email "came in instantly" when the bidder clicked the Outlook tab). The caller puts the
   * job's tab back when the wait ends.
   */
  async bringToFront(nextTo?: number): Promise<void> {
    const tabId = this.tabId !== null && (await chrome.tabs.get(this.tabId).catch(() => null)) ? this.tabId : await this.serial(() => this.ensureTab());
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    const job = nextTo !== undefined ? await chrome.tabs.get(nextTo).catch(() => null) : null;
    // Outlook open in another window (behind this one, or minimized, is hidden too): moved next to the job's tab
    if (job && job.windowId !== tab.windowId) await chrome.tabs.move(tabId, { windowId: job.windowId, index: 0 }).catch(() => undefined);
    await chrome.tabs.update(tabId, { active: true, pinned: true }).catch(() => undefined);
  }

  /** Emails shown for the logged-in account ([] = could not tell). */
  account(): Promise<{ emails: string[]; login: boolean }> {
    return this.serial(async () => {
      const tabId = await this.goto('inbox');
      await sleep(1500);
      const r = await this.send<{ emails: string[]; login: boolean }>(tabId, { type: 'mail-account' });
      return { emails: r?.emails ?? [], login: !!r?.login };
    });
  }

  /** Wait until the Outlook list changes (a new email) or `ms` passed. */
  waitChange(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.changeWaiters = this.changeWaiters.filter((w) => w !== done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.changeWaiters.push(done);
    });
  }

  /** Called whenever the Outlook list changes. */
  onChange(fn: () => void): void {
    this.changeListeners.push(fn);
  }

  /**
   * Remember what is in the mailbox now (before a job sends something): those emails are never used for it.
   * `keep`: jobs already set aside for their email; a new email that fits one of them stays new for it
   * (else priming would swallow an email that came between two checks).
   * `pressedAt`: when the job pressed Submit (it does not wait for a slow Outlook): a folder read after that keeps the
   * emails received since then (2 min of leeway: Outlook shows minutes) new, so a code sent right away is not lost.
   */
  prime(keep: MailWait[] = [], pressedAt?: () => number | undefined): Promise<number> {
    return this.serial(async () => {
      let n = 0;
      for (const folder of ['inbox', 'junk'] as const) {
        const { items } = await this.list(folder);
        const cut = pressedAt?.();
        for (const m of items) {
          const id = mailId(m);
          if (this.seen.has(id)) continue;
          const w = keep.length ? matchWaiting(m, keep) : null;
          const afterPress = !!cut && !this.fresh && (!m.at || m.at >= cut - 120_000);
          this.seen.set(id, (w || afterPress) && !this.fresh ? Date.now() : 0);
        }
        n += items.length;
      }
      this.fresh = false;
      await this.save();
      return n;
    });
  }

  /**
   * Look for new verification emails for the waiting jobs. Each email goes to the job it fits best; `focus` = the
   * job waiting in place right now (it just sent something): an email that fits no job clearly is most likely its.
   */
  check(waits: MailWait[], focus?: string): Promise<MailHit[]> {
    return this.serial(async () => {
      const hits: MailHit[] = [];
      if (!waits.length) return hits;
      const now = Date.now();
      const oldest = Math.min(...waits.map((w) => w.since));
      const learnOnly = this.fresh;
      // the inbox every time; Junk every few seconds (switching to it and back costs a moment)
      const junk = learnOnly || Date.now() - this.junkAt >= JUNK_EVERY_MS;
      if (junk) this.junkAt = Date.now();
      for (const folder of junk ? (['inbox', 'junk'] as const) : (['inbox'] as const)) {
        const { tabId, items } = await this.list(folder);
        for (const m of items) if (!this.seen.has(mailId(m))) this.seen.set(mailId(m), learnOnly ? 0 : now);
        if (learnOnly) continue;
        for (const m of items) {
          const id = mailId(m);
          const first = this.seen.get(id) ?? 0;
          if (!first || first < oldest - 30_000 || this.consumed.has(id)) continue;
          if (m.at && m.at < oldest - TOO_OLD_MS) continue;
          const open = waits.filter((w) => w.since <= first + 30_000 && !hits.some((h) => h.jobId === w.jobId));
          const w = matchWaiting(m, open) ?? (focus && open.length > 1 ? matchWaiting(m, open.filter((x) => x.jobId === focus)) : null);
          if (!w) continue;
          const hit = await this.readHit(tabId, m, w);
          if (!hit) continue;
          hits.push(hit);
          this.opts.log(`Email found for ${w.company}: ${hit.code ? 'code' : 'link'} ("${hit.subject}")`);
        }
      }
      if (learnOnly) {
        this.fresh = false;
        this.opts.log('Outlook: the mailbox was read once to learn what is already there; new emails count from now.');
      }
      await this.save();
      return hits;
    });
  }

  /**
   * An email that is ALREADY in the mailbox (not a new one): the site says "verify your account before you sign in"
   * for an account made in an earlier try, whose verification email came then (Associated Bank 2026-12-07). The
   * newest email of the last `lookBackMs` that fits this job (inbox, then Junk); its link may be one opened before
   * (that did not verify the account), so it is used once more. Null = none.
   */
  findRecent(w: MailWait, lookBackMs = 24 * 3600_000): Promise<MailHit | null> {
    return this.serial(async () => {
      const now = Date.now();
      for (const folder of ['inbox', 'junk'] as const) {
        const { tabId, items } = await this.list(folder);
        for (const m of items) {
          // (the list is newest first) an email shown with its date: not older than the look-back
          if (m.at && m.at < now - lookBackMs) continue;
          const first = this.seen.get(mailId(m));
          if (!m.at && first && first < now - lookBackMs) continue;
          // an older email must name this company / site (not only "a verification email", as a new one may)
          if (!matchWaiting(m, [w]) || mailScore(m, w) < 5) continue;
          const hit = await this.readHit(tabId, m, w, true);
          if (!hit) continue;
          await this.save();
          this.opts.log(`Verification email already in the mailbox for ${w.company}: ${hit.code ? 'code' : 'link'} ("${hit.subject}")`);
          return hit;
        }
      }
      return null;
    });
  }

  /**
   * Open one email and take its link / code for this job. `again`: a link / code used before may be used again
   * (look-back for an account that is still not verified). Null = nothing usable in it.
   */
  private async readHit(tabId: number, m: MailSummary, w: MailWait, again = false): Promise<MailHit | null> {
    const id = mailId(m);
    // a code the list already shows in full ("Your security code is A1B2C3D4"): taken at once, the email is not opened
    if (w.kind === 'code') {
      const code = codeInPreview(m, w.codeLength);
      if (code && (again || !this.used.has(`code:${code}`))) {
        this.consumed.add(id);
        this.used.add(`code:${code}`);
        return { jobId: w.jobId, subject: m.subject.slice(0, 120), code };
      }
    }
    const r = await this.send<{ ok: boolean; mail: MailBody | null }>(tabId, { type: 'mail-open', key: m.key, stamp: m.stamp });
    const body = r?.mail;
    if (!body) return null;
    const all = `${body.subject}\n${body.text}`;
    let link = extractLink(body, w.host);
    let code = extractCode(all, w.codeLength);
    // the rules found nothing: DeepSeek reads the email with its link addresses hidden ([LINK 1]…) and
    // answers the link NUMBER (or the code), so the one-time address never leaves the browser
    if (!link && !code && this.opts.ask && !this.aiTried.has(id)) {
      this.aiTried.add(id);
      const masked = maskMail(body);
      if (masked.links.length || /\d{4,}/.test(masked.text) || (w.kind === 'code' && /code|passcode/i.test(masked.text))) {
        this.opts.log(`Asking DeepSeek which part of "${m.subject.slice(0, 60)}" is the ${w.kind === 'code' ? 'code' : 'verification link'}…`);
        const got = readMailReply(await this.opts.ask(mailQuestion(masked, w.kind), w.jobId).catch(() => null), masked);
        link = got?.link ?? null;
        code = got?.code ?? null;
      }
    }
    // a link to another company's site on the same job platform (DeepSeek's pick too): another application's email
    if (link && otherTenantLink(link, w.host)) link = null;
    // a code / link used before (the same email again, or a copy of it) is never used twice (except `again`)
    if (!again && code && this.used.has(`code:${code}`)) code = null;
    if (!again && link && this.used.has(`link:${link}`)) link = null;
    // the site may send a code where we expected a link, or the other way round
    const hit: MailHit = { jobId: w.jobId, subject: m.subject.slice(0, 120) };
    if (w.kind === 'code' ? code : link) {
      if (w.kind === 'code') hit.code = code!;
      else hit.link = link!;
    } else if (link) hit.link = link;
    else if (code) hit.code = code;
    else return null;
    this.consumed.add(id);
    this.used.add(hit.code ? `code:${hit.code}` : `link:${hit.link}`);
    return hit;
  }
}
