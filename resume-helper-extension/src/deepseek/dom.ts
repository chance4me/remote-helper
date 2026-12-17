/**
 * DOM functions for the DeepSeek page. Pure: everything takes a Document, so it can be tested
 * with a fake page (happy-dom). Used only by the deepseek content script.
 */
import { SELECTORS, TEXT } from './config';

export interface PageState {
  url: string;
  loggedOut: boolean;
  captcha: boolean;
  inputFound: boolean;
  inputLength: number;
  sendFound: boolean;
  sendEnabled: boolean;
  stopFound: boolean;
  generating: boolean;
  /** Assistant answers on the page (all). */
  assistantCount: number;
  /** Text length / hash of answers after the baseline (this run only). */
  lastLength: number;
  lastHash: string;
  lastPreview: string;
  continueVisible: boolean;
  busy: boolean;
  limit: boolean;
  networkError: boolean;
  refusal: boolean;
  modes: { thinking: boolean | null; search: boolean | null };
}

export interface ModeResult {
  thinking: boolean | null;
  search: boolean | null;
  changed: string[];
  unknown: string[];
}

type El = HTMLElement;

function win(doc: Document): Window & typeof globalThis {
  return doc.defaultView as Window & typeof globalThis;
}

export function isVisible(el: Element | null | undefined): el is El {
  if (!el || !el.isConnected) return false;
  if ((el as El).closest?.('[hidden],[aria-hidden="true"]')) return false;
  const w = el.ownerDocument.defaultView;
  let node: Element | null = el;
  for (let i = 0; node && i < 12; i += 1) {
    const style = w?.getComputedStyle(node);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    node = node.parentElement;
  }
  return true;
}

function queryAllVisible(root: ParentNode, selectors: readonly string[]): El[] {
  const out: El[] = [];
  const seen = new Set<Element>();
  for (const sel of selectors) {
    let found: NodeListOf<Element>;
    try {
      found = root.querySelectorAll(sel);
    } catch {
      continue;
    }
    for (const el of found) {
      if (!seen.has(el) && isVisible(el)) {
        seen.add(el);
        out.push(el as El);
      }
    }
  }
  return out;
}

function queryFirstVisible(root: ParentNode, selectors: readonly string[]): El | null {
  for (const sel of selectors) {
    let found: NodeListOf<Element>;
    try {
      found = root.querySelectorAll(sel);
    } catch {
      continue;
    }
    for (const el of found) if (isVisible(el)) return el as El;
  }
  return null;
}

function shortText(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function isDisabled(el: El): boolean {
  return el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled === true || /\bdisabled\b/i.test(String(el.className));
}

// ---------------------------------------------------------------- input / composer

export function findInput(doc: Document): El | null {
  return queryFirstVisible(doc, SELECTORS.input);
}

function readInput(el: El): string {
  if (el instanceof win(el.ownerDocument).HTMLTextAreaElement || el instanceof win(el.ownerDocument).HTMLInputElement) {
    return (el as HTMLTextAreaElement).value;
  }
  return el.innerText ?? el.textContent ?? '';
}

/** The area around the chat box that holds the send / stop button. */
function composerRoot(input: El): El {
  let node: El | null = input;
  for (let i = 0; node && i < 6; i += 1) {
    const parent: El | null = node.parentElement;
    if (!parent) break;
    if (parent.querySelector('[role="button"], button')) return parent;
    node = parent;
  }
  return input.parentElement ?? input;
}

function composerButtons(doc: Document): El[] {
  const input = findInput(doc);
  if (!input) return [];
  return queryAllVisible(composerRoot(input), ['div[role="button"]', 'button']);
}

/** Square icon = stop; arrow icon = send (the old extension found this works on DeepSeek). */
function iconLooksLikeStop(el: El): boolean {
  const label = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`.toLowerCase();
  if (/stop|cancel|abort|停止/.test(label)) return true;
  if (/send|submit|发送/.test(label)) return false;
  const svg = el.querySelector('svg');
  if (!svg) return false;
  return !!svg.querySelector('rect') && !svg.querySelector('polyline, polygon') && !/arrow|send/i.test(svg.outerHTML);
}

export function findStopButton(doc: Document): El | null {
  const direct = queryFirstVisible(doc, SELECTORS.stopButton);
  if (direct) return direct;
  const buttons = composerButtons(doc);
  const last = buttons[buttons.length - 1];
  return last && iconLooksLikeStop(last) ? last : null;
}

export function findSendButton(doc: Document): El | null {
  const direct = queryFirstVisible(doc, SELECTORS.sendButton);
  if (direct) return direct;
  const buttons = composerButtons(doc).filter((b) => b.querySelector('svg') && !iconLooksLikeStop(b));
  return buttons[buttons.length - 1] ?? null;
}

// ---------------------------------------------------------------- messages

function inThink(el: Element): boolean {
  return SELECTORS.thinkContainer.some((sel) => {
    try {
      return !!el.closest(sel);
    } catch {
      return false;
    }
  });
}

/** Assistant answers, outermost nodes only, excluding reasoning blocks. */
export function assistantNodes(doc: Document): El[] {
  const all = queryAllVisible(doc, SELECTORS.assistantMessage).filter((el) => !inThink(el));
  return all.filter((el) => !all.some((other) => other !== el && other.contains(el)));
}

function textOf(node: El): string {
  const hasThink = SELECTORS.thinkContainer.some((sel) => {
    try {
      return !!node.querySelector(sel);
    } catch {
      return false;
    }
  });
  if (!hasThink) return (node.innerText || node.textContent || '').trim();
  const clone = node.cloneNode(true) as El;
  for (const sel of SELECTORS.thinkContainer) clone.querySelectorAll(sel).forEach((n) => n.remove());
  return (clone.textContent ?? '').trim();
}

export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

/**
 * Answers that existed before we sent (set by markAnswers). Counting answers by position breaks
 * in a reused chat: DeepSeek loads old messages late and re-renders long chats, so the position of
 * the new answer can shift. With a mark, old answers are matched by element AND by text (with
 * counts): a re-rendered old answer is still old; the same text appearing once more is new.
 */
let mark: { els: WeakSet<Element>; counts: Map<string, number> } | null = null;

export function markAnswers(doc: Document): number {
  const nodes = assistantNodes(doc);
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const h = hashText(textOf(n));
    counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  mark = { els: new WeakSet(nodes), counts };
  return nodes.length;
}

export function clearMark(): void {
  mark = null;
}

/** Answers of this run: after the mark (or after `baseline` by position when there is no mark). baseline < 0 = only the last answer. */
export function newAnswerNodes(doc: Document, baseline: number): El[] {
  const nodes = assistantNodes(doc);
  if (baseline < 0) return nodes.slice(-1);
  if (!mark) return nodes.slice(baseline);
  const left = new Map(mark.counts);
  const els = mark.els;
  return nodes.filter((n) => {
    const h = hashText(textOf(n));
    const c = left.get(h) ?? 0;
    if (c > 0) {
      left.set(h, c - 1);
      return false;
    }
    return !els.has(n);
  });
}

function answerText(doc: Document, baseline: number): string {
  return newAnswerNodes(doc, baseline)
    .map(textOf)
    .filter(Boolean)
    .join('\n\n');
}

function noticeText(doc: Document): string {
  return queryAllVisible(doc, SELECTORS.notices)
    .map(shortText)
    .filter((t) => t.length < 300)
    .join(' | ');
}

function findButtonByText(doc: Document, re: RegExp): El | null {
  for (const el of queryAllVisible(doc, SELECTORS.clickable)) {
    const t = shortText(el);
    if (t && t.length <= 40 && re.test(t)) return el;
  }
  return null;
}

// ---------------------------------------------------------------- login / checks

export function isCaptcha(doc: Document): boolean {
  if (queryFirstVisible(doc, SELECTORS.captcha)) return true;
  const body = (doc.body?.textContent ?? '').slice(0, 3000);
  return TEXT.captchaWords.test(body) && !findInput(doc);
}

export function isLoggedOut(doc: Document): boolean {
  const path = doc.location?.pathname ?? '';
  if (TEXT.loginPath.test(path)) return true;
  if (findInput(doc)) return false;
  if (queryFirstVisible(doc, ['input[type="password"]'])) return true;
  return !!findButtonByText(doc, TEXT.loginWords);
}

// ---------------------------------------------------------------- modes (DeepThink / Search)

function toggleState(el: El): boolean | null {
  for (const attr of ['aria-pressed', 'aria-checked', 'aria-selected']) {
    const v = el.getAttribute(attr);
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  const ds = el.getAttribute('data-state') ?? el.getAttribute('data-checked');
  if (ds) return /^(on|checked|active|true|selected)$/i.test(ds);
  const cls = String(el.className ?? '');
  if (/toggle|switch|chip/i.test(cls)) return /(^|[\s_-])(selected|active|checked|on)([\s_-]|$)/i.test(cls);
  return null;
}

function findToggle(doc: Document, re: RegExp): El | null {
  return findButtonByText(doc, re);
}

export function readModes(doc: Document): { thinking: boolean | null; search: boolean | null } {
  const t = findToggle(doc, TEXT.thinkingToggle);
  const s = findToggle(doc, TEXT.searchToggle);
  return { thinking: t ? toggleState(t) : null, search: s ? toggleState(s) : null };
}

/** Turn DeepThink / Search on or off. Unknown state = left alone (reported as unknown). */
export function setModes(doc: Document, want: { thinking: boolean; search: boolean }): ModeResult {
  const result: ModeResult = { thinking: null, search: null, changed: [], unknown: [] };
  for (const [key, re] of [
    ['thinking', TEXT.thinkingToggle],
    ['search', TEXT.searchToggle]
  ] as const) {
    const el = findToggle(doc, re);
    if (!el) continue;
    const state = toggleState(el);
    if (state === null) {
      result.unknown.push(key);
      continue;
    }
    if (state !== want[key]) {
      el.click();
      result.changed.push(key);
      result[key] = toggleState(el);
    } else {
      result[key] = state;
    }
  }
  return result;
}

// ---------------------------------------------------------------- actions

/** Put text into the chat box without using the clipboard. Read back to verify. */
export function fillInput(doc: Document, text: string): { ok: boolean; length: number; reason?: string } {
  const el = findInput(doc);
  if (!el) return { ok: false, length: 0, reason: 'INPUT_NOT_FOUND' };
  const w = win(doc);
  const want = text.replace(/\r\n?/g, '\n');
  const matches = () => {
    const got = readInput(el).replace(/\r\n?/g, '\n');
    return got.length === want.length && got.slice(0, 50) === want.slice(0, 50) && got.slice(-50) === want.slice(-50);
  };
  el.focus();
  if (el instanceof w.HTMLTextAreaElement || el instanceof w.HTMLInputElement) {
    const proto = el instanceof w.HTMLTextAreaElement ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, want);
    else (el as HTMLTextAreaElement).value = want;
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
  } else {
    el.textContent = want;
    el.dispatchEvent(new w.InputEvent('input', { bubbles: true, inputType: 'insertText', data: want }));
  }
  if (matches()) return { ok: true, length: want.length };

  // Fallback for editors that ignore the value setter.
  try {
    el.focus();
    (el as HTMLTextAreaElement).select?.();
    doc.execCommand?.('selectAll', false);
    doc.execCommand?.('insertText', false, want);
  } catch {
    // ignore
  }
  return matches() ? { ok: true, length: want.length } : { ok: false, length: readInput(el).length, reason: 'INPUT_FAILED' };
}

export function clickSend(doc: Document): { clicked: boolean; reason?: string } {
  const btn = findSendButton(doc);
  if (!btn) return { clicked: false, reason: 'send button not found' };
  if (isDisabled(btn)) return { clicked: false, reason: 'send button disabled' };
  btn.click();
  return { clicked: true };
}

export function pressEnter(doc: Document): void {
  const el = findInput(doc);
  if (!el) return;
  const w = win(doc);
  el.focus();
  for (const type of ['keydown', 'keypress', 'keyup']) {
    el.dispatchEvent(new w.KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  }
}

export function clickStop(doc: Document): boolean {
  const btn = findStopButton(doc);
  if (!btn) return false;
  btn.click();
  return true;
}

export function clickContinue(doc: Document): boolean {
  const btn = findButtonByText(doc, TEXT.continueButton);
  if (!btn) return false;
  btn.click();
  return true;
}

// ---------------------------------------------------------------- read

export function readAnswer(doc: Document, baseline: number): { text: string; codeBlocks: string[] } {
  const nodes = newAnswerNodes(doc, baseline);
  const codeBlocks: string[] = [];
  for (const n of nodes) {
    n.querySelectorAll('pre').forEach((pre) => {
      if (inThink(pre)) return;
      const t = (pre.textContent ?? '').trim();
      if (t) codeBlocks.push(t);
    });
  }
  return { text: answerText(doc, baseline), codeBlocks };
}

export function inspect(doc: Document, baseline: number): PageState {
  const input = findInput(doc);
  const send = findSendButton(doc);
  const stop = findStopButton(doc);
  const nodes = assistantNodes(doc);
  const text = answerText(doc, baseline);
  const notices = noticeText(doc);
  const shortAnswer = text.length < 400 ? text : '';
  const checkText = `${notices} ${shortAnswer}`;
  const loggedOut = isLoggedOut(doc);
  return {
    url: doc.location?.href ?? '',
    loggedOut,
    captcha: !loggedOut && isCaptcha(doc),
    inputFound: !!input,
    inputLength: input ? readInput(input).length : 0,
    sendFound: !!send,
    sendEnabled: !!send && !isDisabled(send),
    stopFound: !!stop,
    generating: !!stop,
    assistantCount: nodes.length,
    lastLength: text.length,
    lastHash: hashText(text),
    lastPreview: text.slice(0, 80),
    continueVisible: !!findButtonByText(doc, TEXT.continueButton),
    busy: TEXT.busy.test(checkText),
    limit: TEXT.limit.test(checkText),
    networkError: TEXT.network.test(notices),
    refusal: !!shortAnswer && !shortAnswer.includes('{') && TEXT.refusal.test(shortAnswer),
    modes: readModes(doc)
  };
}

/** Page HTML without scripts, for debugging selectors. */
export function snapshot(doc: Document): string {
  const clone = doc.documentElement.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('script, noscript, link[rel="preload"], link[rel="modulepreload"]').forEach((n) => n.remove());
  const html = `<!DOCTYPE html>\n${clone.outerHTML}`;
  return html.length > 7_500_000 ? html.slice(0, 7_500_000) : html;
}
