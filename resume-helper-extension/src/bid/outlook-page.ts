/**
 * Outlook on the web (outlook.live.com / outlook.office.com), read in the bidder's own logged-in tab:
 * the account shown, the message list, and one opened message (text + links). Read only: nothing is
 * deleted, moved, sent or stored.
 *
 * - Every list item gets a `stamp` (its time + a fingerprint of what the list shows): Outlook groups emails with the
 *   same subject into ONE conversation item, so a new code ("Resend", or the same "Verify your email" subject from
 *   another site) arrives in an item that is already known; its stamp changes, so it is seen as new.
 * - A conversation with several open messages: the one the list item previews (the newest) is read.
 * - Folders are switched inside the page (a click on Inbox / Junk Email), not by loading Outlook again.
 * - Inbox with "Focused / Other" tabs: both are read (verification emails from new senders often land in Other).
 */
import type { MailBody, MailSummary } from 'resume-helper-shared';

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

const textOf = (el: Element | null | undefined) => ((el as HTMLElement | null)?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const plainSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A pause Chrome does not stretch. The pinned Outlook tab is always in the background, and Chrome slows the timers of
 * a hidden tab: after 5 minutes hidden, a chain of short waits runs only ONCE A MINUTE. Every step of reading Outlook
 * (switch folder, wait for the list, open the email) took up to a minute that way. While the tab is hidden, the
 * extension's background (whose timers run on time) ends the pause instead.
 */
export function sleep(ms: number): Promise<void> {
  const rt = (globalThis as { chrome?: typeof chrome }).chrome?.runtime;
  if (globalThis.document?.hidden && rt?.id && typeof rt.sendMessage === 'function') {
    return rt.sendMessage({ type: 'mail-tick', ms }).then(
      (r: { ok?: boolean } | undefined) => (r?.ok ? undefined : plainSleep(ms)),
      () => plainSleep(ms)
    );
  }
  return plainSleep(ms);
}

async function waitFor<T>(fn: () => T | null | undefined | false, ms: number, step = 200): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

function press(el: Element) {
  (el as HTMLElement).scrollIntoView?.({ block: 'center' });
  for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: el.ownerDocument.defaultView }));
}

/** Outlook asks to sign in (or shows the Microsoft login page). */
export function needsLogin(doc: Document): boolean {
  if (/login\.(live|microsoftonline)\.com/i.test(doc.location.hostname)) return true;
  const t = textOf(doc.body).slice(0, 3000);
  return !doc.querySelector('[role="listbox"], [role="tree"]') && /\bsign in\b|create free account|pick an account/i.test(t);
}

/** Email addresses this Outlook page shows for the logged-in account. */
export function accountEmails(doc: Document): string[] {
  const out = new Set<string>();
  const add = (s: string | null | undefined) => {
    for (const m of (s ?? '').match(EMAIL_RE) ?? []) out.add(m.toLowerCase());
  };
  for (const el of Array.from(doc.querySelectorAll('#mectrl_currentAccount_secondary, [id*="mectrl" i], [data-testid*="mectrl" i]'))) add(textOf(el));
  // folder pane: the mailbox root is named after the address
  for (const el of Array.from(doc.querySelectorAll('[role="tree"] [title], [role="treeitem"][title], [role="tree"] [aria-label]'))) {
    add(el.getAttribute('title'));
    add(el.getAttribute('aria-label'));
  }
  for (const el of Array.from(doc.querySelectorAll('button[aria-label*="account" i], [aria-label^="Account manager" i]'))) add(el.getAttribute('aria-label'));
  add(doc.title);
  return [...out];
}

function listItems(doc: Document): Element[] {
  const list = doc.querySelector('[role="listbox"][aria-label*="message" i], [role="listbox"][aria-label*="mail" i], [role="grid"][aria-label*="message" i]') ?? doc.querySelector('[role="listbox"]');
  if (!list) return [];
  const items = Array.from(list.querySelectorAll('[role="option"], [role="row"], [data-convid]'));
  // one entry per message: the outermost item element
  return items.filter((e) => !items.some((o) => o !== e && o.contains(e)));
}

function itemKey(el: Element): string {
  return el.getAttribute('data-convid') || el.getAttribute('data-item-id') || el.id || el.getAttribute('aria-label') || textOf(el).slice(0, 200);
}

/** The received time Outlook puts on the item's time (its tooltip has the full date): "Mon 11/24/2026 12:38 PM". */
function itemTime(el: Element): string {
  for (const t of Array.from(el.querySelectorAll('[title]'))) {
    const v = (t.getAttribute('title') ?? '').trim();
    if (v.length <= 48 && /\d{1,2}:\d{2}/.test(v) && /\d{4}|\d{1,2}\/\d{1,2}|\b(mon|tue|wed|thu|fri|sat|sun)/i.test(v) && !v.includes('@')) return v;
  }
  return '';
}

/** The item's text without times / dates ("12:38 PM" becomes "Mon 12:38 PM" as days pass) or read marks. */
export function stableText(s: string): string {
  return s
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\s*([ap]\.?m\.?)?/gi, ' ')
    .replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\b(today|yesterday)\b|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b|\b\d{4}-\d{2}-\d{2}\b/gi, ' ')
    .replace(/\b(unread|flagged|pinned)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

/** FNV-1a: a short fingerprint. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** This one message in the list: changes when a new email joins the conversation, not when it is read. */
export function itemStamp(el: Element): string {
  return `${itemTime(el)}#${hash(stableText(textOf(el)))}`;
}

function itemAt(el: Element): number | undefined {
  const t = Date.parse(itemTime(el).replace(/^[a-z]{3,9},?\s+/i, ''));
  return Number.isFinite(t) ? t : undefined;
}

export function summarize(el: Element): MailSummary {
  const fromEl = el.querySelector('[title*="@"]') ?? el.querySelector('span[title]');
  const from = `${fromEl?.getAttribute('title') ?? ''} ${textOf(fromEl)}`.trim();
  const aria = el.getAttribute('aria-label') ?? '';
  const at = itemAt(el);
  return { key: itemKey(el), from, subject: aria || textOf(el).slice(0, 200), preview: textOf(el).slice(0, 400), stamp: itemStamp(el), ...(at ? { at } : {}) };
}

// ---------------------------------------------------------------- folders

/** The folder the page shows, from its address (/mail/0/, /mail/0/inbox…, /mail/0/junkemail). */
export function currentFolder(doc: Document): 'inbox' | 'junk' | 'other' {
  const p = doc.location.pathname.toLowerCase();
  if (/^\/mail\/(\d+\/)?junkemail(\/.*)?$/.test(p)) return 'junk';
  if (/^\/mail\/(\d+\/)?(inbox(\/.*)?)?$/.test(p)) return 'inbox';
  return 'other';
}

function folderNode(doc: Document, folder: 'inbox' | 'junk'): Element | null {
  const nodes = Array.from(doc.querySelectorAll('[role="tree"] [role="treeitem"], [role="treeitem"][data-folder-name]'));
  const id = folder === 'inbox' ? 'inbox' : 'junkemail';
  const byId = nodes.find((n) => (n.getAttribute('data-folder-name') ?? '').toLowerCase() === id);
  if (byId) return byId;
  const name = folder === 'inbox' ? /^inbox\b/i : /^junk( e-?mail)?\b/i;
  return nodes.find((n) => name.test((n.getAttribute('title') || n.getAttribute('aria-label') || textOf(n)).trim())) ?? null;
}

/** Show a folder by clicking it in the folder pane (no page load). False = not found: load its address instead. */
export async function openFolder(doc: Document, folder: 'inbox' | 'junk'): Promise<boolean> {
  if (currentFolder(doc) === folder) return true;
  const node = folderNode(doc, folder);
  if (!node) return false;
  const before = listSig(doc);
  press(node);
  if (!(await waitFor(() => currentFolder(doc) === folder, 6000, 100))) return false;
  // the list of the new folder (not the old one still on screen)
  await waitFor(() => listSig(doc) !== before || emptyFolder(doc), 2500, 100);
  return true;
}

/** Inbox "Focused" / "Other" tabs (Focused Inbox is on), or null. */
function inboxTabs(doc: Document): { focused: Element; other: Element } | null {
  const tabs = Array.from(doc.querySelectorAll('[role="tab"], [role="tablist"] button'));
  // "Other 3": a count of new emails may follow the name
  const named = (t: Element, re: RegExp) => {
    const s = (textOf(t) || t.getAttribute('name') || '').trim();
    return s.length <= 20 && re.test(s);
  };
  const focused = tabs.find((t) => named(t, /^focused\b/i));
  const other = tabs.find((t) => named(t, /^other\b/i));
  return focused && other ? { focused, other } : null;
}

const selected = (t: Element) => t.getAttribute('aria-selected') === 'true' || t.getAttribute('aria-pressed') === 'true' || /\bis-?selected\b|\bselected\b/i.test(t.getAttribute('class') ?? '');

const listSig = (doc: Document) => listItems(doc).map((e) => `${itemKey(e)}#${itemStamp(e)}`).join('|');

/** Switch the Focused / Other tab: only as long as the switch takes (an unchanged list is fine). */
async function showTab(doc: Document, tab: Element): Promise<void> {
  if (selected(tab)) return;
  const before = listSig(doc);
  press(tab);
  await waitFor(() => selected(tab), 2000, 100);
  await waitFor(() => listSig(doc) !== before, 1200, 100);
  await sleep(200);
}

/** The folder shows "nothing here" instead of a list (an empty Junk folder). */
function emptyFolder(doc: Document): boolean {
  const main = doc.querySelector('[role="main"]') ?? doc.body;
  return /nothing in (this )?folder|folder is empty|all done for the day|no (new )?(messages|items|email)|nothing to show|this folder has no/i.test(textOf(main).slice(0, 2000));
}

/**
 * Watch the message list: `onChange` runs (at most once a second) when an email shows up or changes, so a waiting
 * job hears about its email at once instead of at the next look.
 */
export function watchList(doc: Document, onChange: () => void): () => void {
  let last = listSig(doc);
  let pending = false;
  const look = () => {
    pending = false;
    const now = listSig(doc);
    if (now === last) return;
    last = now;
    onChange();
  };
  // (the pause before the look is not stretched in the hidden tab either)
  const obs = new MutationObserver(() => {
    if (pending) return;
    pending = true;
    void sleep(400).then(look);
  });
  obs.observe(doc.body, { childList: true, subtree: true, characterData: true });
  return () => obs.disconnect();
}

// ---------------------------------------------------------------- list + open

/** The newest messages of the open folder (waits for the list to show). Inbox: Focused and Other. */
export async function listMail(doc: Document, max = 30, waitMs = 12_000): Promise<{ login: boolean; items: MailSummary[] }> {
  if (needsLogin(doc)) return { login: true, items: [] };
  // a page already up (its folder pane is there) answers at once: the long wait is only for a page still loading
  const up = !!doc.querySelector('[role="tree"]');
  await waitFor(() => listItems(doc).length > 0 || doc.querySelector('[role="listbox"]') || emptyFolder(doc) || needsLogin(doc), up ? Math.min(waitMs, 3000) : waitMs, 100);
  if (needsLogin(doc)) return { login: true, items: [] };
  // a list still filling: a short moment (an empty folder says so and is not waited for)
  if (!listItems(doc).length && !emptyFolder(doc)) await waitFor(() => listItems(doc).length > 0 || emptyFolder(doc), up ? 800 : 2500, 100);
  const tabs = currentFolder(doc) === 'inbox' ? inboxTabs(doc) : null;
  if (!tabs) return { login: false, items: listItems(doc).slice(0, max).map(summarize) };
  const out = new Map<string, MailSummary>();
  const wasOther = selected(tabs.other);
  for (const tab of wasOther ? [tabs.other, tabs.focused] : [tabs.focused, tabs.other]) {
    await showTab(doc, tab);
    for (const m of listItems(doc).slice(0, max).map(summarize)) out.set(`${m.key}|${m.stamp}`, m);
  }
  if (!wasOther) await showTab(doc, tabs.focused); // leave it as the bidder had it
  return { login: false, items: [...out.values()] };
}

function bodyRoots(doc: Document): Element[] {
  const all = Array.from(doc.querySelectorAll('[aria-label="Message body"], [id^="UniqueMessageBody"], div[role="document"], [data-testid="message-body"]'));
  return all.filter((e) => !all.some((o) => o !== e && o.contains(e)));
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Of the open message bodies (a conversation can show several), the one the list item previews: the item shows
 * the NEWEST message's first words. None matches: the first (Outlook shows the newest on top).
 */
export function newestBody<T>(bodies: Array<{ el: T; text: string }>, itemText: string): T | null {
  if (bodies.length <= 1) return bodies[0]?.el ?? null;
  const item = words(itemText);
  let best: { el: T; n: number } | null = null;
  for (const b of bodies) {
    const t = words(b.text);
    // how much of this body's start the list item shows (in steps of 8 characters, up to 80)
    let n = 0;
    for (let len = 16; len <= Math.min(80, t.length); len += 8) {
      if (item.includes(t.slice(0, len))) n = len;
      else break;
    }
    if (!best || n > best.n) best = { el: b.el, n };
  }
  return best && best.n > 0 ? best.el : bodies[0]!.el;
}

/** Open one message (click it in the list) and read its text + links. */
export async function openMail(doc: Document, key: string, stamp?: string): Promise<MailBody | null> {
  const find = () => {
    const items = listItems(doc).filter((e) => itemKey(e) === key);
    return (stamp && items.find((e) => itemStamp(e) === stamp)) || items[0] || null;
  };
  let item = find();
  // Focused Inbox: the email may sit on the other tab
  const tabs = !item && currentFolder(doc) === 'inbox' ? inboxTabs(doc) : null;
  if (tabs) {
    await showTab(doc, selected(tabs.focused) ? tabs.other : tabs.focused);
    item = find();
  }
  if (!item) return null;
  const summary = summarize(item);
  const itemText = textOf(item);
  const before = bodyRoots(doc).map((b) => textOf(b)).join('\u0001');
  press(item);
  const opened = await waitFor(() => {
    const list = bodyRoots(doc);
    const now = list.map((b) => textOf(b)).join('\u0001');
    return list.length && now !== before && now.length > 0 ? list : null;
  }, 10_000);
  if (!opened) return null;
  await sleep(600); // images / late parts of the body
  const body = newestBody(
    bodyRoots(doc).map((el) => ({ el, text: textOf(el) })),
    itemText
  );
  if (!body) return null;
  const links = Array.from(body.querySelectorAll('a[href]')).map((a) => ({ href: (a as HTMLAnchorElement).href, text: textOf(a) || a.getAttribute('title') || '' }));
  const text = ((body as HTMLElement).innerText ?? body.textContent ?? '').slice(0, 20_000);
  return { ...summary, text, links };
}
