/**
 * Stable element signatures for recipes (Train mode).
 * A signature survives small page changes: it uses id/name/aria/label/type/short path and
 * matches by score, so a class-name change or one extra wrapper doesn't break it.
 */
import { cleanLabel, normText } from 'resume-helper-shared';
import { deepQueryAll, isOwnUi, looksRandom, textOf } from './dom-util';

export interface Sig {
  tag: string;
  id?: string;
  name?: string;
  aria?: string;
  role?: string;
  type?: string;
  /** Nearby label / own text (first 80 chars). */
  text?: string;
  /** tag:nth-of-type path of the last 4 ancestors. */
  path: string;
}

function shortPath(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let i = 0; cur && i < 5; i++, cur = cur.parentElement) {
    const tag = cur.tagName.toLowerCase();
    const parent: Element | null = cur.parentElement;
    const same = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName) : [];
    parts.unshift(same.length > 1 ? `${tag}:${same.indexOf(cur) + 1}` : tag);
  }
  return parts.join('>');
}

function nearText(el: Element): string {
  const h = el as HTMLInputElement;
  const own = h.labels?.[0] ? textOf(h.labels[0]) : '';
  const t = own || el.getAttribute('aria-label') || el.getAttribute('placeholder') || textOf(el);
  return cleanLabel(t).slice(0, 80);
}

export function signatureOf(el: Element): Sig {
  const s: Sig = { tag: el.tagName.toLowerCase(), path: shortPath(el) };
  if (el.id && !looksRandom(el.id)) s.id = el.id;
  const name = el.getAttribute('name');
  if (name && !looksRandom(name)) s.name = name;
  const aria = el.getAttribute('aria-label');
  if (aria) s.aria = aria.slice(0, 120);
  const role = el.getAttribute('role');
  if (role) s.role = role;
  const type = el.getAttribute('type');
  if (type) s.type = type;
  const text = nearText(el);
  if (text) s.text = text;
  return s;
}

export const sigString = (el: Element): string => JSON.stringify(signatureOf(el));

export function parseSig(s: string): Sig | null {
  try {
    const v = JSON.parse(s) as Sig;
    return v && typeof v.tag === 'string' ? v : null;
  } catch {
    return null;
  }
}

function score(want: Sig, el: Element): number {
  const have = signatureOf(el);
  // both have their own stable id and they differ: another element (Greenhouse: the "Location (City)" recipe must
  // never land on the phone's "Country" picker that sits at the same place in the page)
  if (want.id && have.id && want.id !== have.id) return 0;
  if (want.name && have.name && want.name !== have.name && !(want.id && have.id === want.id)) return 0;
  let n = 0;
  if (want.id && have.id === want.id) n += 6;
  if (want.name && have.name === want.name) n += 4;
  if (want.aria && have.aria === want.aria) n += 3;
  if (want.text && have.text && normText(have.text) === normText(want.text)) n += 3;
  if (want.role && have.role === want.role) n += 1;
  if (want.type && have.type === want.type) n += 1;
  if (have.path === want.path) n += 2;
  else if (have.path.split('>').slice(-2).join('>') === want.path.split('>').slice(-2).join('>')) n += 1;
  return n;
}

/** Find the element a signature describes (best score, at least 4 = more than just the path). */
export function findBySig(doc: Document, sigStr: string): Element | null {
  const want = parseSig(sigStr);
  if (!want) return null;
  let best: { el: Element; s: number } | null = null;
  for (const el of deepQueryAll(doc, want.tag)) {
    if (isOwnUi(el)) continue;
    const s = score(want, el);
    if (s >= 4 && (!best || s > best.s)) best = { el, s };
  }
  return best?.el ?? null;
}
