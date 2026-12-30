/**
 * FILLER: puts answers into the page, one field at a time, and CHECKS every field afterwards.
 * First the normal way (events React/Vue/Angular listen to); if the value does not stick,
 * "trusted" input through Chrome (real clicks / typing via the debugger), then a red mark.
 */
import { CHECKBOX_OPTIONS, bestSuggestion, isPlaceholderOption, matchOption, normText, sameValue } from 'resume-helper-shared';
import { deepQueryAll, humanClick, isOwnUi, isVisible, pressKey, setNativeValue, sleep, textOf, typeText, uploadZone, waitFor, zoneHasFile } from './dom-util';
import {
  LEVEL_SEP,
  NO_ITEMS,
  clickPromptRow,
  closeDropdown,
  closePrompt,
  closePromptDialog,
  comboDisplay,
  comboRoot,
  findOpenList,
  isBackOption,
  isPromptBox,
  listTexts,
  liveOption,
  openDropdown,
  openPrompt,
  optionTarget,
  promptDialogOf,
  promptDialogSearch,
  promptList,
  promptPopup,
  promptRows,
  promptToTop,
  readListOptions,
  waitOtherLevel,
  watchForList,
  type FieldRef
} from './reader';
import { OTHER_DATE_FORMATS, closeCalendar, dateFormatOf, findCalendar, formatDate, isoOf, parseDate, pickInCalendar, showsDate, type Ymd } from './dates';
import { isSourceQuestion } from './rules';

export interface FillAnswer {
  id: string;
  text?: string;
  pick?: string[];
  /** The option texts of `pick` (a dropdown read without opening it has no options of its own to look the keys up). */
  texts?: string[];
  /** Which field this answer is for (the ids are given again on every read of the page): checked before filling. */
  sig?: string;
  label?: string;
}

/** The element (or a box inside it) has the keyboard focus now, also inside shadow roots. Off the page = never. */
export function focusedOn(el: Element): boolean {
  if (!el.isConnected) return false;
  let a: Element | null = el.ownerDocument.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return !!a && (a === el || el.contains(a));
}

/**
 * The page keeps the box's "value" attribute equal to what it holds (React does): seen once a box we filled
 * showed it. Then a box whose attribute stays behind after filling was NOT taken by the site (Rippling's LinkedIn
 * box: it shows the text, but the form state is empty and it is cleared again later).
 */
let attrSync = false;

/** The site took the text into its own state (or the page does not tell). */
export function siteTook(el: HTMLInputElement | HTMLTextAreaElement, attrBefore: string | null): boolean {
  if (!(el instanceof HTMLInputElement) || !el.hasAttribute('value')) return true;
  const attr = el.getAttribute('value') ?? '';
  if (el.value && attr === el.value) {
    if (attr !== attrBefore) attrSync = true; // the page itself moved the attribute: it keeps it in sync
    return true;
  }
  return !attrSync;
}

/** For tests: forget what was learned about the page. */
export function resetPageLearning(): void {
  attrSync = false;
}


export type FillStatus = 'filled' | 'check' | 'failed' | 'skipped';

export interface FillResult {
  id: string;
  status: FillStatus;
  reason?: string;
  /** What the page shows now. */
  value?: string;
}

/** Real input from Chrome (debugger). Optional: tests and pages without it use normal events only. */
export interface Trusted {
  click(el: Element): Promise<boolean>;
  insertText(el: Element, text: string): Promise<boolean>;
  /** Real key presses (keyDown/keyUp per character; "\t" = Tab). */
  keys?(el: Element, text: string): Promise<boolean>;
}

const same = (a: string, b: string) => normText(a) === normText(b);
const contains = (a: string, b: string) => !!normText(b) && normText(a).includes(normText(b));

function stateOn(el: Element): boolean | null {
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) return el.checked;
  for (const a of ['aria-checked', 'aria-pressed', 'aria-selected']) {
    const v = el.getAttribute(a);
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  const ds = el.getAttribute('data-state');
  if (ds) return /^(on|checked|active|selected)$/i.test(ds);
  return null;
}

/** Button selected? Uses ARIA, else "class differs from its siblings and looks selected". */
function buttonOn(btn: Element, siblings: Element[]): boolean | null {
  const s = stateOn(btn);
  if (s !== null) return s;
  const cls = (e: Element) => e.getAttribute('class') ?? '';
  const others = siblings.filter((x) => x !== btn);
  if (/selected|active|checked|is-on|chosen/i.test(cls(btn)) && others.every((o) => !/selected|active|checked|is-on|chosen/i.test(cls(o)))) return true;
  return null;
}

function labelOf(el: Element): Element {
  const h = el as HTMLInputElement;
  return (h.labels && h.labels[0]) || el.closest('label') || el;
}

/** Click a radio/checkbox: the label when the input is hidden (custom styled), else the input. */
async function toggle(el: Element, trusted?: Trusted): Promise<void> {
  const target = el instanceof HTMLInputElement && (el.offsetParent === null || getComputedStyle(el).opacity === '0') ? labelOf(el) : el;
  humanClick(target);
  await sleep(60);
  if (el instanceof HTMLInputElement && stateOn(el) === null && trusted) await trusted.click(target);
}

function toIsoDate(text: string): string | null {
  const p = parseDate(text);
  return p ? isoOf(p) : null;
}

/** A real search-as-you-type box (not a plain text box that happens to be read as one). */
function isTypeahead(input: HTMLInputElement): boolean {
  const id = `${input.getAttribute('class') ?? ''} ${input.parentElement?.getAttribute('class') ?? ''}`;
  return (
    input.getAttribute('role') === 'combobox' ||
    !!input.getAttribute('aria-autocomplete') ||
    !!input.getAttribute('aria-controls') ||
    !!input.getAttribute('aria-owns') ||
    input.getAttribute('aria-haspopup') === 'listbox' ||
    /autocomplete|typeahead|combobox|select__input|search/i.test(id)
  );
}

/** What to type into a search box: the whole answer, then shorter forms ("Longwood, FL" → "Longwood" → "Longw"). */
export function searchQueries(want: string): string[] {
  const w = want.trim();
  const head = w.split(/[,(]/)[0]!.trim();
  const first = head.split(/\s+/)[0] ?? '';
  // "Longwood, Florida, United States": search boxes find places by their first part; the full answer then picks the right one
  const out = /,/.test(w) ? [head, w] : [w, head];
  out.push(first.length >= 4 ? first : '', head.length >= 6 ? head.slice(0, 5) : '');
  return [...new Set(out.filter((q) => q.length >= 2))];
}

/** The suggestion to click: same text, the one holding the most parts of the answer (city + state), a match, else the first. */
export function chooseSuggestion(want: string, q: string, options: Array<{ t: string }>): number {
  const exact = options.findIndex((o) => same(o.t, want));
  if (exact >= 0) return exact;
  const best = bestSuggestion(want, options.map((o) => o.t));
  if (best >= 0) return best;
  const key = matchOption(want, options.map((o, i) => ({ k: String(i), t: o.t })));
  if (key !== null) return Number(key);
  const byQuery = options.findIndex((o) => same(o.t, q) || contains(o.t, q));
  return byQuery >= 0 ? byQuery : 0;
}

/**
 * A date box that is not a browser date input ("MM/DD/YYYY" text box, a datepicker): pick the date in the
 * site's calendar when it has one; otherwise type it in the box's own format like a person, then check it.
 */
async function fillDateBox(el: HTMLInputElement, text: string, hint: string | undefined, trusted?: Trusted): Promise<{ status: FillStatus; reason?: string; value?: string }> {
  const p = parseDate(text);
  if (!p) return { status: 'failed', reason: `Not a date: ${text}` };
  const format = dateFormatOf(el.getAttribute('placeholder'), el.getAttribute('data-date-format'), el.getAttribute('aria-label'), hint) ?? 'MM/DD/YYYY';
  const monthOnly = !/D/.test(format);
  const shown = () => showsDate(el.value, p, monthOnly);
  const error = () => el.getAttribute('aria-invalid') === 'true';
  // 1) the site's calendar
  if (await pickInCalendar(el, p, trusted ? (x) => trusted.click(x) : undefined)) {
    await sleep(200);
    if (shown() && !error()) return { status: 'filled', value: el.value };
  }
  // 2) typed in its format (real typing when possible), then left like a person does
  const want = formatDate(p, format);
  el.focus();
  el.select?.();
  setNativeValue(el, '');
  if (trusted) await trusted.insertText(el, want);
  else typeText(el, want);
  if (findCalendar(el.ownerDocument)) pressKey(el, 'Escape'); // close a calendar that opened while typing (never a form dialog)
  el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
  el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await sleep(200);
  if (!shown()) {
    setNativeValue(el, want);
    await sleep(120);
  }
  if (shown() && !error()) return { status: 'filled', value: el.value };
  // 3) the box emptied itself again: it wants another format. A controlled picker (react-datepicker with
  //    `dateFormat: "MMM yyyy"`, which also blocks every key) keeps only what it could read, so a format that
  //    stays in the box is the one the site wanted.
  for (const f of OTHER_DATE_FORMATS) {
    if (f === format) continue;
    setNativeValue(el, formatDate(p, f));
    el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await sleep(180);
    if (shown() && !error()) return { status: 'filled', value: el.value };
  }
  setNativeValue(el, want);
  await sleep(120);
  return { status: el.value ? 'check' : 'failed', reason: 'Check the date: the site may not have taken it.', value: el.value };
}

export type { Ymd };

function optionTextFor(ref: FieldRef, key: string): string {
  const opts = ref.field.kind === 'checkbox' ? CHECKBOX_OPTIONS : (ref.field.options ?? []);
  return opts.find((o) => o.k === key)?.t ?? '';
}

/** Everything the dropdown box shows: typed text, chosen value / chips, the box's own text. */
function comboValue(ref: FieldRef): string {
  const el = ref.el;
  if (isPromptBox(el)) return comboDisplay(el); // Workday: only its pills count
  const root = comboRoot(el);
  const parts = [el instanceof HTMLInputElement ? el.value : '', comboDisplay(el), el.tagName === 'BUTTON' ? textOf(el) : '', textOf(root)];
  return parts.filter(Boolean).join(' | ');
}

/** Ask DeepSeek (through the background) to choose one of these options; returns the option text. */
export type Choose = (question: string, options: string[]) => Promise<string | null>;

function findOption(options: Array<{ t: string; el: Element }>, want: string): { t: string; el: Element } | undefined {
  const exact = options.find((o) => same(o.t, want));
  if (exact) return exact;
  const key = matchOption(want, options.map((o, i) => ({ k: String(i), t: o.t })));
  return key !== null ? options[Number(key)] : undefined;
}

/** Did the box take this option? (also when it shows a short form: "+1" for "United States +1") */
function took(ref: FieldRef, want: string, option: string): boolean {
  const v = comboValue(ref);
  if (contains(v, want) || contains(v, option)) return true;
  if (isPromptBox(ref.el)) return false;
  const shown = shownValue(ref);
  return shown.length >= 2 && contains(option, shown);
}

/**
 * Choose an option of a custom dropdown. "Job Board › LinkedIn" (a list with levels): the group is clicked, then
 * the choice in the deeper list. A plain answer whose option turns out to open a deeper list: the deeper options
 * are given to DeepSeek (`choose`) to pick one, else the one matching the answer, else the first.
 */
async function pickFromList(ref: FieldRef, want: string, trusted?: Trusted, choose?: Choose): Promise<boolean> {
  let list = await openDropdown(ref);
  if (!list) return false;
  const path = want.split(LEVEL_SEP).map((p) => p.trim()).filter(Boolean);
  try {
    for (let level = 0; level < path.length; level++) {
      const part = path[level]!;
      const last = level === path.length - 1;
      const options = await readListOptions(list);
      // the whole path as one option text, or this level's part
      const hit = (level === 0 ? options.find((o) => same(o.t, want)) : undefined) ?? findOption(options, part);
      if (!hit) return false;
      // (a virtual list drops the rows scrolled out of view while it is read: the row as it is NOW)
      hit.el = (await liveOption(list, hit.t, hit.el)) ?? hit.el;
      const before = listTexts(list);
      humanClick(optionTarget(hit.el));
      await sleep(250);
      if (!last) {
        const deeper = await waitOtherLevel(ref, before, 2500);
        if (!deeper) return false;
        list = deeper;
        continue;
      }
      if (took(ref, want, hit.t)) return true;
      // a deeper list opened instead of choosing: choose in it
      const deeper = await waitOtherLevel(ref, before, 1200);
      if (deeper) {
        const sub = (await readListOptions(deeper)).filter((o) => !isBackOption(o.t, hit.t));
        if (!sub.length) return false;
        const asked = choose ? await choose(`${ref.field.label} (${hit.t})`, sub.map((o) => o.t)).catch(() => null) : null;
        const leaf = (asked ? findOption(sub, asked) : undefined) ?? findOption(sub, want) ?? sub[0]!;
        leaf.el = (await liveOption(deeper, leaf.t, leaf.el)) ?? leaf.el;
        humanClick(optionTarget(leaf.el));
        await sleep(250);
        if (!took(ref, leaf.t, leaf.t) && leaf.el.isConnected && trusted) {
          await trusted.click(leaf.el);
          await sleep(250);
        }
        return took(ref, leaf.t, leaf.t);
      }
      if (hit.el.isConnected && trusted) {
        await trusted.click(hit.el);
        await sleep(250);
      }
      return took(ref, want, hit.t);
    }
    return false;
  } finally {
    if (list.isConnected && isVisible(list)) closeDropdown(ref); // only the list we opened (Escape elsewhere could close a dialog)
  }
}

/**
 * Last way for a required list with levels (Workday "How Did You Hear About Us?": Job Boards › LinkedIn): go down,
 * at each level the option like the answer, else DeepSeek's pick (deeper levels), else the FIRST option, until a
 * choice is taken. When a top choice is not taken (nothing opens, no pill), the next top option is tried, from the
 * first (up to 3 tries). An empty `want` = no answer: the first option at every level. True = taken.
 * A Workday prompt goes the Workday way (fillPrompt): any choice, the likeliest first.
 */
export async function pickAnyLeaf(ref: FieldRef, want: string, trusted?: Trusted, choose?: Choose): Promise<boolean> {
  if (isPromptBox(ref.el)) return fillPrompt(ref, want, trusted, choose, true);
  const tried = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt++) {
    let list = await openDropdown(ref);
    if (!list) return false;
    try {
      let group = '';
      for (let level = 0; level < 4; level++) {
        const options = (await readListOptions(list)).filter((o) => !isBackOption(o.t, group) && !/^(no options|no results|no items)/i.test(o.t));
        if (!options.length) break;
        const part = want ? (want.split(LEVEL_SEP)[level] ?? (level === 0 ? want : '')) : '';
        let hit = attempt === 0 && part ? findOption(options, part) : undefined;
        if (!hit && attempt === 0 && level > 0 && choose) {
          const asked = await choose(`${ref.field.label}${group ? ` (${group})` : ''}`, options.map((o) => o.t)).catch(() => null);
          if (asked) hit = findOption(options, asked);
        }
        if (level === 0) hit = hit && !tried.has(hit.t) ? hit : options.find((o) => !tried.has(o.t));
        hit ??= options[0];
        if (!hit) break;
        if (level === 0) tried.add(hit.t);
        hit.el = (await liveOption(list, hit.t, hit.el)) ?? hit.el;
        const before = listTexts(list);
        humanClick(optionTarget(hit.el));
        await sleep(400);
        if (took(ref, hit.t, hit.t)) return true;
        if (hit.el.isConnected && trusted) {
          await trusted.click(optionTarget(hit.el));
          await sleep(400);
          if (took(ref, hit.t, hit.t)) return true;
        }
        const deeper = await waitOtherLevel(ref, before, 2500);
        if (!deeper) break;
        group = hit.t;
        list = deeper;
      }
    } finally {
      if (list.isConnected && isVisible(list)) closeDropdown(ref);
    }
    await sleep(300);
    if (comboDisplay(ref.el)) return true; // a pill shows (its words differ from the option's)
  }
  return false;
}

/** The option text like `want` (the same words, else the closest), among these texts. */
function findText(texts: string[], want: string): string | undefined {
  if (!want.trim()) return undefined;
  const exact = texts.find((t) => same(t, want));
  if (exact) return exact;
  const key = matchOption(want, texts.map((t, i) => ({ k: String(i), t })));
  return key !== null ? texts[Number(key)] : undefined;
}

/** How a job seeker most likely heard of a job (Auto bid finds them on job boards), likeliest first. */
const LIKELY_SOURCE = [
  /\bjob ?(boards?|sites?|postings?|search(es)?|ads?)\b|\bonline\b|\binternet\b|jobright/i,
  /linked ?in|indeed|glassdoor|zip ?recruiter|monster|\bdice\b|career ?builder|simply ?hired/i,
  /web ?site|career ?(site|page|portal)s?\b|careers? page/i
];

/** The choices of a source list ("How did you hear about us?") likeliest first; other lists as they are. */
export function likelyOrder(label: string, texts: string[]): string[] {
  if (!isSourceQuestion(label)) return texts;
  const rank = (t: string) => {
    const i = LIKELY_SOURCE.findIndex((re) => re.test(t));
    return i < 0 ? LIKELY_SOURCE.length : i;
  };
  return [...texts].sort((a, b) => rank(a) - rank(b)); // (the same rank keeps the list's order)
}

/**
 * Choose in a Workday prompt (see "Workday prompts" in reader.ts) by clicking its rows. `want` is the answer: an
 * option, a path "Job Board › LinkedIn", or a group's name ("Job Sites": a choice inside it is taken, DeepSeek's
 * pick, else the likeliest, else the first). `any` (a required list): with nothing like the answer a choice is made
 * anyway (the likeliest, else the first), so the step can go on. Every row is looked up again right before its click
 * and every click is checked by the pill it leaves; a click that did nothing moves on to the next row (up to 3 per
 * level), and the list is opened again once. The list is closed at the end. True = a (new) pill shows.
 */
export async function pickPrompt(ref: FieldRef, want: string, opts: { trusted?: Trusted; choose?: Choose; any?: boolean } = {}): Promise<boolean> {
  const { trusted, choose, any } = opts;
  const was = comboDisplay(ref.el);
  const picked = () => {
    const s = comboDisplay(ref.el);
    return !!s && s !== was;
  };
  const path = want.split(LEVEL_SEP).map((p) => p.trim()).filter(Boolean);
  const tried = new Set<string>(); // first-level rows that led to no choice
  try {
    for (let attempt = 0; attempt < 2 && !picked(); attempt++) {
      if (attempt) await closePrompt(ref, trusted);
      if (!(await openPrompt(ref))) continue;
      await promptToTop(ref, trusted);
      let group = '';
      let asked = false;
      levels: for (let level = 0; level < 5; level++) {
        const rows = (await promptRows(ref)).map((r) => r.t).filter((t) => !isBackOption(t, group) && !isPlaceholderOption(t, null, 1));
        if (!rows.length) break;
        const order: string[] = [];
        const add = (t?: string | null) => {
          if (t && rows.includes(t) && !order.includes(t)) order.push(t);
        };
        // the answer: the whole text (an option named "Job Board: Indeed"), then this level's part of the path
        if (level === 0) add(rows.find((t) => same(t, want)));
        add(findText(rows, path[level] ?? ''));
        // the answer ended at a group ("Job Sites"): DeepSeek picks among its choices (once), else one named like the
        // answer itself (never a guess from the group's name: "Job Board" looked like "Monster")
        if (!order.length && level > 0) {
          if (choose && !asked) {
            asked = true;
            add(findText(rows, (await choose(`${ref.field.label}${group ? ` (${group})` : ''}`, rows).catch(() => null)) ?? ''));
          }
          add(rows.find((t) => same(t, path[path.length - 1] ?? '')));
        }
        if (level === 0 && !order.length && !any) return false;
        if (any || level > 0) for (const t of likelyOrder(ref.field.label, rows)) add(t);
        let deeper = false;
        for (const t of (level === 0 ? order.filter((x) => !tried.has(x)) : order).slice(0, 3)) {
          if (level === 0) tried.add(t);
          const did = await clickPromptRow(ref, t, trusted);
          if (did === 'picked' || picked()) return true;
          if (did === 'deeper') {
            group = t;
            deeper = true;
            break;
          }
          if (!promptList(ref)) break levels; // it closed: opened again on the next try
        }
        if (!deeper) break;
      }
    }
    return picked();
  } finally {
    if (promptList(ref)) await closePrompt(ref, trusted);
  }
}

/**
 * A Workday prompt: its list first (pickPrompt); when that gives nothing, Workday's own search (type, Enter: it finds
 * choices at every level) with the answer's words, then (a required list) broad words. True = a (new) pill shows.
 */
async function fillPrompt(ref: FieldRef, want: string, trusted: Trusted | undefined, choose: Choose | undefined, any: boolean): Promise<boolean> {
  const was = comboDisplay(ref.el);
  if (await pickPrompt(ref, want, { trusted, choose, any })) return true;
  if (!ref.el.isConnected || !promptSearchBox(ref.el)) return false;
  const leaf = want.split(LEVEL_SEP).map((p) => p.trim()).filter(Boolean).pop() ?? '';
  if (!leaf && !any) return false;
  await searchPrompt(ref, leaf, trusted, any);
  const now = comboDisplay(ref.el);
  return !!now && now !== was;
}

/** Only the text the dropdown box shows as its value (not the whole widget). */
function shownValue(ref: FieldRef): string {
  const el = ref.el;
  if (el instanceof HTMLInputElement && el.value) return el.value.trim();
  const d = comboDisplay(el);
  if (d) return d.trim();
  return (el.tagName === 'BUTTON' || el.getAttribute('role') === 'combobox' ? textOf(el) : '').trim();
}

/** The suggestion list of a search box once real suggestions are in (not "Loading…") and stopped changing. */
async function waitSuggestions(input: HTMLInputElement, timeoutMs: number, watch?: { find(trigger: Element): Element | null }): Promise<Array<{ t: string; el: Element }>> {
  const doc = input.ownerDocument;
  const hasOptions = (l: Element) => !!l.querySelector('[role="option"], li, [class*="option" i]') || l.children.length > 0;
  const findList = () => {
    const id = input.getAttribute('aria-controls') ?? input.getAttribute('aria-owns');
    const byId = id ? doc.getElementById(id) : null;
    if (byId && isVisible(byId) && byId.querySelector('[role="option"], li, [class*="option" i]')) return byId;
    const box = Array.from(doc.querySelectorAll('[role="listbox"]')).find(
      (l) => isVisible(l) && !l.closest('[data-automation-id="selectedItemList"]') && l.querySelector('[role="option"], li, [class*="option" i]')
    );
    if (box) return box;
    // a results list right next to the box (Lever "Current location": div.dropdown-results, no roles)
    let near: Element | null = input.parentElement;
    for (let i = 0; near && i < 3; i++, near = near.parentElement) {
      const l = Array.from(near.querySelectorAll('[class*="dropdown-results" i], [class*="suggestion" i], [class*="autocomplete" i], [class*="results" i], [class*="menu" i]')).find(
        (x) => x !== input && !x.contains(input) && isVisible(x) && hasOptions(x) && textOf(x).length > 0
      );
      if (l) return l;
    }
    // the list is drawn somewhere else entirely (a portal at the end of <body>): the one that popped up while
    // this box was typed in
    const popped = watch?.find(input) ?? null;
    if (popped && isVisible(popped) && popped !== input && !popped.contains(input)) return popped;
    return null;
  };
  const end = Date.now() + timeoutMs;
  let last = '';
  let stableSince = 0;
  let options: Array<{ t: string; el: Element }> = [];
  while (Date.now() < end) {
    const list = findList();
    options = list ? await readListOptions(list, 50) : [];
    const now = options.map((o) => o.t).join('|');
    if (options.length) {
      if (now !== last) stableSince = Date.now();
      else if (Date.now() - stableSince >= 400) return options; // same suggestions for 0.4 s: loaded
    }
    last = now;
    await sleep(150);
  }
  return options;
}

/**
 * A Workday search box (School or University, Type to Add Skills) is safe to press Enter in: it is the box's own
 * "search" key (enterkeyhint="search") and the page has no <form> that Enter could send.
 */
export function promptSearchBox(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && isPromptBox(el) && !el.closest('form');
}

/** The results Workday shows after a search; [] once it says "No Items." for a while (or nothing came). */
async function waitPromptResults(ref: FieldRef, ms: number, notThis = ''): Promise<Array<{ t: string; el: Element }>> {
  const end = Date.now() + ms;
  let emptySince = 0;
  while (Date.now() < end) {
    await sleep(250);
    const list = promptList(ref);
    const raw = listTexts(list);
    // (the list the box showed before Enter is no answer: a source list opens on its groups when clicked)
    if (list && raw && !NO_ITEMS.test(raw) && raw !== notThis) {
      const opts = (await readListOptions(list, 60)).filter((o) => !isPlaceholderOption(o.t, null, 1) && !isBackOption(o.t));
      if (opts.length) return opts;
    }
    if (!raw || NO_ITEMS.test(raw)) {
      emptySince ||= Date.now();
      if (Date.now() - emptySince > 4000) return [];
    } else emptySince = 0;
  }
  return [];
}

/** Search words for a Workday prompt: the answer, its shorter forms, then (required only) broad words its list surely has. */
export function promptQueries(want: string, label: string, required: boolean): string[] {
  const out = want ? searchQueries(want).filter((q) => q.length >= 3) : [];
  if (required) {
    if (/school|universit|college|institut/i.test(label)) out.push('University', 'College');
    else if (/skill/i.test(label)) out.push('Software', 'Engineering', 'Communication');
    else if (/field of study|major|discipline/i.test(label)) out.push('Computer', 'Engineering');
    else if (isSourceQuestion(label)) out.push('Job Board', 'LinkedIn', 'Indeed', 'Online', 'Website', 'Internet', 'Career', 'Other');
  }
  return [...new Set(out)];
}

/**
 * Workday's search prompts (School or University, Type to Add Skills): they list nothing ("No Items.") until a search
 * runs, and a search runs on Enter. Type the answer, press Enter, pick the option like the answer; when the list has
 * no such option and the field is REQUIRED, the FIRST option (so the step can go on), also after a broader search.
 * An optional field is left empty when nothing like the answer is found.
 */
async function searchPrompt(ref: FieldRef, want: string, trusted?: Trusted, required = !!ref.field.required): Promise<{ st: FillStatus; reason?: string; t?: string }> {
  const input = ref.el as HTMLInputElement;
  const gone = { st: 'failed' as FillStatus, reason: 'The site drew this field again while it was being filled: it is filled again on the next pass.' };
  const search = async (q: string): Promise<Array<{ t: string; el: Element }>> => {
    humanClick(input);
    // a narrow window: the prompt opens as a full-screen picker with a Search box of its own (the box behind it
    // takes no typing): the search is typed there
    const dlg = await waitFor(() => promptDialogOf(promptPopup(input)) ?? (promptPopup(input) ? 'list' : null), 700, 100);
    const box = (dlg && dlg !== 'list' && promptDialogSearch(dlg)) || input;
    box.focus();
    setNativeValue(box, '');
    if (!trusted || !(await trusted.insertText(box, q))) typeText(box, q);
    await sleep(200);
    if (!input.isConnected) return [];
    // the page's own Enter first (a script key never sends a form), then a real one (Workday may want that)
    const enter = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    const shown = listTexts(promptList(ref));
    for (const type of ['keydown', 'keypress', 'keyup']) box.dispatchEvent(new KeyboardEvent(type, enter));
    let options = await waitPromptResults(ref, 2500, shown);
    if (!options.length && trusted?.keys && box.isConnected && box.value.trim()) {
      await trusted.keys(box, '\r');
      options = await waitPromptResults(ref, 8000, shown);
    }
    return options;
  };
  /** The open list closed (a full-screen picker with its "Done", which also takes the row clicked in it). */
  const closeOpen = async () => {
    const dlg = promptDialogOf(promptPopup(ref.el));
    if (dlg) {
      await closePromptDialog(dlg, trusted);
      return;
    }
    const open = findOpenList(ref);
    if (open && isVisible(open)) closeDropdown(ref);
  };
  const clearBox = async () => {
    if (!input.isConnected) return;
    const dlg = promptDialogOf(promptPopup(ref.el));
    const box = (dlg && promptDialogSearch(dlg)) || input;
    setNativeValue(box, '');
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await closeOpen();
  };
  /**
   * Click the option, and in a deeper list (a group) the one like the answer, else the likeliest, else its first.
   * (Rows looked up again by their text right before the click: the list is virtual, see "Workday prompts".)
   */
  const choose = async (hit: { t: string; el: Element }): Promise<boolean> => {
    const was = comboDisplay(ref.el); // a Skills box may already hold pills: a NEW one is the proof
    const added = () => !!comboDisplay(ref.el) && comboDisplay(ref.el) !== was;
    const did = await clickPromptRow(ref, hit.t, trusted);
    if (did === 'picked' || added()) return true;
    if (did !== 'deeper') return false;
    const sub = (await promptRows(ref)).map((o) => o.t).filter((t) => !isBackOption(t, hit.t) && !NO_ITEMS.test(t));
    const leaf = sub.find((t) => same(t, want)) ?? likelyOrder(ref.field.label, sub)[0];
    if (!leaf) return false;
    await clickPromptRow(ref, leaf, trusted);
    return added();
  };
  const answerQueries = want ? searchQueries(want).filter((q) => q.length >= 3) : [];
  for (const q of promptQueries(want, ref.field.label, required)) {
    if (!input.isConnected) return gone;
    const options = await search(q);
    if (!options.length) continue;
    const exact = want ? options.find((o) => same(o.t, want)) : undefined;
    const close = exact ?? (want && answerQueries.includes(q) ? findOption(options, want) : undefined);
    const hit = close ?? (required ? options[0] : undefined);
    if (!hit) continue;
    try {
      if (!(await choose(hit))) continue;
    } finally {
      await closeOpen();
    }
    const shown = comboDisplay(ref.el);
    if (exact || (close && contains(shown, hit.t))) return { st: 'filled', t: hit.t };
    return {
      st: 'check',
      t: shown || hit.t,
      reason: close
        ? `Picked "${shown || hit.t}" for "${want}": check it.`
        : `${want ? `"${want}" is` : 'None of the answers is'} not in the site's list: picked its first option "${hit.t}" (the field is required). Check it.`
    };
  }
  await clearBox();
  return required
    ? { st: 'failed', reason: `The site's search found nothing for "${want}" (nor for broader words): pick it yourself.` }
    : { st: 'skipped', reason: `Optional: "${want}" is not in the site's list, left empty.` };
}

/**
 * Search-as-you-type box (Greenhouse "Location (City)", school, …): type, wait for the suggestions,
 * pick the best match — or the FIRST suggestion when none matches exactly. When the whole answer
 * ("Longwood, FL, USA") finds nothing, only its first part ("Longwood") is typed.
 */
async function typeAndPick(ref: FieldRef, want: string, trusted?: Trusted): Promise<{ st: FillStatus; reason?: string }> {
  const input = (ref.el instanceof HTMLInputElement ? ref.el : ref.el.querySelector('input')) as HTMLInputElement | null;
  if (!input) return pickFromMenu(ref, want, trusted);
  /** Type `q`, wait for the suggestions, click the one `choose` points to. null = no suggestion to pick. */
  const attempt = async (q: string, choose: (options: Array<{ t: string; el: Element }>) => number): Promise<{ st: FillStatus; reason?: string; t: string } | null> => {
    // the suggestions may be drawn far from the box (a portal at the end of <body>): watched from before the typing
    const watch = watchForList(input.ownerDocument);
    try {
      return await attemptIn(q, choose, watch);
    } finally {
      watch.stop();
    }
  };
  const attemptIn = async (
    q: string,
    choose: (options: Array<{ t: string; el: Element }>) => number,
    watch: { find(trigger: Element): Element | null }
  ): Promise<{ st: FillStatus; reason?: string; t: string } | null> => {
    humanClick(input);
    typeText(input, q);
    let options = await waitSuggestions(input, 5000, watch);
    if (!options.length && trusted) {
      // the widget ignores script typing: type for real
      setNativeValue(input, '');
      input.focus();
      await trusted.insertText(input, q);
      options = await waitSuggestions(input, 5000, watch);
    }
    const i = options.length ? choose(options) : -1;
    if (i < 0) return null;
    const hit = options[i]!;
    humanClick(hit.el);
    await sleep(300);
    if (hit.el.isConnected && trusted && !contains(comboValue(ref), hit.t)) {
      await trusted.click(hit.el);
      await sleep(200);
    }
    const shown = comboValue(ref);
    if (contains(shown, hit.t)) return { st: 'filled', t: hit.t };
    return input.value ? { st: 'check', reason: `Picked "${hit.t}": check that the site took it.`, t: hit.t } : { st: 'failed', reason: 'The suggestion did not stick.', t: hit.t };
  };
  const queries = searchQueries(want);
  // a box the site took off the page (it drew the form again): no typing at all (it would land in another box)
  const gone = { st: 'failed' as FillStatus, reason: 'The site drew this field again while it was being filled: it is filled again on the next pass.' };
  for (const q of queries) {
    if (!input.isConnected) return gone;
    const r = await attempt(q, (options) => chooseSuggestion(want, q, options));
    if (r) return r;
  }
  if (!input.isConnected) return gone;
  // nothing for any form of the answer: the site's search request may have been dropped (a bad connection), so
  // once more after a moment; a school / employer its list does not have: the list's own "Other" entry
  await sleep(1500);
  const again = await attempt(queries[0] ?? want, (options) => chooseSuggestion(want, queries[0] ?? want, options));
  if (again) return again;
  if (/school|universit|college|institut|employer|compan|discipline|field of study|major/i.test(ref.field.label)) {
    const other = await attempt('Other', (options) => options.findIndex((o) => /^other\b/i.test(o.t.trim())));
    if (other && other.st !== 'failed') return { st: 'check', reason: `"${want}" is not in the site's list: picked "${other.t}". Check it.` };
  }
  // no suggestion for any form of the answer: a real search box must not keep typed text (the site rejects it)
  if (isTypeahead(input)) {
    setNativeValue(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (input.ownerDocument.querySelector('[role="listbox"]')) pressKey(input, 'Escape');
    return { st: 'failed', reason: `No suggestion for "${want}": the box was cleared; pick it yourself.` };
  }
  return input.value ? { st: 'check', reason: 'Typed (no suggestions): check it.' } : { st: 'failed' };
}

/**
 * A dropdown BUTTON whose list was not read beforehand (BambooHR "State": its options load when it opens): open it,
 * type into the menu's own search box when it has one, and click the best option.
 */
async function pickFromMenu(ref: FieldRef, want: string, trusted?: Trusted): Promise<{ st: FillStatus; reason?: string }> {
  const list = await openDropdown(ref);
  if (!list) return { st: 'failed', reason: 'The list did not open: pick it yourself.' };
  try {
    let box: Element | null = list;
    let search: HTMLInputElement | null = null;
    for (let i = 0; box && i < 4 && !search; i++, box = box.parentElement) search = box.querySelector('input[type="text"], input[type="search"], input:not([type])');
    const q = searchQueries(want)[0] ?? want;
    if (search && isVisible(search)) {
      typeText(search, q);
      await sleep(600);
    }
    const options = await readListOptions(findOpenList(ref) ?? list);
    const usable = options.filter((o, i) => !isPlaceholderOption(o.t, null, i));
    if (!usable.length) return { st: 'failed', reason: `No option for "${want}": pick it yourself.` };
    const hit = usable[chooseSuggestion(want, q, usable)]!;
    humanClick(hit.el);
    await sleep(300);
    if (trusted && hit.el.isConnected && !contains(shownValue(ref), hit.t)) {
      await trusted.click(hit.el);
      await sleep(200);
    }
    return contains(shownValue(ref), hit.t) ? { st: 'filled' } : { st: 'check', reason: `Picked "${hit.t}": check that the site took it.` };
  } finally {
    const open = findOpenList(ref);
    if (open && isVisible(open)) closeDropdown(ref);
  }
}

/** Type digits into one date box the way a keyboard does: keydown → (input unless the page handled the key) → keyup. */
async function typeKeys(box: HTMLInputElement, digits: string): Promise<void> {
  humanClick(box);
  box.select?.();
  setNativeValue(box, '');
  let v = '';
  for (const ch of digits) {
    const opts = { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), which: ch.charCodeAt(0), bubbles: true, cancelable: true, composed: true };
    const notHandled = box.dispatchEvent(new KeyboardEvent('keydown', opts));
    box.dispatchEvent(new KeyboardEvent('keypress', opts));
    if (notHandled) {
      v += ch;
      const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box) as object, 'value');
      if (desc?.set) desc.set.call(box, v);
      else box.value = v;
      box.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: ch, inputType: 'insertText' }));
    }
    box.dispatchEvent(new KeyboardEvent('keyup', opts));
    await sleep(20);
  }
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Leave the date like a user does (blur), so the site validates it. */
function commitDate(boxes: HTMLInputElement[]): void {
  const last = boxes[boxes.length - 1]!;
  last.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
  last.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  last.blur?.();
}

/** Fill one field and check it. */
export async function fillField(ref: FieldRef, ans: FillAnswer, trusted?: Trusted, choose?: Choose): Promise<FillResult> {
  const id = ref.field.id;
  const res = (status: FillStatus, reason?: string, value?: string): FillResult => ({ id, status, reason, value });
  if (!ref.el.isConnected) return res('failed', 'Field is gone (page changed).');
  try {
    switch (ref.kind) {
      case 'native_text': {
        const el = ref.el as HTMLInputElement | HTMLTextAreaElement;
        let text = ans.text ?? '';
        if (!text) return res('skipped', 'No answer.');
        if (ref.field.kind === 'date' && el instanceof HTMLInputElement && el.type !== 'date') {
          const r = await fillDateBox(el, text, ref.field.hint, trusted);
          return res(r.status, r.reason, r.value);
        }
        if (el instanceof HTMLInputElement && el.type === 'date') text = toIsoDate(text) ?? text;
        const attrBefore = el.getAttribute('value');
        el.focus();
        setNativeValue(el, text);
        el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
        el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        await sleep(80);
        if (el.value === text && siteTook(el, attrBefore)) return res('filled', undefined, el.value);
        // the site formats what it got ("(502) 513-4714" for "5025134714"): the same value, nothing to type again
        if (el.value && el.value !== text && sameValue(el.value, text) && siteTook(el, attrBefore)) return res('filled', undefined, el.value);
        if (trusted) {
          // type it for real: the site's own state did not get the value (or the page changed it)
          el.focus();
          el.select?.();
          if (el.value === text) setNativeValue(el, '');
          await trusted.insertText(el, text);
          el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
          el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
          await sleep(150);
          if (el.value === text || (el.value && sameValue(el.value, text))) return siteTook(el, attrBefore) ? res('filled', undefined, el.value) : res('check', 'The site may not have taken this value: check it.', el.value);
        }
        if (el.value === text) return res('check', 'The site may not have taken this value: check it.', el.value);
        if (el.value && sameValue(el.value, text)) return res('filled', undefined, el.value);
        return res(el.value ? 'check' : 'failed', 'The page changed the value.', el.value);
      }
      case 'contenteditable': {
        const el = ref.el as HTMLElement;
        const text = ans.text ?? '';
        if (!text) return res('skipped', 'No answer.');
        el.focus();
        const doc = el.ownerDocument;
        doc.execCommand?.('selectAll', false);
        const ok = doc.execCommand?.('insertText', false, text);
        if (!ok || !contains(textOf(el), text.slice(0, 40))) el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        await sleep(80);
        if (contains(textOf(el), text.slice(0, 40))) return res('filled');
        if (trusted && (await trusted.insertText(el, text)) && contains(textOf(el), text.slice(0, 40))) return res('filled');
        return res('failed', 'Text did not stick.');
      }
      case 'native_select': {
        const sel = ref.el as HTMLSelectElement;
        const picks = ans.pick ?? [];
        let wanted = picks.map((k) => ref.optionEls.get(k) as HTMLOptionElement | undefined).filter((o): o is HTMLOptionElement => !!o);
        // a text answer (the list was cut for DeepSeek: "United States" is option 230): matched against EVERY option
        const wantText = !wanted.length ? (ans.text ?? ans.texts?.[0]) : undefined;
        if (wantText) {
          const all = Array.from(sel.options).filter((o, i) => !isPlaceholderOption(textOf(o), o.getAttribute('value'), i));
          const k = all.findIndex((o) => same(textOf(o) || o.value, wantText));
          const m = k >= 0 ? String(k) : matchOption(wantText, all.map((o, i) => ({ k: String(i), t: textOf(o) || o.value })));
          if (m !== null) wanted = [all[Number(m)]!];
        }
        if (!picks.length && !wantText) return res('skipped', 'No answer.');
        if (!wanted.length) return res('failed', wantText ? `No option like "${wantText}".` : 'Option not found.');
        if (sel.multiple) {
          for (const o of Array.from(sel.options)) o.selected = wanted.includes(o);
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          setNativeValue(sel, wanted[0]!.value);
          if (sel.selectedIndex !== wanted[0]!.index) {
            sel.selectedIndex = wanted[0]!.index;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        await sleep(60);
        const ok = wanted.every((o) => o.selected);
        return res(ok ? 'filled' : 'failed', ok ? undefined : 'Selection did not stick.', Array.from(sel.selectedOptions).map((o) => textOf(o)).join('; '));
      }
      case 'radio_group':
      case 'button_group': {
        const key = ans.pick?.[0];
        if (!key) return res('skipped', 'No answer.');
        const el = ref.optionEls.get(key);
        if (!el) return res('failed', 'Option not found.');
        const on = () => (ref.kind === 'radio_group' ? stateOn(el) : buttonOn(el, ref.members));
        if (on() !== true) {
          if (ref.kind === 'radio_group') await toggle(el, trusted);
          else humanClick(el);
          await sleep(120);
        }
        if (on() === false && trusted) {
          await trusted.click(ref.kind === 'radio_group' ? labelOf(el) : el);
          await sleep(150);
        }
        const state = on();
        if (state === true) return res('filled', undefined, optionTextFor(ref, key));
        if (state === null) return res('check', 'Clicked; the page does not show if it is selected.', optionTextFor(ref, key));
        return res('failed', 'Click did not select the option.');
      }
      case 'checkbox_group': {
        const picks = new Set(ans.pick ?? []);
        if (!picks.size) return res('skipped', 'No answer.');
        let ok = true;
        for (const [k, el] of ref.optionEls) {
          const want = picks.has(k);
          if (stateOn(el) !== want) {
            await toggle(el, trusted);
            await sleep(60);
            if (stateOn(el) !== want && trusted) await trusted.click(labelOf(el));
          }
          if (stateOn(el) !== want) ok = false;
        }
        return res(ok ? 'filled' : 'failed', ok ? undefined : 'Some boxes did not change.');
      }
      case 'checkbox': {
        const key = ans.pick?.[0];
        if (!key) return res('skipped', 'No answer.');
        const want = key === 'on';
        const el = ref.el;
        if (stateOn(el) !== want) {
          await toggle(el, trusted);
          await sleep(80);
        }
        if (stateOn(el) !== want && trusted) {
          await trusted.click(labelOf(el));
          await sleep(120);
        }
        const st = stateOn(el);
        return res(st === want ? 'filled' : st === null ? 'check' : 'failed', st === want ? undefined : 'Checkbox did not change.');
      }
      case 'combobox': {
        let texts = ans.pick?.length ? ans.pick.map((k) => optionTextFor(ref, k)).filter(Boolean) : [];
        if (!texts.length && ans.texts?.length) texts = ans.texts;
        if (!texts.length && ans.text) texts = [ans.text];
        // Workday's search prompts (School or University, Type to Add Skills): searched with Enter; a required one
        // gets the first option of the list when nothing like the answer is in it (also with no answer at all)
        if (ref.field.kind === 'search_choice' && promptSearchBox(ref.el) && (texts.length || ref.field.required)) {
          // "Kubernetes, Terraform, Python" for a Skills box: one search per skill
          const split = /skill/i.test(ref.field.label) ? texts.flatMap((t) => t.split(/\s*[,;]\s*/)) : texts;
          const wants = split.length ? [...new Set(split.map((t) => t.trim()).filter(Boolean))].slice(0, 6) : [''];
          const done: Array<{ st: FillStatus; reason?: string }> = [];
          // one answer (School): one search pass, with the first option as the fallback when required; several
          // (Skills): each answer that is in the list, and only when none was, the first option of a broad search
          const single = wants.length === 1;
          for (const w of wants) {
            if (!ref.el.isConnected) break;
            // already a pill for this answer: not added twice
            if (w && contains(comboDisplay(ref.el), w)) {
              done.push({ st: 'filled' });
              continue;
            }
            done.push(await searchPrompt(ref, w, trusted, single && !!ref.field.required));
          }
          if (!single && !comboDisplay(ref.el) && ref.field.required && ref.el.isConnected) done.push(await searchPrompt(ref, '', trusted, true));
          const shown = comboDisplay(ref.el);
          if (!shown) {
            const last = done[done.length - 1];
            return res(last?.st === 'skipped' ? 'skipped' : 'failed', last?.reason ?? 'Could not choose the option.', '');
          }
          const notes = done.filter((d) => d.st !== 'filled' && d.reason).map((d) => d.reason!);
          const allFilled = done.some((d) => d.st === 'filled') && !done.some((d) => d.st === 'check');
          return allFilled ? res('filled', undefined, shown) : res('check', notes.find((n) => /picked/i.test(n)) ?? notes[0] ?? 'Check the choice.', shown);
        }
        if (!texts.length) return res('skipped', 'No answer.');
        if (ref.field.kind === 'search_choice') {
          const r = await typeAndPick(ref, texts[0]!, trusted);
          return res(r.st, r.reason, comboValue(ref));
        }
        // a multi-select already holding this choice (a chip) is not clicked again: that would add a second one
        const shownNow = comboDisplay(ref.el);
        if (shownNow && texts.every((t) => contains(shownNow, t.split(LEVEL_SEP).pop()!))) return res('filled', undefined, shownNow);
        if (ref.field.kind === 'multi_choice' && shownNow) texts = texts.filter((t) => !contains(shownNow, t.split(LEVEL_SEP).pop()!));
        // Workday's prompt lists: their own way (rows looked up again before each click, levels, a click beside the
        // form to close, the site's search as the fallback); a required one always ends with a choice
        if (isPromptBox(ref.el)) {
          let ok = true;
          for (const t of texts) if (!(await fillPrompt(ref, t, trusted, choose, !!ref.field.required))) ok = false;
          const shown = comboDisplay(ref.el);
          return res(ok && shown ? 'filled' : 'failed', ok && shown ? undefined : 'Could not choose the option.', shown.slice(0, 200));
        }
        let allOk = true;
        for (const t of texts) {
          let ok = await pickFromList(ref, t, trusted, choose);
          // Workday prompts: typing searches only after Enter (never pressed), so no typing there; a required one
          // that still has no pick gets a sensible choice (first matching group / choice), as a person would
          if (!ok && isPromptBox(ref.el)) ok = ref.field.required ? await pickAnyLeaf(ref, t, trusted, choose) : false;
          else if (!ok && (ref.el instanceof HTMLInputElement || ref.el.querySelector('input'))) ok = (await typeAndPick(ref, t, trusted)).st === 'filled';
          if (!ok && ref.nativeSelect) {
            // the custom box did not open / match: set the hidden real <select> it mirrors
            const opt = Array.from(ref.nativeSelect.options).find((o) => same(textOf(o) || o.value, t));
            if (opt) {
              setNativeValue(ref.nativeSelect, opt.value);
              await sleep(150);
              ok = ref.nativeSelect.value === opt.value;
            }
          }
          if (!ok) allOk = false;
        }
        return res(allOk ? 'filled' : 'failed', allOk ? undefined : 'Could not choose the option.', comboValue(ref).slice(0, 200));
      }
      case 'date_parts': {
        const iso = toIsoDate(ans.text ?? '');
        if (!iso) return res(ans.text ? 'failed' : 'skipped', ans.text ? `Not a date: ${ans.text}` : 'No answer.');
        const [y, m, d] = iso.split('-') as [string, string, string];
        const want = { M: m, D: d, Y: y };
        const boxes = ref.members as HTMLInputElement[];
        const parts = ref.dateParts ?? [];
        const ok = () => boxes.every((b, i) => Number(b.value) === Number(want[parts[i]!]) && b.getAttribute('aria-invalid') !== 'true');
        // 0) the site's calendar (Workday's 📅 next to MM / DD / YYYY): typed digits can show in the boxes while Workday's
        // form never gets the date ("…is required and must have a value" after Save and Continue); a day picked in its
        // calendar is taken
        const realClick = trusted ? (x: Element) => trusted.click(x) : undefined;
        let picked = false;
        if (parts.includes('D') && (await pickInCalendar(boxes[0]!, { y: +y, m: +m, d: +d }, realClick))) {
          await sleep(300);
          picked = ok();
        }
        // a calendar left open (a full-screen one in a narrow window takes the day on its "OK" / "Done")
        await closeCalendar(ref.el.ownerDocument, realClick);
        if (picked && !trusted?.keys) {
          commitDate(boxes);
          return res('filled', undefined, boxes.map((b) => b.value).join('/'));
        }
        // 1) key presses from the page (React handlers see keydown / input like from a keyboard)
        if (!picked) {
          for (const [i, b] of boxes.entries()) await typeKeys(b, want[parts[i]!]);
          commitDate(boxes);
          await sleep(150);
        }
        // (with Chrome's real keys: the same date typed over the calendar's pick too, then Tab out of the date. A day
        // that only SHOWED after the calendar pick was "required and must have a value" for FICO and Quantiphi,
        // 2026-12-07, three times)
        // 2) real key presses through Chrome: Workday keeps the date in its own state and only listens to the keyboard
        if (trusted?.keys) {
          for (const [i, b] of boxes.entries()) {
            await trusted.click(b);
            b.select?.();
            await trusted.keys(b, want[parts[i]!]);
            await sleep(80);
          }
          await trusted.keys(boxes[boxes.length - 1]!, '\t');
          await sleep(200);
        }
        const shown = boxes.map((b) => b.value).join('/');
        if (ok()) return res('filled', undefined, shown);
        return res(boxes.every((b) => b.value) ? 'check' : 'failed', 'Check the date: the site may not have taken it.', shown);
      }
      case 'file':
        return res('skipped', 'File field: Autofill page attaches the resume / cover letter.');
    }
  } catch (e) {
    return res('failed', e instanceof Error ? e.message : String(e));
  }
}

export { uploadZone, zoneHasFile } from './dom-util';

/** The question box of an upload that stays on the page while the site swaps its input for a progress bar. */
function uploadGroup(input: HTMLInputElement): Element {
  const zone = uploadZone(input);
  const group = input.closest('[role="group"], fieldset, [class*="field-wrapper" i], [class*="form-group" i], [data-automation-id*="formField" i], [class*="application-question" i]');
  // never a box that also holds another upload
  if (group && Array.from(group.querySelectorAll('input[type="file"]')).every((x) => x === input)) return group;
  return zone;
}

/** The site is still uploading (a progress bar, "Uploading…", a spinner) and shows no file name yet. */
function uploading(box: Element): boolean {
  // Workday: "file-loading-dots" and an "… Resume.pdf loading" line while it uploads
  if (box.querySelector('[role="progressbar"], progress, [aria-busy="true"], [class*="progress" i], [class*="spinner" i], [class*="loading" i], [data-automation-id*="loading" i]')) return true;
  return /\b(uploading|processing|parsing|please wait|loading)\b/i.test(textOf(box));
}

const REVEAL_RE = /^(attach|upload|choose|select|add)\b.{0,20}\b(resume|cv|file|document)s?\b|^(attach|upload)( a)?( file)?$/i;
const NOT_REVEAL_RE = /paste|enter manually|type|write|remove|delete|linkedin|google|dropbox|drive|indeed|cover/i;

/**
 * An upload hidden in a closed section ("Attach resume or Paste resume" on JazzHR): open the section like a person
 * does, so the file goes where the site expects it and is seen there. Script clicks never open the computer's file
 * picker (that needs a real click), so this is safe.
 */
async function revealUpload(input: HTMLInputElement): Promise<void> {
  let box: Element | null = input.parentElement;
  for (let i = 0; box && i < 5 && box.tagName !== 'FORM'; i++, box = box.parentElement) {
    if (Array.from(box.querySelectorAll('input[type="file"]')).some((x) => x !== input)) return;
    const link = Array.from(box.querySelectorAll('a, button, [role="button"]')).find((e) => {
      const t = textOf(e);
      return isVisible(e) && t.length <= 40 && REVEAL_RE.test(t) && !NOT_REVEAL_RE.test(t);
    });
    if (link) {
      humanClick(link);
      await sleep(400);
      return;
    }
  }
}

/** Progress / success words: never the site's upload ERROR. */
const UPLOAD_FINE_RE = /\b(uploading|loading|successfully uploaded|upload(ed)? (complete|successful)|processing|parsing|please wait|success(ful(ly)?)?)\b|\d+\s?%/i;

/**
 * The site's error message on an upload box ("Resume/CV is required", "File too large", Greenhouse's "Cannot read
 * properties of undefined (reading 'uploadFile')" when its upload setup did not load), '' = none. Only elements that
 * say they are an error (class / id / role), never the field's own label.
 */
export function uploadError(group: Element): string {
  const label = group.getAttribute('aria-labelledby');
  const out: string[] = [];
  for (const el of Array.from(group.querySelectorAll('[class*="error" i], [id$="-error" i], [id$="_error" i], [role="alert"], [class*="invalid" i]'))) {
    if (el.tagName === 'LABEL' || (label && el.id === label) || el.querySelector('input, button, [class*="error" i], [role="alert"]')) continue;
    // a polite screen-reader note (Workday "ariaLiveMessage": "Resume.pdf loading" / "… uploaded") is no error
    // (Greenhouse's real error is polite too, but its class says "error")
    if (/arialive/i.test(el.getAttribute('data-automation-id') ?? '') || (el.getAttribute('aria-live') === 'polite' && !/error|invalid/i.test(el.getAttribute('class') ?? ''))) continue;
    const t = textOf(el);
    if (t.length < 6 || t.length > 300 || UPLOAD_FINE_RE.test(t) || out.includes(t)) continue;
    out.push(t);
  }
  return out.join(' | ');
}

/** The words an upload box shows when it takes files by drag and drop ("Choose a file or drop it here"). */
const DROP_ZONE_RE = /drop (it|them|your|files?|a file|the file) here|drag (and |& )?drop|drop here/i;

/**
 * The box a person would drag the file onto, for a page whose file field cannot be used (it has none, or none
 * that takes this kind of file). The innermost such box is taken, so the file lands on the box and not on half
 * the page.
 */
export function dropZone(root: Document | Element): Element | null {
  const boxes = deepQueryAll(root, 'div, section, label, form').filter((e) => {
    if (isOwnUi(e) || !isVisible(e)) return false;
    const t = textOf(e);
    return !!t && t.length <= 200 && DROP_ZONE_RE.test(t);
  });
  // the one that says the least: the drop box itself, never the whole form around it
  return boxes.sort((a, b) => textOf(a).length - textOf(b).length)[0] ?? null;
}

/**
 * Put the resume (or the cover letter) into this page, wherever its upload box is:
 *  - any file field, **also inside an open shadow root** — the reader reads the page deeply, so an upload it found
 *    there has to be filled there too (a plain `document.querySelectorAll` used to miss it and the row then said
 *    only "Upload did not work"; SmartRecruiters, 2026-12-30: "resume field is empty so the resume didn't uploaded"),
 *  - never a box whose own `accept` list has no place for this file (a photo box),
 *  - never the box meant for the OTHER file (the cover letter's box for the resume, or the other way),
 *  - and when no file field takes it, the file is DROPPED on the upload box the way a person drags it there
 *    (sites that make their input only when their "Choose a file" link is clicked, which would open the
 *    computer's file picker).
 * `target` = the field the scan found; it is tried first while it still fits.
 */
export async function attachAnywhere(root: Document | Element, file: File, kind: 'resume' | 'cover', target?: Element | null): Promise<AttachResult> {
  const inputs = deepQueryAll<HTMLInputElement>(root, 'input[type="file"]').filter((i) => !isOwnUi(i));
  const ctxText = (i: HTMLInputElement) => `${i.name} ${i.id} ${i.getAttribute('aria-label') ?? ''} ${i.closest('div,section,fieldset')?.textContent ?? ''}`.toLowerCase();
  const score = (i: HTMLInputElement) => {
    const t = ctxText(i);
    const cover = /cover/.test(t);
    const resume = /resume|cv\b/.test(t);
    return kind === 'cover' ? (cover ? 3 : -5) : (resume ? 2 : 0) - (cover ? 3 : 0);
  };
  const ownText = (i: HTMLInputElement) =>
    `${i.name} ${i.id} ${i.getAttribute('aria-label') ?? ''} ${i.getAttribute('data-automation-id') ?? ''} ${(i.labels?.[0]?.textContent ?? '').slice(0, 80)} ${(i.closest('div,section,fieldset')?.textContent ?? '').slice(0, 160)}`
      .replace(/[_-]+/g, ' ')
      .toLowerCase();
  // the ids (f7…) are given again on every read of the page: a box that says it is for the OTHER file is not used
  const wrongBox = (i: HTMLInputElement) => {
    const t = ownText(i);
    const cover = /\bcover\b|motivation(al)? letter|letter of (interest|intent|motivation)/.test(t);
    const resume = /\bresume\b|\bcv\b|curriculum/.test(t);
    return kind === 'cover' ? resume && !cover : cover && !resume;
  };
  const fits = (i: HTMLInputElement) => acceptsFile(i, file.name, file.type);
  const ok = (i: HTMLInputElement) => i.type === 'file' && fits(i) && !wrongBox(i);
  let why: string | undefined;
  const boxes: HTMLInputElement[] = [];
  if (target instanceof HTMLInputElement && ok(target)) boxes.push(target);
  const best = inputs.filter((i) => !boxes.includes(i) && ok(i)).sort((a, b) => score(b) - score(a))[0];
  if (best && score(best) >= 0) boxes.push(best);
  // every file field there is says it takes other kinds of file (a photo box): that is the reason to tell, even
  // when the file is then dropped on the box and that fails too
  const refused = inputs.find((i) => i.type === 'file' && !wrongBox(i) && !fits(i));
  if (!boxes.length && refused) why = acceptLine(refused, file);
  for (const box of boxes) {
    const r = await attachVerified(box, file);
    // the site's own error: said as it is (the page needs a reload); a slow upload that is still going
    // ("pending") is waited for, not called a failure (Greenhouse behind the slow proxy, 2026-12-07)
    if (r.attached || r.error || r.pending) return r;
    why ??= r.reason; // this box did not take it: the next one, then the drop box
  }
  const zone = dropZone(root);
  if (zone) {
    const r = await dropVerified(zone, file);
    if (r.attached || r.error || r.pending) return r;
    why ??= r.reason;
  }
  return { attached: false, reason: why ?? (inputs.length ? 'no upload box on the page took the file' : 'there is no upload box on this page') };
}

/** What came of putting a file into an upload box. `reason` says in plain words why it did not work. */
export type AttachResult = { attached: boolean; already?: boolean; pending?: boolean; error?: string; reason?: string };

/**
 * May this box take this file at all? (its own `accept` list, which is what the site really checks).
 * No list = anything. SmartRecruiters' avatar box says `.BMP,.GIF,.JFIF,.JPEG,.JPG,.PNG,.TIF,.TIFF,.WEBP`.
 */
export function acceptsFile(input: HTMLInputElement, fileName: string, mime: string): boolean {
  const accept = (input.getAttribute('accept') ?? '').trim();
  if (!accept) return true;
  const ext = (fileName.match(/\.[a-z0-9]+$/i)?.[0] ?? '').toLowerCase();
  const type = (mime || '').toLowerCase();
  return accept.split(',').some((raw) => {
    const a = raw.trim().toLowerCase();
    if (!a || a === '*' || a === '*/*') return true;
    if (a.startsWith('.')) return a === ext;
    if (a.endsWith('/*')) return !!type && type.startsWith(a.slice(0, -1));
    return a === type;
  });
}

/** "that box takes only .PNG,.JPG, not a PDF file" — why a file may not go into a box, in plain words. */
function acceptLine(input: HTMLInputElement, file: File): string {
  return `that box takes only ${(input.getAttribute('accept') ?? '').slice(0, 60)}, not a ${(file.name.split('.').pop() ?? '').toUpperCase()} file`;
}

/** Drop a file on a box the way a person drags it there (a drop zone with no file input of its own). */
export function dropFile(zone: Element, file: File): boolean {
  const win = zone.ownerDocument?.defaultView as (Window & typeof globalThis) | null;
  try {
    const dt = new (win?.DataTransfer ?? DataTransfer)();
    dt.items.add(file);
    const Drag = win?.DragEvent ?? (typeof DragEvent === 'function' ? DragEvent : null);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      // where the browser has no DragEvent (or drops the files from it), a plain event carrying the same
      // dataTransfer: that is all a site reads
      const ev = Drag ? new Drag(type, { bubbles: true, cancelable: true, dataTransfer: dt }) : new Event(type, { bubbles: true, cancelable: true });
      if (!(ev as DragEvent).dataTransfer) Object.defineProperty(ev, 'dataTransfer', { value: dt, enumerable: true, configurable: true });
      zone.dispatchEvent(ev);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The upload box has NO file input of its own (the site makes one only when its "Choose a file" link is clicked,
 * which would open the computer's file picker): the file is dropped on the box instead, and the site is then given
 * time to show it. SmartRecruiters' one-click form draws such a box ("Choose a file or drop it here").
 */
export async function dropVerified(zone: Element, file: File): Promise<AttachResult> {
  const doc = zone.ownerDocument;
  if (zoneHasFile(zone, file.name)) return { attached: true, already: true };
  const nameBefore = pageShowsFile(doc, file.name);
  const before = `${zone.innerHTML.length}|${textOf(zone)}`;
  if (!dropFile(zone, file)) return { attached: false, reason: 'the box has no file field and the file could not be dropped on it' };
  const input = () => zone.querySelector<HTMLInputElement>('input[type="file"]');
  const shown = () => zoneHasFile(zone, file.name) || (!nameBefore && pageShowsFile(doc, file.name)) || input()?.files?.[0]?.name === file.name;
  if (await waitFor(() => shown(), 8000, 250)) return { attached: true };
  // the box changed but shows no name yet (the site is uploading it): checked again before the end
  if (`${zone.innerHTML.length}|${textOf(zone)}` !== before || uploading(zone)) return { attached: false, pending: true };
  return { attached: false, reason: 'the box did not react to the file being dropped on it' };
}

/**
 * Put a file into an upload field and check the SITE really took it. Many sites (Workday) read the file on
 * "change", upload it themselves and then clear the input, so an empty input afterwards is not a failure: the upload
 * box showing the file name is. While the site shows its own upload in progress (Greenhouse swaps the input for a
 * progress bar) we wait for it and NEVER drop a second copy: that broke the upload ("Resume/CV is required").
 * The site's own error under the box (Greenhouse "…reading 'uploadFile'") = it does NOT have the file, even though
 * the input holds it: the input is emptied again (so nothing reads it as attached) and `error` says what the site
 * said. Only when the page did not react at all is the file dropped on the box instead.
 * `pending` = the site was still uploading when we stopped waiting.
 */
export async function attachVerified(input: HTMLInputElement, file: File): Promise<AttachResult> {
  if (input.files?.length || zoneHasFile(uploadZone(input))) return { attached: true, already: true };
  // a box that does not take this kind of file at all (SmartRecruiters' round avatar: accept=".BMP,.GIF,…"): the
  // site would answer "this file format is not supported", so it is not even tried
  if (!acceptsFile(input, file.name, file.type)) return { attached: false, reason: acceptLine(input, file) };
  if (!isVisible(input)) await revealUpload(input);
  const group = uploadGroup(input);
  const look = () => `${group.innerHTML.length}|${textOf(group)}`;
  const before = look();
  const errBefore = uploadError(group);
  // the page may draw the box again (Greenhouse): the file name anywhere on the page counts (not there before)
  const doc = input.ownerDocument;
  const nameBefore = pageShowsFile(doc, file.name);
  const shown = () => zoneHasFile(group, file.name) || (!nameBefore && pageShowsFile(doc, file.name));
  attachFile(input, file);
  const started = Date.now();
  for (;;) {
    await sleep(200);
    const err = group.isConnected ? uploadError(group) : '';
    if (err && err !== errBefore) {
      // emptied without an event: the site's own state already says "no file"
      try {
        input.value = '';
        if (input.files?.length) input.files = new DataTransfer().files;
      } catch {
        /* keep */
      }
      return { attached: false, error: err };
    }
    if (shown()) return { attached: true };
    const elapsed = Date.now() - started;
    if (group.isConnected && uploading(group)) {
      if (elapsed > 45_000) return { attached: true, pending: true };
      continue;
    }
    // the input keeps the file and the site said nothing against it (a plain form, or Lever's "Success!")
    const holds = input.isConnected && input.files?.[0]?.name === file.name;
    if (holds && elapsed >= (look() === before ? 1500 : 2500)) return { attached: true };
    if (elapsed >= 5000) break;
  }
  // the site reacted (it took the input away, or changed the box) without showing a name: it has the file
  if (look() !== before || !input.isConnected) return { attached: zoneHasFile(group) || !input.isConnected, pending: !zoneHasFile(group) };
  // the site emptied the box without showing anything yet: it read the file and uploads it itself (Greenhouse on a
  // slow connection shows the name only when its upload is done, 10 s and more). Waited for; never a second copy.
  if (input.isConnected && !input.files?.length) {
    if (await waitFor(() => shown() || !!(group.isConnected && uploadError(group) && uploadError(group) !== errBefore), 40_000, 300)) {
      const err = group.isConnected ? uploadError(group) : '';
      return err && err !== errBefore ? { attached: false, error: err } : { attached: true };
    }
    return { attached: false, pending: true };
  }
  // nothing happened: drag-and-drop on the box
  const zone = uploadZone(input);
  dropFile(zone.querySelector('[data-automation-id*="drop" i], [class*="drop" i]') ?? zone, file);
  if (await waitFor(() => shown() || (input.isConnected && input.files?.[0]?.name === file.name), 5000, 150)) return { attached: true };
  // an input that keeps the file but shows no name (plain forms): fine too
  const kept = (input.files?.length ?? 0) > 0;
  return kept ? { attached: true } : { attached: false, reason: 'the box took the file and then let it go (the site did not keep it)' };
}

/** The page shows this exact file name ("Brian Carl Rogers Resume.pdf") somewhere: the site has the file. */
export function pageShowsFile(doc: Document, fileName: string): boolean {
  return !!fileName && (doc.body?.textContent ?? '').includes(fileName);
}

export function attachFile(input: HTMLInputElement, file: File): boolean {
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return (input.files?.length ?? 0) > 0;
}
