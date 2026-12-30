/** Small DOM helpers shared by the form reader, filler, tooltip and train mode. */

/** Our own page UI lives inside an element with this attribute; the reader skips it. */
export const OWN_UI_ATTR = 'data-rh-ui';

export function isOwnUi(el: Element | null): boolean {
  return !!el?.closest(`[${OWN_UI_ATTR}]`);
}

export function textOf(el: Element | null | undefined): string {
  if (!el) return '';
  const t = (el as HTMLElement).innerText ?? el.textContent ?? '';
  return t.replace(/\s+/g, ' ').trim();
}

/** Visible on screen (or at least laid out). In tests (no layout) everything counts as visible. */
export function isVisible(el: Element): boolean {
  const h = el as HTMLElement;
  if (h.hidden) return false;
  if (el.closest('[aria-hidden="true"]') && !el.closest('[role="dialog"]')) return false;
  const win = el.ownerDocument.defaultView;
  if (!win) return true;
  const st = win.getComputedStyle(h);
  if (st.display === 'none' || st.visibility === 'hidden') return false;
  const r = h.getBoundingClientRect?.();
  if (!r) return true;
  // happy-dom / jsdom: no layout, all zero -> treat as visible
  if (r.width === 0 && r.height === 0 && r.top === 0 && r.left === 0 && !layoutAvailable(el.ownerDocument)) return true;
  return r.width > 0 && r.height > 0;
}

let layoutCache: { doc: Document; ok: boolean } | null = null;
function layoutAvailable(doc: Document): boolean {
  if (layoutCache?.doc === doc) return layoutCache.ok;
  const r = doc.body?.getBoundingClientRect?.();
  const ok = !!r && (r.width > 0 || r.height > 0);
  layoutCache = { doc, ok };
  return ok;
}

/** The custom element a shadow-DOM element is drawn inside, or null when it is in the page itself. */
export function hostOf(el: Element): Element | null {
  const root = el.getRootNode?.() as (Node & { host?: Element }) | undefined;
  return (root && root !== el.ownerDocument && root.host) || null;
}

/**
 * The element above this one, CROSSING the shadow boundary: at the top of a shadow root the custom element it is
 * drawn inside. A design system draws its field inside a shadow root (SmartRecruiters' <spl-input>: the real
 * <input role="combobox"> with the question's words left outside, in the page), so a walk that stops at the
 * boundary finds no label at all and the question is read as "(no label)" (2026-12-30).
 */
export function parentOf(el: Element): Element | null {
  return el.parentElement ?? hostOf(el);
}

/** `closest`, but it carries on into the page when it reaches the top of a shadow root. */
export function closestAcross(el: Element, sel: string): Element | null {
  for (let e: Element | null = el; e; e = hostOf(e)) {
    const hit = e.closest(sel);
    if (hit) return hit;
  }
  return null;
}

/**
 * The element with this id, looked for in the control's OWN tree first (a design system keeps its menu inside the
 * same shadow root, where `document.getElementById` never finds it), then in the page.
 */
export function byId(el: Element, id: string): Element | null {
  for (let node: Node | null = el; node; node = (node as Element).parentElement ?? hostOf(node as Element)) {
    const root = (node as Element).getRootNode?.() as (Document | ShadowRoot) | undefined;
    const hit = root && 'getElementById' in root ? root.getElementById(id) : null;
    if (hit) return hit;
    const host = root && root !== el.ownerDocument ? (root as ShadowRoot).host : null;
    if (!host) break;
    node = host;
  }
  return el.ownerDocument.getElementById(id);
}

/** All elements matching `sel`, also inside open shadow roots. */
export function deepQueryAll<T extends Element = Element>(root: Document | Element | ShadowRoot, sel: string): T[] {
  const out: T[] = [];
  const visit = (node: Document | Element | ShadowRoot) => {
    node.querySelectorAll<T>(sel).forEach((e) => out.push(e));
    node.querySelectorAll('*').forEach((e) => {
      if (e.shadowRoot) visit(e.shadowRoot);
    });
  };
  visit(root);
  return out;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Wait until `fn` returns something truthy (or time runs out). */
export async function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs = 1500, stepMs = 60): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(stepMs);
  }
}

export function center(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** Click the way a user does: pointer + mouse events, then click. React-Select opens on mousedown. */
export function humanClick(el: Element): void {
  const h = el as HTMLElement;
  h.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  const { x, y } = center(el);
  const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: el.ownerDocument.defaultView };
  const PE = el.ownerDocument.defaultView?.PointerEvent ?? MouseEvent;
  el.dispatchEvent(new PE('pointerdown', { ...base, pointerType: 'mouse', isPrimary: true } as PointerEventInit));
  el.dispatchEvent(new MouseEvent('mousedown', base));
  h.focus?.({ preventScroll: true });
  el.dispatchEvent(new PE('pointerup', { ...base, pointerType: 'mouse', isPrimary: true } as PointerEventInit));
  el.dispatchEvent(new MouseEvent('mouseup', base));
  el.dispatchEvent(new MouseEvent('click', base));
}

const KEY_CODES: Record<string, number> = { Escape: 27, Enter: 13, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Backspace: 8, ' ': 32 };

export function pressKey(el: Element, key: string, code = key): void {
  const opts = { key, code, bubbles: true, cancelable: true, composed: true };
  // (widgets that check the old key number, Workday's lists: Escape = 27; a script event has none of its own)
  const kc = KEY_CODES[key];
  for (const type of ['keydown', 'keyup']) {
    const ev = new KeyboardEvent(type, opts);
    if (kc) for (const p of ['keyCode', 'which']) Object.defineProperty(ev, p, { get: () => kc });
    el.dispatchEvent(ev);
  }
}

/** Set an input value so React / Vue / Angular notice it (native setter + input/change events). */
export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = Object.getPrototypeOf(el) as object;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc?.set) desc.set.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

/** Type into a field character by character events + final value (for search-as-you-type widgets). */
export function typeText(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  el.focus();
  setNativeValue(el, '');
  let v = '';
  for (const ch of text) {
    v += ch;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value');
    if (desc?.set) desc.set.call(el, v);
    else el.value = v;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: ch, inputType: 'insertText' }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
  }
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Does this look like a random id (react-select-3-input, uuid…)? Such ids change on every load. */
export function looksRandom(id: string): boolean {
  return /\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}|:r\d|^react-select-\d|^mui-\d|^headlessui|^radix-|_[a-z0-9]{6,}$/i.test(id);
}

export function cssEscape(s: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

/** The upload box around a file input (stops before it would hold another file input). */
export function uploadZone(input: HTMLInputElement): Element {
  let zone: Element = input.parentElement ?? input;
  for (let i = 0, cur = zone.parentElement; cur && i < 5; i++, cur = cur.parentElement) {
    if (cur.tagName === 'FORM' || cur === cur.ownerDocument.body) break;
    if (Array.from(cur.querySelectorAll('input[type="file"]')).some((x) => x !== input)) break;
    zone = cur;
    if (textOf(cur).length > 20) break;
  }
  return zone;
}

/** The upload box already shows an uploaded file ("Resume.pdf", "Successfully Uploaded"). */
export function zoneHasFile(zone: Element, fileName?: string): boolean {
  const t = textOf(zone);
  if (fileName && t.includes(fileName.replace(/\.[a-z]+$/i, ''))) return true;
  return /\w\.(pdf|docx?|rtf|txt|odt)\b/i.test(t) || /successfully uploaded|upload(ed)? complete|we('ve| have) received your (resume|cv|file)/i.test(t);
}

/** The file an upload field holds now: the input's own file, else the name the site shows in its box ('' = none). */
export function fileShown(input: HTMLInputElement): string {
  const own = input.files?.[0]?.name;
  if (own) return own;
  if (!input.isConnected) return '';
  const zone = uploadZone(input);
  // a real file name: "Brian Rogers Resume.pdf" (never the hint "Attach resume as .pdf, .doc…")
  const m = textOf(zone).match(/(?:^|[\s:>])([\w()[\]'&+-][\w ()[\]'&+.-]{0,78}?\w\.(pdf|docx?|rtf|txt|odt))\b/i);
  return m ? m[1]!.trim() : '';
}
