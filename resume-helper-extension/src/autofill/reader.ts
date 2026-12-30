/**
 * FORM READER: turns any application page into a form model — every question with its label,
 * kind, required flag and ALL possible options (also for custom dropdowns, which are opened,
 * read and closed again). No site-specific code: recipes (Train mode) only add corrections.
 */
import { computeAccessibleName } from 'dom-accessibility-api';
import { MAX_OPTIONS, cleanLabel, detectMeaning, normText, trimOptions, type FieldKind, type FieldOption, type FormField, type RecipeData, isPlaceholderOption, isPlaceholderText } from 'resume-helper-shared';
import { byId, deepQueryAll, fileShown, hostOf, humanClick, isOwnUi, isVisible, parentOf, pressKey, sleep, textOf, waitFor } from './dom-util';
import { findBySig, signatureOf } from './signature';

export type RefKind =
  | 'native_text'
  | 'contenteditable'
  | 'native_select'
  | 'radio_group'
  | 'checkbox_group'
  | 'checkbox'
  | 'button_group'
  | 'combobox'
  | 'date_parts'
  | 'file';

export interface ScannedField extends FormField {
  /** Element signature (stable between scans; used for recipes and "already handled"). */
  sig: string;
}

export interface FieldRef {
  field: ScannedField;
  kind: RefKind;
  /** Main element: input / select / dropdown trigger / container. */
  el: Element;
  /** Radios, checkboxes or buttons of a group. */
  members: Element[];
  /** Option key -> element (radio, checkbox, button, <option>). */
  optionEls: Map<string, Element>;
  container: Element;
  /** Recorded clicks that open a strange dropdown (from a recipe). */
  macro?: { open: string[]; option: string };
  /** A hidden real <select> behind a custom dropdown: options come from it; filling falls back to it. */
  nativeSelect?: HTMLSelectElement;
  /** date_parts: what each member box holds (Workday "MM / DD / YYYY" boxes). */
  dateParts?: Array<'M' | 'D' | 'Y'>;
}

export interface ReadResult {
  fields: ScannedField[];
  refs: Map<string, FieldRef>;
}

const CONTROL_SEL = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[aria-haspopup="listbox"]',
  'button[aria-pressed]'
].join(',');

const SKIP_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search']);
const GENERIC_LABEL = /^(select( one| an option| an item)?|choose( one| an option)?|please (select|choose)( one| an option)?|-+\s*(select|choose)?\s*-+|select\.\.\.|search|type to search|start typing|none selected|\.\.\.)\.*$/i;

/** Text of a custom dropdown that shows nothing chosen yet ("Please select", "Select…", "-- Select --"). */
const PLACEHOLDER = /^(please (select|choose)( one| an option)?|select( one| an option| an item)?|choose( one| an option)?|-+\s*(select|choose)\s*-+|none selected)\s*(\.\.\.|…)?\s*$/i;

/**
 * Custom dropdowns found by how they look, not by ARIA (Gem, many React forms): a box showing
 * "Please select", or a "select/dropdown" box with an arrow icon, or a short button with aria-expanded.
 * Set at the start of each read so question containers treat them as fields too.
 */
let extraControls: Element[] = [];
/** Dropdown boxes seen on this page before: after choosing "Male" they no longer say "Please select". */
const seenTriggers = new Set<Element>();

// ---------------------------------------------------------------- candidates

/**
 * A box for the code a site emails (Greenhouse's 8 "Security code" boxes under "A verification code was sent to…"):
 * Auto bid types it from Outlook; it is never a question for DeepSeek, nor a required field "for you".
 */
export function isEmailCodeBox(el: Element): boolean {
  if (el.tagName !== 'INPUT') return false;
  if (el.getAttribute('autocomplete') === 'one-time-code') return true;
  return /^security-input-\d+$/.test(el.id) || !!el.closest('#email-verification, [id^="email-verification" i]');
}

function isCandidate(el: Element): boolean {
  if (isOwnUi(el)) return false;
  if (isEmailCodeBox(el)) return false;
  // inside a Workday prompt's own list or full-screen picker (its "Search" box, its radios): part of the question
  // that opened it, never a question of its own (it was read as a field named "Expanded", 2026-12-07)
  if (el.closest(PROMPT_POPUP_SEL)) return false;
  if (el.closest('[role="listbox"], [role="option"], [role="menu"], [role="search"], nav')) {
    // a combobox input inside a listbox-like widget is fine; options themselves are not fields
    if (el.getAttribute('role') !== 'combobox') return false;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === 'select' && !isVisible(el)) {
    // a real <select> hidden behind custom styling still holds the options (its box is visible)
    const box = el.parentElement;
    return !!box && isVisible(box) && (el as HTMLSelectElement).options.length > 1 && !(el as HTMLSelectElement).disabled;
  }
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    // a list built on an <input type="search"> (Ant Design's ant-select, which Dayforce's application form is made
    // of): a question, not the site's search box. Its input carries role="combobox" and the list it owns, sits
    // invisible (opacity 0) over the box, and is often readonly — all three of Dayforce's required lists were
    // skipped because of the type alone, so nobody knew they were empty (2026-12-30)
    if (type === 'search' && isCombobox(el)) return !(el as HTMLInputElement).disabled && (isVisible(el) || !!boxAround(el));
    if (SKIP_INPUT_TYPES.has(type)) return false;
    if ((el as HTMLInputElement).disabled) return false;
    if (type === 'radio' || type === 'checkbox') return isVisible(el) || !!labelElement(el) && isVisible(labelElement(el)!);
    if (type === 'file') return true; // file inputs are often hidden behind a button
  }
  if ((el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true') return false;
  return isVisible(el);
}

/** The visible box a hidden control sits in (an invisible combobox input over its own list box). */
function boxAround(el: Element): Element | null {
  let box: Element | null = el.parentElement;
  for (let i = 0; box && i < 4; i++, box = box.parentElement) if (isVisible(box)) return box;
  return null;
}

/**
 * The hidden real <select> behind a dropdown button (BambooHR: a "fab-SelectToggle" button and an invisible
 * <select name="state.value" required> with the <label for>): it names the question and says it is required.
 */
function hiddenSelectNear(el: Element): HTMLSelectElement | null {
  let box: Element | null = el.parentElement;
  for (let i = 0; box && i < 4; i++, box = box.parentElement) {
    const sels = Array.from(box.querySelectorAll('select'));
    if (sels.length > 1) return null;
    if (sels.length === 1) return isVisible(sels[0]!) ? null : sels[0]!;
  }
  return null;
}

function labelElement(el: Element): HTMLElement | null {
  const h = el as HTMLInputElement;
  const own = (h.labels && h.labels[0]) || el.closest('label');
  if (own) return own;
  // the control is drawn inside a shadow root: the page's <label> belongs to the custom element around it
  for (let host = hostOf(el); host; host = hostOf(host)) {
    const hl = (host as HTMLInputElement).labels?.[0] || host.closest('label') || (host.id ? host.ownerDocument.querySelector<HTMLElement>(`label[for="${CSS.escape(host.id)}"]`) : null);
    if (hl) return hl as HTMLElement;
  }
  return null;
}

function isTextLike(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag === 'input') return !['radio', 'checkbox', 'file', 'range', 'color'].includes(((el as HTMLInputElement).type || 'text').toLowerCase());
  return el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '' || el.getAttribute('role') === 'textbox';
}

function isCombobox(el: Element): boolean {
  const role = el.getAttribute('role');
  if (role === 'combobox') return true;
  if (el.getAttribute('aria-haspopup') === 'listbox') return true;
  // Workday's prompt lists ("How Did You Hear About Us?", "Country Phone Code"): a search box that opens a list
  if (el.getAttribute('data-uxi-widget-type') === 'selectinput') return true;
  return false;
}

/**
 * A text box that only takes a picked suggestion (Lever "Current location", Google Places): it says so
 * (aria-autocomplete, class / name "location-input", "autocomplete"), keeps the pick in a hidden box next to it,
 * or has a results list right next to it. Typed text alone is thrown away by the site.
 */
function isSuggestBox(el: Element): boolean {
  if (!(el instanceof HTMLInputElement) || !['text', 'search', ''].includes((el.getAttribute('type') ?? '').toLowerCase())) return false;
  const ac = el.getAttribute('aria-autocomplete');
  if (ac === 'list' || ac === 'both') return true;
  const id = `${el.getAttribute('class') ?? ''} ${el.getAttribute('data-qa') ?? ''} ${el.name} ${el.id}`;
  if (/location-?input|places?-?(input|autocomplete)|pac-target-input|typeahead|autocomplete-input/i.test(id)) return true;
  const box = el.parentElement;
  if (!box) return false;
  if (box.querySelector(':scope > input[type="hidden"][name*="selected" i], :scope > input[type="hidden"][name*="place" i]')) return true;
  return !!box.querySelector(':scope > [class*="dropdown-results" i], :scope > [class*="suggestions" i], :scope > [class*="autocomplete-results" i], :scope > [class*="dropdown-container" i]');
}

// ---------------------------------------------------------------- labels

function rawAccName(el: Element): string {
  try {
    return computeAccessibleName(el);
  } catch {
    return el.getAttribute('aria-label') ?? '';
  }
}

function accName(el: Element): string {
  return cleanLabel(rawAccName(el));
}

function controlsIn(root: Element): Element[] {
  // deeply: a neighbour design-system field (<spl-input>) keeps its own control in a shadow root, and a walk that
  // cannot see it would take the whole block for one question
  const found = deepQueryAll(root, CONTROL_SEL).filter((e) => {
    if (e.tagName === 'INPUT' && SKIP_INPUT_TYPES.has(((e as HTMLInputElement).type || 'text').toLowerCase())) return false;
    return !isOwnUi(e);
  });
  for (const x of extraControls) if (root !== x && root.contains(x) && !found.some((f) => f.contains(x) || x.contains(f))) found.push(x);
  return found;
}

function findDropdownTriggers(doc: Document): Element[] {
  const out: Element[] = [];
  const sel =
    'button, [role="button"], [tabindex]:not([tabindex="-1"]), [aria-expanded], [class*="select" i], [class*="dropdown" i], [class*="picker" i], [class*="combo" i], [aria-labelledby], [aria-label]';
  for (const el of deepQueryAll(doc, sel)) {
    if (isOwnUi(el) || el.matches(CONTROL_SEL) || el.closest('nav, header, footer, [role="listbox"], [role="menu"], [role="dialog"][aria-modal="true"] nav')) continue;
    if (el.querySelector('input:not([type="hidden"]), textarea, [role="combobox"], [role="textbox"]')) continue; // wraps a real field
    // the styled box around a real, visible <select> (Lever): the select is the field
    if (Array.from(el.querySelectorAll('select')).some((s) => isVisible(s))) continue;
    // part of a dropdown that already says what it is (React-Select's value box next to its combobox input)
    let near: Element | null = el.parentElement;
    let partOfReal = false;
    for (let i = 0; near && i < 3; i++, near = near.parentElement) {
      if (near.querySelector('[role="combobox"], [aria-haspopup="listbox"]')) {
        partOfReal = true;
        break;
      }
    }
    if (partOfReal) continue;
    if (!isVisible(el)) continue;
    const t = textOf(el);
    if (t.length > 60) continue;
    // the site's error summary ("Errors Found", Workday) opens a list of errors: not a question
    if (/^(\d+\s+)?errors?( found)?\b/i.test(t) || el.closest('[role="alert"], [data-automation-id*="error" i]')) continue;
    const cls = el.getAttribute('class') ?? '';
    const placeholder = PLACEHOLDER.test(t) || isPlaceholderText(t);
    const arrow = !!el.querySelector('svg, [class*="caret" i], [class*="arrow" i], [class*="chevron" i], [class*="indicator" i]');
    const looksSelect = /select|dropdown|picker|combo/i.test(cls) && arrow && !/selected|option|item|menu/i.test(cls);
    // a design system's own list tag: <kendo-dropdownlist> (Dayforce), <mat-select>, <ng-select>, <ui5-select>
    const listTag = el.tagName.includes('-') && /(dropdown|select|combo|picker)/i.test(el.tagName);
    // a box with a label of its own and an arrow, that can be focused and opened: a list whatever it is built of
    // (Dayforce's lists carry no role, no text and no <select>, so none of its four was read, 2026-12-30)
    const namedBox =
      arrow &&
      (el.hasAttribute('aria-labelledby') || el.hasAttribute('aria-label') || !!el.id) &&
      (el.hasAttribute('tabindex') || el.getAttribute('role') === 'button' || listTag || /input|field|box|control/i.test(cls)) &&
      !el.querySelector('button, a[href]');
    const expanded =
      el.hasAttribute('aria-expanded') &&
      el.tagName !== 'A' &&
      (el.getAttribute('aria-haspopup') === 'true' || el.getAttribute('aria-haspopup') === 'menu' || arrow) &&
      !/expand|collapse|show|hide|more|less|menu|descriptions?/i.test(t);
    // an EMPTY list box is a question too: Dayforce draws "Preferred Contact Method", "How did you hear about
    // this job?" and the education "State/Province" as a bordered box with an arrow and NOTHING in it — not even
    // "Please select" — so they were never read, never filled, and the site refused the step (2026-12-30). An
    // empty box counts only when it really looks like a list (its own class and arrow, or aria-expanded)
    if (!t && !(looksSelect || expanded || listTag || namedBox)) continue;
    if (placeholder || looksSelect || expanded || listTag || namedBox || seenTriggers.has(el)) out.push(el);
  }
  for (const el of seenTriggers) if (!el.isConnected) seenTriggers.delete(el);
  out.forEach((e) => seenTriggers.add(e));
  // one box per dropdown: keep the outermost (click handlers usually sit on the box)
  return out.filter((e) => !out.some((o) => o !== e && o.contains(e)));
}

function commonAncestor(els: Element[]): Element {
  let a: Element | null = els[0]!;
  while (a && !els.every((e) => a!.contains(e))) a = a.parentElement;
  return a ?? els[0]!.ownerDocument.body;
}

/** The largest ancestor that holds only this question (no other field controls). */
function questionContainer(members: Element[]): Element {
  const own = new Set<Element>();
  for (const m of members) {
    own.add(m);
    m.querySelectorAll('*').forEach((d) => own.add(d));
  }
  let cur = commonAncestor(members);
  for (let i = 0; i < 8; i++) {
    // parentOf: at the top of a shadow root the walk carries on with the custom element around it, where the
    // question's words are (SmartRecruiters' <spl-input>)
    const parent = parentOf(cur);
    if (!parent || parent === parent.ownerDocument.body || parent.tagName === 'FORM') break;
    const others = controlsIn(parent).filter((c) => !own.has(c) && !members.some((m) => m.contains(c) || c.contains(m)));
    if (others.length) break;
    if (textOf(parent).length > 1500) break;
    cur = parent;
  }
  return cur;
}

/** Text of a container, skipping the given elements (options, controls) — works with or without layout. */
/**
 * A short message the site shows about the field, not part of the question: "Please provide this information.",
 * "This field is required.", "Invalid email". Only a box of its own with no controls in it.
 */
function isErrorLine(e: Element): boolean {
  if (!e.matches('[role="alert"], [role="status"], [class*="error" i], [class*="invalid" i], [class*="validation" i], [class*="required-message" i]')) return false;
  if (e.querySelector(CONTROL_SEL)) return false;
  return (e.textContent ?? '').trim().length <= 200;
}

function textExcluding(container: Element, exclude: Element[]): string {
  const skip = (n: Node): boolean => {
    for (let p: Node | null = n.parentNode; p && p !== container.parentNode; p = p.parentNode) {
      if (p.nodeType !== 1) continue;
      const e = p as Element;
      if (exclude.includes(e)) return true;
      if (/^(SELECT|OPTION|SCRIPT|STYLE|TEXTAREA|BUTTON)$/.test(e.tagName)) return true;
      if (e.matches('[role="listbox"], [role="option"]') || isOwnUi(e)) return true;
      // the site's own error line under the question ("Please provide this information." on Jobvite): never part
      // of the question — it used to be read into the label, and so into the saved answer and DeepSeek's question
      if (e !== container && isErrorLine(e)) return true;
    }
    return false;
  };
  const parts: string[] = [];
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!skip(n)) {
      const t = n.textContent?.trim();
      if (t) parts.push(t);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Question text of a container: its text without option texts and values (raw, with "*"). */
function containerRaw(container: Element, members: Element[], optionTexts: string[]): string {
  const ex: Element[] = [];
  for (const m of members) {
    ex.push(m);
    const l = labelElement(m);
    if (l && !l.contains(container)) ex.push(l);
  }
  let text = textExcluding(container, ex);
  // an option text left over at the end (option label not linked to its input)
  for (const t of optionTexts) if (t && text.endsWith(` ${t}`)) text = text.slice(0, -t.length - 1);
  return text.slice(0, 400);
}

/** Text right before the question container (a heading or label sitting next to it, not around it). */
function textAbove(container: Element): string {
  let cur: Element | null = container;
  for (let depth = 0; cur && depth < 3; depth++, cur = cur.parentElement) {
    let sib = cur.previousElementSibling;
    for (let i = 0; sib && i < 3; i++, sib = sib.previousElementSibling) {
      if (isOwnUi(sib) || controlsIn(sib).length) break; // another field: its text is not ours
      const t = cleanLabel(textOf(sib));
      if (t.length >= 3 && t.length <= 300) return textOf(sib);
    }
  }
  return '';
}

/** A star drawn by the page's CSS (label::after { content: "*" }). */
function cssStar(el: Element): boolean {
  const w = el.ownerDocument?.defaultView;
  if (!w) return false;
  for (const pseudo of ['::after', '::before']) {
    try {
      const c = w.getComputedStyle(el, pseudo).content;
      if (c && c !== 'none' && c !== 'normal' && /\*/.test(c)) return true;
    } catch {
      /* not supported */
    }
  }
  return false;
}

/**
 * Is the question required? Every clue counts (a "*" alone is not enough to rely on):
 * HTML required / aria-required / data-required; "*", "(required)" or a trailing "Required" in the label;
 * a star or "Required" in its own element next to the question (<span class="required">*</span>,
 * <i class="asterisk">*</i>, an icon whose CSS draws "*"); a "required" class on the question box;
 * a star drawn by the label's CSS. (Forms that mark only the optional ones: see `optionalConvention`.)
 */
function isRequired(el: Element, rawLabel: string, container: Element): boolean {
  const h = el as HTMLInputElement;
  if (h.required || el.getAttribute('aria-required') === 'true' || el.getAttribute('data-required') === 'true') return true;
  if (/\*/.test(rawLabel) || /\(required\)/i.test(rawLabel) || /\brequired\s*\**\s*$/i.test(rawLabel.trim())) return true;
  if (container.querySelector('[aria-required="true"], [required], [data-required="true"]')) return true;
  for (const m of container.querySelectorAll('[class*="required" i], [class*="asterisk" i], [class*="mandatory" i], abbr[title], [aria-label], [title]')) {
    if (m === el || isOwnUi(m)) continue;
    const named = `${m.getAttribute('aria-label') ?? ''} ${m.getAttribute('title') ?? ''}`.trim();
    if (named && /^\(?(required|mandatory)\)?$/i.test(named)) return true;
    if (!/required|asterisk|mandatory/i.test(m.getAttribute('class') ?? '') || /not-?required|optional/i.test(m.getAttribute('class') ?? '')) continue;
    const t = textOf(m).trim();
    if (/^\*+$/.test(t) || /^\(?(required|mandatory)\)?$/i.test(t)) return true;
    if (!t && cssStar(m)) return true;
  }
  const cls = container.getAttribute('class') ?? '';
  if (/(^|[\s_-])(required|mandatory)($|[\s_-])/i.test(cls) && !/not-?required|optional/i.test(cls)) return true;
  const lbl = labelElement(el) ?? container.querySelector('legend, label, [class*="label" i], [class*="question" i]');
  return !!lbl && (/\*\s*$/.test(textOf(lbl)) || cssStar(lbl));
}

/** The site marks the question wrong / missing: aria-invalid, or an error message in its box. */
function isInvalid(el: Element, container: Element): boolean {
  if (el.getAttribute('aria-invalid') === 'true') return true;
  // (Workday: <p data-automation-id="inputAlert">Error: The field … is required and must have a value.</p>, in the
  // question's own formField box)
  const boxes = [container, el.closest('[data-automation-id^="formField"]')].filter((b, i, all): b is Element => !!b && all.indexOf(b) === i);
  for (const e of boxes.flatMap((b) => Array.from(b.querySelectorAll('[role="alert"], [class*="error" i], [class*="invalid" i], [data-automation-id*="error" i], [data-automation-id="inputAlert"]')))) {
    if (isOwnUi(e) || !isVisible(e) || e.querySelector('input, select, textarea')) continue;
    const t = textOf(e).trim();
    if (t.length >= 2 && t.length <= 200) return true;
  }
  return false;
}

/** The label (or the question box) says "(optional)" / "Optional". */
function isOptionalMarked(rawLabel: string, container: Element): boolean {
  if (/\(\s*optional\s*\)|\boptional\s*:?\s*$/i.test(rawLabel.trim())) return true;
  for (const m of container.querySelectorAll('[class*="optional" i]')) if (/^\(?optional\)?$/i.test(textOf(m).trim())) return true;
  return false;
}

function sectionOf(container: Element): string | undefined {
  let cur: Element | null = container;
  for (let depth = 0; cur && depth < 8; depth++, cur = cur.parentElement) {
    let sib = cur.previousElementSibling;
    for (let i = 0; sib && i < 6; i++, sib = sib.previousElementSibling) {
      const h = sib.matches('h1,h2,h3,h4,legend,[role="heading"]') ? sib : sib.querySelector('h1,h2,h3,h4,[role="heading"]');
      if (h) {
        const t = textOf(h);
        if (t && t.length < 120) return t;
      }
    }
  }
  return undefined;
}

function optionText(el: Element): string {
  const name = accName(el);
  if (name) return name;
  const lbl = labelElement(el);
  if (lbl) return cleanLabel(textOf(lbl));
  const next = el.nextSibling?.textContent?.trim();
  if (next) return cleanLabel(next);
  return cleanLabel(textOf(el) || (el as HTMLInputElement).value || '');
}

// ---------------------------------------------------------------- reading

function isChecked(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.checked;
  return el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true';
}

const CHIP_SEL = '[class*="multiValue" i], [class*="multi-value" i], [class*="chip" i], [class*="pill" i], [class*="token" i], [class*="tag" i]:not(input), [data-automation-id="selectedItem"]';
/** Where a custom dropdown shows its value (or its placeholder). */
// ("ant-select-selection-item": the value Ant Design shows in a list box, as on Dayforce's application form)
const VALUE_SEL = `[class*="singleValue" i], [class*="single-value" i], [class*="selection-item" i], [class*="placeholder" i]:not(input), ${CHIP_SEL}`;

/**
 * The box around a custom dropdown that shows its value (not the whole form). Skips the little box that only
 * holds the typed text (React-Select's "select__input-container": its class says "container" too, and reading
 * it made every chosen value look empty).
 */
export function comboRoot(el: Element): Element {
  let fallback: Element | null = null;
  let cur: Element | null = el.parentElement;
  for (let i = 0; cur && i < 6; i++, cur = cur.parentElement) {
    const id = `${cur.getAttribute('class') ?? ''} ${cur.getAttribute('data-automation-id') ?? ''}`;
    if (/input-?container|inputwrapper|input-?wrapper/i.test(id) && !/multiselectInputContainer/.test(id)) continue;
    const controls = cur.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"], [aria-haspopup="listbox"], [data-uxi-widget-type="selectinput"]').length;
    if (controls > 2 || textOf(cur).length >= 400) break;
    if (cur.querySelector(VALUE_SEL) || /select__control|-control\b|multiselectInputContainer|multiSelectContainer/.test(id)) return cur;
    if (!fallback && /select|combo|dropdown|multiselect|picker|control|container/i.test(id)) fallback = cur;
  }
  return fallback ?? el.parentElement ?? el;
}

/** Shown as a placeholder: the site's placeholder element, or the same text as the box's placeholder. */
function shownAsPlaceholder(root: Element, el: Element, t: string): boolean {
  if (isPlaceholderText(t) || GENERIC_LABEL.test(t) || PLACEHOLDER.test(t)) return true;
  const ph = [el.getAttribute('placeholder'), el.getAttribute('aria-placeholder'), el.getAttribute('data-placeholder')].filter(Boolean) as string[];
  if (ph.some((p) => normText(p) === normText(t))) return true;
  const phEl = root.querySelector('[class*="placeholder" i]');
  return !!phEl && isVisible(phEl) && normText(textOf(phEl)) === normText(t);
}

/**
 * What a custom dropdown shows as chosen: the picked chips of a multi-select ("7+ years; Remote"),
 * the single value, or the typed value. Placeholders ("Select…", "-- No answer --") = nothing chosen.
 */
/** Workday's prompt box: its text box is only for searching (and shows a group's name while inside it), never the value. */
export function isPromptBox(el: Element): boolean {
  return el.getAttribute('data-uxi-widget-type') === 'selectinput';
}

/** Where to click an option: Workday's own option text element (its handlers sit there), else the option. */
export function optionTarget(el: Element): Element {
  return el.querySelector('[data-automation-id="promptOption"]') ?? el;
}

export function comboDisplay(el: Element): string {
  const root = comboRoot(el);
  // chips, not options of an open list (Workday keeps its picked pills in a "selected items" listbox of their own)
  const inMenu = (c: Element) => !!c.closest('[role="listbox"], [role="option"]') && !c.closest('[data-automation-id="selectedItemList"]');
  const chips = Array.from(root.querySelectorAll(CHIP_SEL)).filter((c) => !inMenu(c) && !isOwnUi(c) && isVisible(c));
  const outer = chips.filter((c) => !chips.some((o) => o !== c && o.contains(c)));
  const picked = [...new Set(outer.map((c) => cleanLabel(textOf(c)).replace(/\s*[×✕✖]\s*$/, '').trim()).filter((t) => t && !isPlaceholderText(t)))];
  if (picked.length) return picked.join('; ');
  // a Workday prompt shows its choice only as a pill (its search box can hold a group name or an error text)
  if (isPromptBox(el)) return '';
  if (el instanceof HTMLInputElement && el.value && !shownAsPlaceholder(root, el, el.value)) return el.value;
  const single = root.querySelector('[class*="singleValue" i], [class*="single-value" i], [class*="selection-item" i], [class*="selected" i]');
  const shown = single && root.contains(single) ? single : el instanceof HTMLInputElement ? null : el;
  const t = shown ? textOf(shown) : '';
  return t && !shownAsPlaceholder(root, el, t) ? t : '';
}

/** A machine id, not words ("d0311a3e6ad110019f20da3b262f0003", "question_12345678"): never a question's label. */
function looksLikeId(t: string): boolean {
  const s = t.trim();
  return s.length >= 16 && !/\s/.test(s) && /\d/.test(s) && /^[\w-]+$/.test(s);
}

/** A label that is only a placeholder / flag: "Select One", "Select One Required", "Please select *". */
function isGenericLabel(t: string): boolean {
  const s = t.replace(/[\s*]*\(?\brequired\b\)?[\s*]*$/i, '').trim();
  return !s || GENERIC_LABEL.test(s) || PLACEHOLDER.test(s);
}

/** "Are you willing to travel? Select One Required" -> "Are you willing to travel?" */
function stripPlaceholderTail(t: string): string {
  return t
    .replace(/\s+[-–—]*\s*(please (select|choose)( one| an option)?|select( one| an option)?|choose( one| an option)?)\s*[-–—]*(\s*\.\.\.|…)?(\s+\(?required\)?)?\s*$/i, '')
    .replace(/(\S)\s+required$/i, '$1')
    .trim();
}

/**
 * Identity of a field during one autofill run. Workday's dropdowns are all the same button ("Select One Required",
 * same path), so the question text is part of it; a dropdown's own text/aria shows its value, so it is left out.
 */
function fieldSig(el: Element, kind: RefKind, label: string, container: Element): string {
  const s: Record<string, unknown> = { ...signatureOf(el) };
  if (kind === 'combobox') {
    delete s.text;
    delete s.aria;
    // a multi-select puts its chips before the typed-text box, so the box's own path changes with every pick:
    // the question box around it keeps its place
    s.path = signatureOf(container).path;
  }
  s.q = normText(label).slice(0, 100);
  return JSON.stringify(s);
}

function makeRef(kind: RefKind, fieldKind: FieldKind, el: Element, members: Element[], options: Array<{ t: string; el?: Element }>, labelHint?: string): FieldRef {
  const container = questionContainer(members.length ? members : [el]);
  const optionEls = new Map<string, Element>();
  const opts: FieldOption[] = options.map((o, i) => {
    const k = `o${i + 1}`;
    if (o.el) optionEls.set(k, o.el);
    return { k, t: o.t };
  });

  let raw = '';
  if (kind === 'radio_group' || kind === 'checkbox_group' || kind === 'button_group') {
    const fs = el.closest('fieldset');
    const legend = fs?.querySelector('legend');
    const group = el.closest('[role="radiogroup"], [role="group"]');
    raw = (legend && fs!.contains(members[0]!) ? textOf(legend) : '') || (group ? rawAccName(group) : '');
  } else if (kind === 'date_parts') {
    // each box is named "Month" / "Day" / "Year": the question is around them. Workday puts it in the <legend> of
    // its fieldset (its box also holds "current value is…", "use right and left arrows…" and the error line)
    const legend = el.closest('fieldset')?.querySelector('legend');
    raw = legend ? textOf(legend) : '';
  } else {
    raw = rawAccName(el);
    const lbl = labelElement(el);
    // a <label> wrapped around the control (Lever): its text without the control's own option texts
    if (lbl) raw = (lbl.contains(el) && el.tagName === 'SELECT' ? textExcluding(lbl, [el]) : textOf(lbl)) || raw;
    // a box with no label of its own next to the labelled one (JazzHR "Address": City / State / Postal boxes
    // say what they are only in their placeholder): the placeholder is its label
    const ph = el.getAttribute('placeholder');
    if (!labelHint && !lbl && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && ph && !isGenericLabel(ph) && detectMeaning(ph)) labelHint = ph;
    if (kind === 'combobox' && el.tagName === 'BUTTON') {
      // a dropdown button's name often ends with what it shows ("State –Select–", "Country United States")
      const shown = textOf(el).trim();
      if (shown && raw.trim().length > shown.length && raw.trim().endsWith(shown)) raw = raw.trim().slice(0, -shown.length);
      // its hidden real <select> (BambooHR) has the question's <label> (with its "*")
      const sel = hiddenSelectNear(el);
      const sl = sel ? labelElement(sel) : null;
      if (sl && textOf(sl).trim()) raw = textOf(sl);
      if (sel?.required && !/\*/.test(raw)) raw = `${raw.trim()} *`;
    }
  }
  // "Select One Required" (Workday's dropdown buttons) says nothing about the question: "Required" is only a flag
  const saysRequired = /\brequired\s*\**\s*$/i.test(raw.trim());
  let label = stripPlaceholderTail(cleanLabel(labelHint ?? raw));
  if (!label || isGenericLabel(label) || (kind === 'checkbox' && label.length < 3)) {
    const fromContainer = containerRaw(container, members.length ? members : [el], opts.map((o) => o.t));
    raw = fromContainer || raw;
    label = stripPlaceholderTail(cleanLabel(fromContainer)).slice(0, 300) || (isGenericLabel(label) ? '' : label);
    if (kind === 'date_parts') label = cleanLabel(label.replace(/(\s*[/.-]\s*|\s+(MM|DD|YYYY))+$/gi, ''));
  }
  // still nothing usable (or only an option text like "Yes"): the <legend> of the control's own fieldset (Workday's
  // questionnaires put the question there, in rich text, over a "Select One" button: Northrop Grumman, 2026-12-07,
  // read as the button's name "d0311a3e6ad110019f20da3b262f0003"), else the text just above the question
  const isOptionText = (t: string) => opts.some((o) => normText(o.t) === normText(t));
  if (!label || isGenericLabel(label) || isOptionText(label) || looksLikeId(label)) {
    const fs = el.closest('fieldset');
    const lg = fs ? (Array.from(fs.children).find((c) => c.tagName === 'LEGEND') ?? fs.querySelector('legend')) : null;
    const t = lg && !isOwnUi(lg) ? textOf(lg).trim() : '';
    if (t && !isGenericLabel(t) && !looksLikeId(t)) {
      raw = t;
      label = cleanLabel(t);
    }
  }
  if (!label || isGenericLabel(label) || isOptionText(label) || looksLikeId(label)) {
    const above = textAbove(container);
    if (above) {
      raw = above;
      label = cleanLabel(above);
    }
  }
  // still nothing: the custom element around a shadow-DOM control often carries the question itself
  if (!label || isGenericLabel(label) || looksLikeId(label)) {
    for (let host = hostOf(el); host; host = hostOf(host)) {
      const t = cleanLabel(host.getAttribute('label') || host.getAttribute('aria-label') || host.getAttribute('placeholder') || '');
      if (t && !isGenericLabel(t) && !looksLikeId(t)) {
        raw = t;
        label = t;
        break;
      }
    }
  }
  if (kind === 'checkbox' && !label) label = optionText(el);
  if (!label && el.getAttribute('placeholder')) label = cleanLabel(el.getAttribute('placeholder'));
  if (!label && el.getAttribute('name') && !looksLikeId(el.getAttribute('name')!)) label = el.getAttribute('name')!.replace(/[_\-[\]]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();

  let current = '';
  if (kind === 'native_text') {
    current = (el as HTMLInputElement).value ?? '';
    // some sites put their hint text into the box itself
    const ph = el.getAttribute('placeholder');
    if (current && ph && current.trim() === ph.trim()) current = '';
  }
  else if (kind === 'contenteditable') current = textOf(el);
  else if (kind === 'native_select') {
    // "-- No answer --" (JazzHR), "Select…", an empty value: nothing chosen yet
    current = Array.from((el as HTMLSelectElement).selectedOptions)
      .filter((o) => !isPlaceholderOption(textOf(o), o.getAttribute('value'), o.index))
      .map((o) => textOf(o))
      .filter((t) => !GENERIC_LABEL.test(t))
      .join('; ');
  }
  else if (kind === 'radio_group' || kind === 'checkbox_group' || kind === 'button_group') {
    current = opts.filter((o) => isChecked(optionEls.get(o.k)!)).map((o) => o.t).join('; ');
  } else if (kind === 'checkbox') current = isChecked(el) ? 'Checked' : '';
  else if (kind === 'combobox') current = comboDisplay(el);
  else if (kind === 'date_parts') {
    const vals = members.map((m) => (m as HTMLInputElement).value?.trim() ?? '');
    current = vals.every(Boolean) ? vals.join('/') : '';
  } else if (kind === 'file') current = fileShown(el as HTMLInputElement);

  const h = el as HTMLInputElement;
  const field: ScannedField = {
    id: '',
    kind: fieldKind,
    label: label || '(no label)',
    required: saysRequired || isRequired(el, raw, container),
    ...(isOptionalMarked(raw, container) ? { optional: true } : {}),
    ...(isInvalid(el, container) ? { invalid: true } : {}),
    sig: fieldSig(el, kind, label, container),
    current: current.trim()
  };
  // long lists (countries) are cut for DeepSeek, but "United States", "Other", "Decline…" are kept
  if (opts.length) field.options = trimOptions(opts, MAX_OPTIONS);
  if (opts.length > MAX_OPTIONS) field.optionsTruncated = true;
  const hint = el.getAttribute('placeholder') || (h.type === 'date' ? 'YYYY-MM-DD' : '');
  if (hint && normText(hint) !== normText(field.label)) field.hint = hint.slice(0, 120);
  // an upload box: what is around it tells resume / cover letter / other ("Attach" under "Cover Letter")
  if (kind === 'file') {
    const clue = [h.name, h.id, el.getAttribute('accept'), el.getAttribute('data-automation-id'), el.getAttribute('aria-label'), textOf(container).slice(0, 200)];
    field.hint = clue.filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300);
  }
  const section = sectionOf(container);
  if (section && normText(section) !== normText(field.label)) field.section = section;
  if (kind === 'native_text' || kind === 'contenteditable') {
    field.meaning = detectMeaning(field.label, { autocomplete: el.getAttribute('autocomplete') ?? undefined, name: h.name, type: h.type });
    if (field.meaning === 'phone' && hasCountryPicker(el)) field.hasCountryCode = true;
  }
  return { field, kind, el, members, optionEls, container };
}

/** Which part of a date a box holds ("Month", MM, dateSectionMonth…), or null. */
function datePart(el: Element): 'M' | 'D' | 'Y' | null {
  if (!(el instanceof HTMLInputElement)) return null;
  const t = `${el.getAttribute('data-automation-id') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.placeholder} ${el.name} ${el.id}`.toLowerCase();
  if (/datesectionmonth|\bmonth\b|\bmm\b/.test(t)) return 'M';
  if (/datesectionday|\bday\b|\bdd\b/.test(t)) return 'D';
  if (/datesectionyear|\byear\b|\byyyy\b|\byy\b/.test(t)) return 'Y';
  return null;
}

/** A date split into 2-3 boxes (Workday: MM / DD / YYYY spin boxes) when `el` is one of them. */
function datePartsAt(el: Element): Array<{ el: HTMLInputElement; part: 'M' | 'D' | 'Y' }> | null {
  if (!datePart(el)) return null;
  const strong = (e: Element) => /datesection/i.test(e.getAttribute('data-automation-id') ?? '') || e.getAttribute('role') === 'spinbutton';
  let box: Element | null = el.parentElement;
  for (let i = 0; box && i < 4 && box.tagName !== 'FORM'; i++, box = box.parentElement) {
    const inputs = Array.from(box.querySelectorAll('input')).filter((x) => x.type !== 'hidden' && isTextLike(x));
    const parts = inputs.map((x) => ({ el: x, part: datePart(x) }));
    if (parts.some((p) => !p.part)) return null; // the box holds other fields too
    if (parts.length >= 2 && parts.length <= 3 && new Set(parts.map((p) => p.part)).size === parts.length) {
      // two separate "Month" / "Year" questions in a plain form stay two fields: needs spin boxes, or all three parts
      if (!parts.every((p) => strong(p.el)) && parts.length < 3) return null;
      return parts as Array<{ el: HTMLInputElement; part: 'M' | 'D' | 'Y' }>;
    }
  }
  return null;
}

/** Phone input with a country-code picker next to it (intl-tel-input, Workday, Greenhouse "US +1"). */
function hasCountryPicker(el: Element): boolean {
  let box: Element | null = el.parentElement;
  for (let i = 0; box && i < 2; i++, box = box.parentElement) {
    // stop at a box that also holds other text fields (that is the form, not the phone widget)
    if (Array.from(box.querySelectorAll('input, textarea')).some((x) => x !== el && isTextLike(x) && x.getAttribute('role') !== 'combobox')) break;
    const other = Array.from(box.querySelectorAll('select, [role="combobox"], button[aria-haspopup]')).some((c) => c !== el && !c.contains(el));
    const cls = !!box.querySelector('[class*="iti" i], [class*="flag" i], [class*="country" i], [class*="dial" i]');
    if (other || cls) return true;
    const near = Array.from(box.childNodes)
      .filter((n) => n !== el)
      .map((n) => n.textContent ?? '')
      .join(' ');
    if (/\+\d{1,3}\b/.test(near)) return true;
  }
  return false;
}

function textKind(el: Element): FieldKind {
  if (el.tagName === 'TEXTAREA' || el.getAttribute('contenteditable') !== null || el.getAttribute('role') === 'textbox') return 'textarea';
  const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
  const kind = (['email', 'tel', 'number', 'url', 'date'] as const).find((k) => k === t) ?? 'text';
  return kind === 'text' && looksLikeDateBox(el) ? 'date' : kind;
}

/** A text box that takes a date: "MM/DD/YYYY" hint, a datepicker class, or a date name with a calendar popup. */
function looksLikeDateBox(el: Element): boolean {
  const hint = `${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('data-date-format') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
  if (/\b(mm|dd)[/.\- ](dd|mm)[/.\- ](yyyy|yy)\b|\byyyy[/.\- ]mm[/.\- ]dd\b|\bmm[/.\- ]yyyy\b/i.test(hint)) return true;
  const id = `${el.getAttribute('class') ?? ''} ${el.parentElement?.getAttribute('class') ?? ''} ${el.getAttribute('data-provide') ?? ''}`;
  if (/date-?picker|datepicker|flatpickr|hasDatepicker|react-datepicker|calendar-input/i.test(id)) return true;
  const named = `${el.getAttribute('name') ?? ''} ${el.getAttribute('id') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
  return /\bdate\b|_date\b|date_|Date\b/.test(named) && /dialog|grid/.test(el.getAttribute('aria-haspopup') ?? '');
}

const isRadioEl = (e: Element) => (e instanceof HTMLInputElement && e.type === 'radio') || e.getAttribute('role') === 'radio';
const isBoxEl = (e: Element) => (e instanceof HTMLInputElement && e.type === 'checkbox') || e.getAttribute('role') === 'checkbox';

/** Radios that share a name with at least one other radio (a real HTML group). */
function namedGroup(el: Element, doc: Document): Element[] {
  if (!(el instanceof HTMLInputElement) || !el.name) return [];
  const scope = el.form ?? doc;
  return Array.from(scope.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter((r) => r.name === el.name);
}

/**
 * The options wrapper of a choice: the nearest ancestor with 2+ such controls and no other kind of
 * field (React forms often give radios no name, or a different name each). Radios of a real named
 * group of another question are left out.
 */
function optionWrapper(el: Element, doc: Document, isOption: (e: Element) => boolean): Element[] {
  let cur = el.parentElement;
  // close by only: never the whole form (that would merge separate questions)
  for (let i = 0; cur && i < 3 && cur !== doc.body && cur.tagName !== 'FORM'; i++, cur = cur.parentElement) {
    const opts = Array.from(cur.querySelectorAll('input, [role="radio"], [role="checkbox"]')).filter(isOption);
    if (opts.length < 2) continue;
    const others = controlsIn(cur).filter((c) => !isOption(c) && !opts.some((o) => o.contains(c) || labelElement(o)?.contains(c)));
    if (others.length) return [el];
    return opts.filter((o) => o === el || namedGroup(o, doc).length < 2);
  }
  return [el];
}

function radioMembers(el: Element, doc: Document): Element[] {
  const named = namedGroup(el, doc);
  if (named.length > 1) return named;
  const group = el.closest('[role="radiogroup"]');
  if (group) {
    const inGroup = Array.from(group.querySelectorAll('[role="radio"], input[type="radio"]'));
    if (inGroup.length > 1) return inGroup;
  }
  return optionWrapper(el, doc, isRadioEl);
}

/** Exactly "Yes" and "No", in either order: a one-of question however it is drawn. */
function yesNoOptions(texts: string[]): boolean {
  if (texts.length !== 2) return false;
  const [a, b] = texts.map((t) => t.trim().toLowerCase().replace(/[^a-z]/g, ''));
  return (a === 'yes' && b === 'no') || (a === 'no' && b === 'yes');
}

function checkboxMembers(el: Element, doc: Document): Element[] {
  const isBox = (e: Element) => (e instanceof HTMLInputElement && e.type === 'checkbox') || e.getAttribute('role') === 'checkbox';
  if (el instanceof HTMLInputElement && el.name) {
    const scope = el.form ?? doc;
    const same = Array.from(scope.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).filter((c) => c.name === el.name);
    if (same.length > 1) return same;
  }
  const group = el.closest('fieldset, [role="group"], [role="radiogroup"]');
  if (group) {
    const boxes = Array.from(group.querySelectorAll(CONTROL_SEL)).filter(isBox);
    const others = controlsIn(group).filter((c) => !isBox(c));
    if (boxes.length > 1 && !others.length) return boxes;
  }
  // unnamed checkboxes under one question ("Which tools do you use?"): a group only when there is
  // question text besides the option labels (two separate consent boxes stay separate)
  const boxes = optionWrapper(el, doc, isBoxEl);
  if (boxes.length > 1) {
    const container = questionContainer(boxes);
    const optionTexts = boxes.map((b) => optionText(b));
    if (cleanLabel(containerRaw(container, boxes, optionTexts)).length >= 3 && optionTexts.every((t) => t.length <= 80)) return boxes;
  }
  return [el];
}

function buttonGroup(el: Element): Element[] {
  const parent = el.parentElement;
  if (!parent) return [el];
  const btns = Array.from(parent.querySelectorAll(':scope > button[aria-pressed], :scope > * > button[aria-pressed]'));
  return btns.length ? btns : [el];
}

/**
 * A button that moves the form on, never an answer: the group it stands in is no question.
 * (Recruiterflow's answer buttons carry no type at all, so a pair of them cannot be told apart by that.)
 */
const NAV_BUTTON_RE =
  /^(submit|continue|next|back|previous|prev|cancel|close|done|finish|save( (and|&) (continue|next))?|apply( now)?|add|\+ ?add\b.*|remove|delete|clear|reset|edit|upload|browse|choose file|attach|sign ?in|log ?in|sign ?up|register|skip|search)$/i;

/**
 * The question a pill group answers. Plain buttons are no controls, so the question container climbs right past
 * the question and takes in the whole section: on Recruiterflow both Yes/No questions were labelled "Additional
 * Questions Are you legally authorized… Will you now or in the future…" — the same text for both. This looks for
 * the nearest words above the buttons instead ( `<p class="form-label">` ), and stops at another group's buttons.
 */
function pillLabel(parent: Element): string {
  for (let cur: Element | null = parent.parentElement, i = 0; cur && i < 4; cur = cur.parentElement, i++) {
    const above = Array.from(cur.querySelectorAll('p, label, legend, h3, h4, h5, [class*="label" i], [class*="question" i]')).filter(
      (e) =>
        !isOwnUi(e) &&
        isVisible(e) &&
        !e.contains(parent) &&
        !parent.contains(e) &&
        !!(e.compareDocumentPosition(parent) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !e.querySelector('button, input, select, textarea')
    );
    const t = cleanLabel(textOf(above[above.length - 1] ?? parent.ownerDocument.createElement('p')));
    if (t && t.length <= 300 && !isGenericLabel(t)) return t;
    // another question's buttons in this ancestor: the words up here belong to the section, not to this question
    if (Array.from(cur.querySelectorAll('button')).some((b) => !parent.contains(b))) break;
  }
  return '';
}

/** Yes/No pill buttons without aria-pressed (Ashby, Recruiterflow): 2-6 short buttons in a question container. */
function pillGroups(doc: Document, claimed: Set<Element>): FieldRef[] {
  const out: FieldRef[] = [];
  const seen = new Set<Element>();
  for (const btn of deepQueryAll<HTMLButtonElement>(doc, 'button')) {
    if (claimed.has(btn) || isOwnUi(btn) || !isVisible(btn)) continue;
    const parent = btn.parentElement;
    if (!parent || seen.has(parent)) continue;
    seen.add(parent);
    const btns = Array.from(parent.children).filter((c): c is HTMLButtonElement => c.tagName === 'BUTTON');
    if (btns.length < 2 || btns.length > 6) continue;
    // what else stands beside them must be small furniture (Recruiterflow's "Clear" next to a chosen Yes / No),
    // never another field
    const others = Array.from(parent.children).filter((c) => c.tagName !== 'BUTTON');
    if (others.length > 2 || others.some((o) => o.querySelector(CONTROL_SEL) || textOf(o).length > 40)) continue;
    const texts = btns.map((b) => textOf(b));
    if (texts.some((t) => !t || t.length > 40 || NAV_BUTTON_RE.test(t))) continue;
    if (!texts.some((t) => /^(yes|no)$/i.test(t)) && btns.length > 3) continue;
    if (parent.closest('form, [role="form"], main, [class*="application" i]') === null && !/yes|no/i.test(texts.join(' '))) continue;
    const ref = makeRef('button_group', 'single_choice', parent, btns, btns.map((b, i) => ({ t: texts[i]!, el: b })), pillLabel(parent) || undefined);
    if (!ref.field.label || ref.field.label === '(no label)') continue;
    btns.forEach((b) => claimed.add(b));
    out.push(ref);
  }
  return out;
}

/** Read the page (sync part). Custom dropdown options are read by `harvestOptions`. */
export function readFormSync(doc: Document): FieldRef[] {
  const refs: FieldRef[] = [];
  const claimed = new Set<Element>();
  extraControls = findDropdownTriggers(doc);
  const claim = (els: Element[]) => els.forEach((e) => claimed.add(e));

  for (const el of deepQueryAll(doc, CONTROL_SEL)) {
    if (claimed.has(el) || !isCandidate(el)) continue;
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : '';
    const role = el.getAttribute('role');

    if (tag === 'select') {
      const sel = el as HTMLSelectElement;
      const options = Array.from(sel.options)
        .filter((o, i) => !isPlaceholderOption(textOf(o), o.getAttribute('value'), i))
        .map((o) => ({ t: textOf(o) || o.value, el: o as Element }));
      refs.push(makeRef('native_select', sel.multiple ? 'multi_choice' : 'single_choice', el, [], options));
      claim([el]);
      continue;
    }
    if (type === 'radio' || role === 'radio') {
      const members = radioMembers(el, doc).filter((m) => !claimed.has(m));
      refs.push(makeRef('radio_group', 'single_choice', el, members, members.map((m) => ({ t: optionText(m), el: m }))));
      claim(members);
      continue;
    }
    if (type === 'checkbox' || role === 'checkbox' || role === 'switch') {
      const members = checkboxMembers(el, doc).filter((m) => !claimed.has(m));
      if (members.length > 1) {
        const opts = members.map((m) => ({ t: optionText(m), el: m }));
        // a Yes / No pair of TICK BOXES is one-of, not "tick all that apply": Jobvite draws its required
        // "Are you legally authorized to work in the United States?" as two boxes that behave like radio buttons
        // (Abrigo, 2026-12-30), so exactly one is ticked and the other left clear
        refs.push(makeRef('checkbox_group', yesNoOptions(opts.map((o) => o.t)) ? 'single_choice' : 'multi_choice', el, members, opts));
      } else refs.push(makeRef('checkbox', 'checkbox', el, [el], []));
      claim(members);
      continue;
    }
    if (tag === 'button' && el.hasAttribute('aria-pressed')) {
      const members = buttonGroup(el).filter((m) => !claimed.has(m));
      refs.push(makeRef('button_group', members.length > 1 ? 'single_choice' : 'checkbox', el.parentElement ?? el, members, members.map((m) => ({ t: textOf(m), el: m }))));
      claim(members);
      continue;
    }
    if (type === 'file') {
      refs.push(makeRef('file', 'file', el, [], []));
      claim([el]);
      continue;
    }
    if (isCombobox(el)) {
      // one widget = one field: claim the inputs/buttons of the same dropdown
      const root = el.closest('[class*="select__control" i], [class*="-control" i], [class*="select-container" i], [data-automation-id*="select" i]') ?? el;
      claim([el, ...Array.from(root.querySelectorAll(CONTROL_SEL))]);
      refs.push(makeRef('combobox', 'single_choice', el, [], []));
      continue;
    }
    const parts = datePartsAt(el);
    if (parts) {
      const ref = makeRef('date_parts', 'date', parts[0]!.el, parts.map((p) => p.el), []);
      ref.dateParts = parts.map((p) => p.part);
      ref.field.hint = parts.map((p) => ({ M: 'MM', D: 'DD', Y: 'YYYY' })[p.part]).join('/');
      refs.push(ref);
      claim(parts.map((p) => p.el));
      continue;
    }
    if (isTextLike(el) && isSuggestBox(el)) {
      // type, then pick a suggestion (typed text alone is cleared by the site)
      refs.push(makeRef('combobox', 'search_choice', el, [], []));
      claim([el]);
      continue;
    }
    if (isTextLike(el)) {
      refs.push(makeRef(el.getAttribute('contenteditable') !== null || role === 'textbox' ? 'contenteditable' : 'native_text', textKind(el), el, [], []));
      claim([el]);
    }
  }
  // custom dropdowns found by their look ("Please select" boxes)
  for (const trigger of extraControls) {
    if (claimed.has(trigger) || refs.some((r) => r.el === trigger || r.members.includes(trigger))) continue;
    const ref = makeRef('combobox', 'single_choice', trigger, [], []);
    // a hidden real <select> in the same question: take its options, drop it as a separate field
    const twin = refs.find((r) => r.kind === 'native_select' && !isVisible(r.el) && (ref.container.contains(r.el) || r.container.contains(trigger)));
    if (twin) {
      ref.field.options = twin.field.options;
      ref.field.optionsTruncated = twin.field.optionsTruncated;
      ref.nativeSelect = twin.el as HTMLSelectElement;
      if (twin.field.label && twin.field.label !== '(no label)') ref.field.label = twin.field.label;
      ref.field.required = ref.field.required || twin.field.required;
      refs.splice(refs.indexOf(twin), 1);
    }
    claimed.add(trigger);
    refs.push(ref);
  }
  refs.push(...pillGroups(doc, claimed));
  nameSharedLabels(refs);
  refs.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  optionalConvention(refs);
  for (const r of refs) {
    // a State / Country / City dropdown or search box is answered from the profile too ("FL" -> "FL - Florida")
    if (!r.field.meaning && (r.field.kind === 'single_choice' || r.field.kind === 'search_choice')) {
      const m = detectMeaning(r.field.label);
      if (m === 'state' || m === 'country' || m === 'city' || m === 'location') r.field.meaning = m;
    }
  }
  return refs;
}

/**
 * Boxes that ended up with the SAME question label take their own placeholder instead. Recruiterflow draws its
 * Experience block as Company / Title / Start Date under one "Experience" label and gives each box nothing but a
 * placeholder: all three were read as "Experience" (2026-12-29), so the answer engine could not tell them apart
 * and the work history matched none of them. Only boxes whose placeholder is their own are renamed.
 */
function nameSharedLabels(refs: FieldRef[]): void {
  const groups = new Map<string, FieldRef[]>();
  for (const r of refs) {
    const key = normText(r.field.label ?? '');
    if (key) groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const r of group) {
      const ph = (r.el.getAttribute('placeholder') ?? '').trim();
      if (!ph || isGenericLabel(ph) || normText(ph) === normText(r.field.label)) continue;
      if (group.some((o) => o !== r && normText((o.el.getAttribute('placeholder') ?? '').trim()) === normText(ph))) continue;
      r.field.label = cleanLabel(ph);
      if (r.field.hint && normText(r.field.hint) === normText(r.field.label)) r.field.hint = undefined;
      if (r.kind === 'native_text' || r.kind === 'contenteditable') {
        const el = r.el as HTMLInputElement;
        r.field.meaning = detectMeaning(r.field.label, { autocomplete: el.getAttribute('autocomplete') ?? undefined, name: el.name, type: el.type });
      }
    }
  }
}

/**
 * Forms that mark the OPTIONAL questions ("(optional)") instead of the required ones: when no question
 * on the page has a required clue but some say "optional", every other question is required.
 */
export function optionalConvention(refs: Array<{ field: ScannedField }>): void {
  const questions = refs.filter((r) => r.field.kind !== 'file');
  if (questions.some((r) => r.field.required) || !questions.some((r) => r.field.optional)) return;
  for (const r of questions) if (!r.field.optional) r.field.required = true;
}

// ---------------------------------------------------------------- custom dropdowns

const OPTION_SEL = '[role="option"], [class*="option" i]:not([class*="options" i]), li';

export function optionNodes(list: Element): Element[] {
  const byRole = Array.from(list.querySelectorAll('[role="option"]'));
  if (byRole.length) return byRole;
  const byClass = Array.from(list.querySelectorAll('[class*="option" i]')).filter((e) => !e.querySelector('[class*="option" i]'));
  if (byClass.length) return byClass;
  const lis = Array.from(list.querySelectorAll('li'));
  if (lis.length) return lis;
  // plain <div>s (no roles, no "option" class): the short text items of the list
  const leaves = Array.from(list.querySelectorAll('div, span, a, p, button')).filter((e) => {
    const t = textOf(e);
    return t && t.length <= 120 && !Array.from(e.children).some((c) => textOf(c));
  });
  return leaves.length >= 2 ? leaves : [];
}

function visibleLists(doc: Document): Element[] {
  return deepQueryAll(doc, '[role="listbox"], [class*="menu" i], [class*="dropdown" i], [class*="popover" i], ul').filter(
    (e) => !isOwnUi(e) && isVisible(e) && optionNodes(e).length > 0
  );
}

/** Attributes a dropdown uses to name its list (BambooHR: data-menu-id). */
const LIST_ATTRS = ['aria-controls', 'aria-owns', 'data-menu-id'];

/** A list box that opened but is still empty (its options load after opening: BambooHR's states for the country). */
function emptyListOpened(trigger: Element, added: Element[]): boolean {
  // a search box shows an empty list until something is typed: not this case
  if (trigger instanceof HTMLInputElement) return false;
  const doc = trigger.ownerDocument;
  const id = trigger.getAttribute('data-menu-id') ?? trigger.getAttribute('aria-controls');
  if (id && byId(trigger, id)) return true;
  return added.some((a) => a.isConnected && !isOwnUi(a) && /listbox|menu|popover|dropdown/i.test(`${a.getAttribute('role') ?? ''} ${a.getAttribute('class') ?? ''}`));
}

/** The list that opened for this trigger. */
function openList(trigger: Element, before: Set<Element>, added: Element[]): Element | null {
  const doc = trigger.ownerDocument;
  for (const attr of LIST_ATTRS) {
    const id = trigger.getAttribute(attr) ?? trigger.querySelector(`[${attr}]`)?.getAttribute(attr);
    const target = id ? byId(trigger, id) : null;
    if (target && optionNodes(target).length) return target;
  }
  for (const a of added) {
    if (!a.isConnected || isOwnUi(a)) continue;
    const list = a.matches('[role="listbox"]') ? a : (a.querySelector('[role="listbox"]') ?? a);
    if (optionNodes(list).length >= 1) return list;
  }
  return visibleLists(doc).find((l) => !before.has(l)) ?? null;
}

/**
 * Watches the WHOLE page for a list that pops up (a suggestion list is often drawn in a portal at the end of
 * <body>, far from its box: SmartRecruiters' city search is one, and its suggestions were not found at all —
 * 'No suggestion for "Longwood, Florida, United States": the box was cleared' although the page showed
 * "Longwood, FL, US", 2026-12-30). Start it before typing, ask it for the list, stop it when done.
 */
export function watchForList(doc: Document): { find(trigger: Element): Element | null; stop(): void } {
  const before = new Set(visibleLists(doc));
  const added: Element[] = [];
  const mo = new MutationObserver((recs) => recs.forEach((r) => r.addedNodes.forEach((n) => n.nodeType === 1 && added.push(n as Element))));
  mo.observe(doc.body, { childList: true, subtree: true });
  return {
    find: (trigger: Element) => openList(trigger, before, added),
    stop: () => mo.disconnect()
  };
}

export async function openDropdown(ref: FieldRef): Promise<Element | null> {
  const doc = ref.el.ownerDocument;
  const before = new Set(visibleLists(doc));
  const added: Element[] = [];
  const mo = new MutationObserver((recs) => recs.forEach((r) => r.addedNodes.forEach((n) => n.nodeType === 1 && added.push(n as Element))));
  mo.observe(doc.body, { childList: true, subtree: true });
  try {
    if (ref.macro) {
      for (const s of ref.macro.open) {
        const t = findBySig(doc, s);
        if (t) humanClick(t);
        await sleep(150);
      }
    } else {
      // the element itself first; some widgets listen on the wrapper ("control") instead
      humanClick(ref.el);
      if (ref.el instanceof HTMLInputElement) pressKey(ref.el, 'ArrowDown');
      const first = await waitFor(() => openList(ref.el, before, added), 700);
      if (first) return first;
      const wrapper = ref.el.closest('[class*="control" i], [class*="select" i]');
      if (!wrapper || wrapper === ref.el) return null;
      humanClick(wrapper);
    }
    const list = await waitFor(() => openList(ref.el, before, added), 900);
    if (list) return list;
    // it opened, but its options are still loading: give them a moment
    return emptyListOpened(ref.el, added) ? await waitFor(() => openList(ref.el, before, added), 4000, 150) : null;
  } finally {
    mo.disconnect();
  }
}

export function closeDropdown(ref: FieldRef): void {
  const active = ref.el.ownerDocument.activeElement ?? ref.el;
  pressKey(active, 'Escape');
  pressKey(ref.el, 'Escape');
  // Workday's prompt stays open on Escape (WFS / Baker Hughes 2026-12-07: still open when the job stopped, and every
  // later try to open it again closed it instead): a click beside the form closes it
  // (a full-screen picker: its "Done")
  const pop = isPromptBox(ref.el) ? promptPopup(ref.el) : null;
  const dlg = promptDialogOf(pop);
  if (dlg) pressPromptDone(dlg);
  else if (pop) clickBeside(ref.el.ownerDocument);
  (ref.el.ownerDocument.activeElement as HTMLElement | null)?.blur?.();
}

/** A click on an empty spot of the page (its title), the way a person closes a list: Workday closes its lists on it. */
export function clickBeside(doc: Document): void {
  const spot = doc.querySelector('[data-automation-id="applyFlowPage"] h2, [data-automation-id="progressBar"], main h1, main h2, h1, h2') ?? doc.body;
  const base = { bubbles: true, cancelable: true, composed: true, button: 0, view: doc.defaultView };
  const PE = doc.defaultView?.PointerEvent ?? MouseEvent;
  spot.dispatchEvent(new PE('pointerdown', { ...base, pointerType: 'mouse', isPrimary: true } as PointerEventInit));
  spot.dispatchEvent(new MouseEvent('mousedown', base));
  spot.dispatchEvent(new PE('pointerup', { ...base, pointerType: 'mouse', isPrimary: true } as PointerEventInit));
  spot.dispatchEvent(new MouseEvent('mouseup', base));
  spot.dispatchEvent(new MouseEvent('click', base));
}

/**
 * What an empty list says instead of options: Workday's School / Skills prompts show "No Items." until a search
 * ran (that line is never a choice: DeepSeek used to "pick" it).
 */
export const NO_ITEMS = /^(no options|loading|no results|no items|no matches|no matching|nothing found|no data)\b/i;

/** All option texts of an open list; scrolls virtual lists to load more. */
export async function readListOptions(list: Element, max = 400): Promise<Array<{ t: string; el: Element }>> {
  const seen = new Map<string, Element>();
  // lists that fill in after they open (Workday's prompt shows 2 options, then all 11): read once they stop growing
  let count = optionNodes(list).length;
  for (let i = 0, still = 0; i < 12 && still < 2; i++) {
    await sleep(150);
    const n = optionNodes(list).length;
    still = n === count && n > 0 ? still + 1 : 0;
    count = n;
  }
  const scroller = (list.scrollHeight > list.clientHeight ? list : list.querySelector('[class*="scroll" i], [style*="overflow" i]')) as HTMLElement | null;
  // (a list left scrolled down shows its first options no more: read from the top)
  if (scroller && scroller.scrollTop > 0) {
    scroller.scrollTop = 0;
    await sleep(150);
  }
  for (let round = 0; round < 25; round++) {
    const before = seen.size;
    for (const o of optionNodes(list)) {
      const t = cleanLabel(textOf(o));
      if (t && !seen.has(t) && !NO_ITEMS.test(t)) seen.set(t, o);
    }
    if (seen.size >= max || !scroller || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) break;
    scroller.scrollTop += Math.max(200, scroller.clientHeight);
    await sleep(120);
    if (seen.size === before && round > 2) break;
  }
  // back at the top: a virtual list (Workday's) has dropped the first options while scrolling, and they are the
  // ones most often clicked next
  if (scroller && scroller.scrollTop > 0) {
    scroller.scrollTop = 0;
    await sleep(150);
  }
  const out = [...seen.entries()].map(([t, el]) => ({ t, el, at: rowIndex(el) }));
  // in the list's own order when its rows tell their place (a virtual list's elements are not always in it)
  if (out.every((o) => o.at !== null) && new Set(out.map((o) => o.at)).size === out.length) out.sort((a, b) => a.at! - b.at!);
  return out.map(({ t, el }) => ({ t, el }));
}

/**
 * The option element for `o` as the list shows it NOW. A virtual list (Workday's) keeps only the rows in view: the
 * element read before may be gone, or show another option. Looked up again by its text, scrolled into view.
 */
export async function liveOption(list: Element, t: string, hint?: Element): Promise<Element | null> {
  const textNow = (e: Element) => cleanLabel(textOf(e));
  if (hint && hint !== list && hint.isConnected && list.contains(hint) && textNow(hint) === t) return hint;
  const find = () => {
    const rows = optionNodes(list);
    return rows.find((e) => textNow(e) === t) ?? rows.find((e) => normText(textNow(e)) === normText(t)) ?? null;
  };
  const now = find();
  if (now) return now;
  const sc = scrollerOf(list);
  if (!sc) return null;
  sc.scrollTop = 0;
  await sleep(150);
  for (let i = 0; i < 80; i++) {
    const el = find();
    if (el) return el;
    if (atEnd(sc)) return null;
    sc.scrollTop += Math.max(64, Math.floor(sc.clientHeight * 0.6));
    await sleep(150);
  }
  return null;
}

/** The element that scrolls a list (the list itself, or a box inside it); null when it shows everything. */
function scrollerOf(list: Element): HTMLElement | null {
  const l = list as HTMLElement;
  if (l.scrollHeight > l.clientHeight + 2) return l;
  const inner = list.querySelector<HTMLElement>('[class*="scroll" i], [style*="overflow" i]');
  return inner && inner.scrollHeight > inner.clientHeight + 2 ? inner : null;
}

const atEnd = (s: HTMLElement) => s.scrollTop + s.clientHeight >= s.scrollHeight - 2;

/** Separator of a list with levels: "Job Board › LinkedIn" (DeepSeek picks the full path). */
export const LEVEL_SEP = ' › ';

/** An option that opens a deeper list instead of being chosen (Workday "Job Board >"). */
export function isGroupOption(el: Element): boolean {
  const hp = el.getAttribute('aria-haspopup');
  if (hp === 'true' || hp === 'menu' || hp === 'listbox') return true;
  if (el.getAttribute('aria-expanded') === 'false' && el.getAttribute('role') !== 'option') return true;
  // Workday: a row with a "side charm" (its ">") opens a deeper level
  if (el.matches('[data-uxi-multiselectlistitem-hassidecharm="true"]') || el.querySelector('[data-uxi-multiselectlistitem-hassidecharm="true"]')) return true;
  return !!el.querySelector('[class*="chevron-right" i], [class*="chevronright" i], [class*="arrow-right" i], [class*="caret-right" i], [data-automation-id*="chevron" i], [data-icon*="chevron-right" i]');
}

/** A "← Job Board" / "Back" row at the top of a deeper list (not a choice). */
export function isBackOption(text: string, group?: string): boolean {
  const t = text.trim();
  return /^(←|‹|<|back\b|go back|previous)/i.test(t) || (!!group && normText(t) === normText(group));
}

/** The list that is open right now for this field (also after the site re-drew it for a deeper level). */
export function findOpenList(ref: FieldRef): Element | null {
  const doc = ref.el.ownerDocument;
  for (const attr of LIST_ATTRS) {
    const id = ref.el.getAttribute(attr) ?? ref.el.querySelector(`[${attr}]`)?.getAttribute(attr);
    const target = id ? byId(ref.el, id) : null;
    if (target && isVisible(target) && optionNodes(target).length) return target;
  }
  // real lists only (role listbox / menu): never a bullet list of the job description
  const pool = deepQueryAll(doc, '[role="listbox"], [role="menu"]').filter(
    (l) => !isOwnUi(l) && isVisible(l) && optionNodes(l).length > 0 && !l.closest('[data-automation-id="selectedItemList"]') && !l.querySelector('[data-automation-id="selectedItemList"]')
  );
  // the innermost list (a wrapper "menu" around the listbox is not the list itself)
  const inner = pool.filter((l) => !pool.some((o) => o !== l && l.contains(o)));
  return inner[inner.length - 1] ?? null;
}

/** Option texts of a list as they are now (no scrolling): to see that a deeper level opened. */
export function listTexts(list: Element | null): string {
  return list ? optionNodes(list).map((o) => cleanLabel(textOf(o))).join('|') : '';
}

/** Wait until the open list shows other options than `before` (a deeper level opened). */
export async function waitOtherLevel(ref: FieldRef, before: string, ms: number): Promise<Element | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(150);
    const l = findOpenList(ref);
    const t = listTexts(l);
    if (l && t && t !== before) return l;
  }
  return null;
}

/**
 * The options of one group of a list with levels: open the dropdown, click the group, read what shows up.
 * Null when the group did not open a deeper list.
 */
async function readGroup(ref: FieldRef, group: string): Promise<string[] | null> {
  let list = await openDropdown(ref);
  if (!list) return null;
  try {
    let top = await readListOptions(list);
    let hit = top.find((o) => normText(o.t) === normText(group));
    if (!hit) {
      // the dropdown opened inside the last group: go back up first
      const back = top.find((o) => isBackOption(o.t)) ?? null;
      const backEl = back?.el ?? list.parentElement?.querySelector('[data-automation-id*="back" i], [aria-label^="back" i], [class*="back-button" i]') ?? null;
      if (!backEl) return null;
      const before = listTexts(list);
      humanClick(backEl);
      list = (await waitOtherLevel(ref, before, 1500)) ?? list;
      top = await readListOptions(list);
      hit = top.find((o) => normText(o.t) === normText(group));
      if (!hit) return null;
    }
    const before = listTexts(list);
    humanClick(optionTarget(hit.el));
    const deeper = await waitOtherLevel(ref, before, 2500);
    if (!deeper) return null;
    return (await readListOptions(deeper)).map((o) => o.t).filter((t) => !isBackOption(t, group) && !isPlaceholderText(t));
  } finally {
    closeDropdown(ref);
    await sleep(120);
  }
}

// ---------------------------------------------------------------- Workday prompts

/*
 * Workday's prompt lists (a search box with data-uxi-widget-type="selectinput": "How Did You Hear About Us?", Phone
 * Code, Degree…), as real pages showed them (snapshots 2026-12-07/08: WFS, Baker Hughes, BCBSRI, SEH):
 * - the list opens in a popup at the end of the page that names its box: its data-associated-widget is the box's
 *   data-uxi-multiselect-id;
 * - a group row (its ">": data-uxi-multiselectlistitem-hassidecharm="true") opens a deeper level in the same list,
 *   under a header "← Direct" (backButton, promptTitle); a choice row (a radio) is chosen: a pill shows in the box;
 * - the list is VIRTUAL (ReactVirtualized): only the ~10 rows in view exist. Reading a long list scrolls it, and that
 *   drops the rows read first: WFS's "Direct" (25 choices) was read to its end, then one of its first rows was
 *   clicked: no longer on the page, nothing happened ("Could not choose the option."). So a row is looked up again by
 *   its text, scrolled into view, right before every click, and every click is checked by what it did;
 * - Escape does not close it (it was still open when those jobs stopped, and opening it "again" closed it): a click
 *   beside the form does.
 */

/** A Workday prompt's popup (a list under the box, or a full-screen picker in a narrow window). */
export const PROMPT_POPUP_SEL = '[data-automation-id="responsiveMonikerPrompt"], [data-automation-id="monikerSearchBoxFullscreen"], [data-associated-widget]';

/**
 * Workday's full-screen picker: in a narrow window a prompt (Field of Study, Skills) opens as a dialog over the whole
 * page (width 100vw, height 100dvh) with its own Search box, its list and a "Done" button. A row clicked there is
 * only taken when "Done" is pressed; Escape or a click beside it does nothing (two were left open, 2026-12-07,
 * and hid the whole step: "no Next"). This is the dialog around a popup / list, if it is one.
 */
export function promptDialogOf(el: Element | null | undefined): HTMLElement | null {
  const d = el?.closest<HTMLElement>('[role="dialog"]');
  return d && d.querySelector('[data-automation-id="responsiveMonikerPrompt"]') ? d : null;
}

/** Every Workday full-screen picker open on the page. */
export function openPromptDialogs(doc: Document): HTMLElement[] {
  return Array.from(doc.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(
    (d) => !!d.querySelector('[data-automation-id="responsiveMonikerPrompt"]') && isVisible(d)
  );
}

/** The picker's own Search box (the box on the page behind it takes no typing while it is open). */
export function promptDialogSearch(dlg: Element): HTMLInputElement | null {
  return dlg.querySelector<HTMLInputElement>('[data-automation-id="monikerSearchBoxFullscreen"] input, input[data-automation-id="searchBox"]');
}

/** The picker's "Done" button (it takes the rows clicked), else its X. */
function promptDialogClose(dlg: Element): Element | null {
  const done = Array.from(dlg.querySelectorAll('button')).find((b) => /^(done|ok|apply|select)$/i.test(textOf(b).trim()));
  return done ?? dlg.querySelector('[data-automation-id="icon"], [aria-label="Close" i], [data-automation-id="closeButton"]');
}

/** Press the picker's "Done" (a script click). False = it has none. */
export function pressPromptDone(dlg: Element): boolean {
  const b = promptDialogClose(dlg);
  if (!b) return false;
  humanClick(b);
  return true;
}

/** Close a full-screen picker with its "Done" (a real click when a script click did not close it). True = closed. */
export async function closePromptDialog(dlg: Element, trusted?: { click(el: Element): Promise<boolean> }): Promise<boolean> {
  const gone = () => !dlg.isConnected || !isVisible(dlg);
  if (!pressPromptDone(dlg)) return gone();
  if (await waitFor(gone, 1200, 80)) return true;
  const b = promptDialogClose(dlg);
  if (trusted && b) {
    await trusted.click(b);
    if (await waitFor(gone, 1500, 80)) return true;
  }
  return gone();
}

/** The id that ties a Workday prompt box to its popup. */
export function promptWidgetId(el: Element): string {
  return el.getAttribute('data-uxi-multiselect-id') || el.closest('[data-automation-id="multiSelectContainer"]')?.id || '';
}

/** This prompt box's popup while it is open. */
export function promptPopup(el: Element): Element | null {
  const id = promptWidgetId(el);
  if (!id) return null;
  const pop = Array.from(el.ownerDocument.querySelectorAll('[data-associated-widget]')).find((p) => p.getAttribute('data-associated-widget') === id);
  return pop && isVisible(pop) ? pop : null;
}

/** The list open now for this prompt: its popup's list (a page whose popups carry no names: the open list). */
export function promptList(ref: FieldRef): Element | null {
  const pop = promptPopup(ref.el);
  if (pop) {
    const l = pop.querySelector('[data-automation-id="activeListContainer"]') ?? pop.querySelector('[role="listbox"]');
    return l && isVisible(l) ? l : null;
  }
  // another box's popup is open: nothing of this one's
  if (Array.from(ref.el.ownerDocument.querySelectorAll('[data-associated-widget]')).some((p) => isVisible(p) && !!p.querySelector('[role="listbox"]'))) return null;
  return findOpenList(ref);
}

/** The deeper level a prompt's list shows (its header "← Direct"); '' at the first level. */
export function promptLevel(list: Element | null): string {
  const pop = list?.closest('[data-associated-widget], [data-uxi-widget-type="prompt"]');
  const title = pop?.querySelector('[data-automation-id="promptTitle"]');
  return title ? (title.getAttribute('title') || textOf(title)).trim() : '';
}

const rowText = (e: Element) => cleanLabel(textOf(e));

/**
 * Another prompt's list or full-screen picker left open (a Skills search's results: SC Blues' "Field of Study" could
 * not be opened under it; the phone code's list read as "How Did You Hear About Us?" options, Quantiphi, 2026-12-07):
 * closed first ("Done" for a picker, else Escape and a click beside the form).
 */
async function closeOtherPrompts(ref: FieldRef): Promise<void> {
  const doc = ref.el.ownerDocument;
  const mine = promptWidgetId(ref.el);
  const others = () =>
    Array.from(doc.querySelectorAll('[data-associated-widget]')).filter((p) => (!mine || p.getAttribute('data-associated-widget') !== mine) && isVisible(p) && !!p.querySelector('[role="listbox"]'));
  if (!others().length) return;
  for (const d of openPromptDialogs(doc)) if (others().some((p) => d.contains(p))) await closePromptDialog(d);
  if (!others().length) return;
  pressKey(doc.activeElement ?? doc.body, 'Escape');
  if (await waitFor(() => !others().length, 400, 80)) return;
  clickBeside(doc);
  await waitFor(() => !others().length, 1200, 80);
}

/** Open this prompt's list. One open already is taken as it is: clicking the box again can close it. */
export async function openPrompt(ref: FieldRef): Promise<Element | null> {
  const ready = () => {
    const l = promptList(ref);
    return l && optionNodes(l).length ? l : null;
  };
  if (promptList(ref)) return waitFor(ready, 4000, 100); // (its rows may still be loading)
  await closeOtherPrompts(ref);
  const box = ref.el.closest('[data-automation-id="multiSelectContainer"]') ?? comboRoot(ref.el);
  const icon = box.querySelector('[data-automation-id="promptSearchButton"], [data-automation-id="promptIcon"]');
  for (const target of [ref.el, icon]) {
    if (!target) continue;
    humanClick(target);
    if (target === ref.el && ref.el instanceof HTMLInputElement) pressKey(ref.el, 'ArrowDown');
    if (await waitFor(() => promptList(ref), 2500, 100)) return waitFor(ready, 4000, 100);
  }
  return null;
}

/**
 * Close this prompt's list: Escape, and when it stays open (Workday's does), a click beside the form. A full-screen
 * picker is closed with its "Done" (that also takes the row clicked in it).
 */
export async function closePrompt(ref: FieldRef, trusted?: { click(el: Element): Promise<boolean> }): Promise<void> {
  const list = promptList(ref);
  if (!list) return;
  const dlg = promptDialogOf(list);
  if (dlg) {
    await closePromptDialog(dlg, trusted);
    return;
  }
  pressKey(list, 'Escape');
  pressKey(ref.el, 'Escape');
  if (await waitFor(() => !promptList(ref), 400, 80)) return;
  clickBeside(ref.el.ownerDocument);
  await waitFor(() => !promptList(ref), 1200, 80);
}

/** Every row of the level the list shows now, with its kind (a group opens a deeper level). Read from the top. */
export async function promptRows(ref: FieldRef, max = 400): Promise<Array<{ t: string; group: boolean }>> {
  let list = promptList(ref);
  if (!list) return [];
  // rows fill in after the list opens (2, then 11): read once their number stops changing
  let count = optionNodes(list).length;
  for (let i = 0, still = 0; i < 12 && still < 2; i++) {
    await sleep(150);
    list = promptList(ref) ?? list;
    const n = optionNodes(list).length;
    still = n === count && n > 0 ? still + 1 : 0;
    count = n;
  }
  const seen = new Map<string, { group: boolean; at: number }>();
  const take = () => {
    for (const r of optionNodes(list!)) {
      const t = rowText(r);
      if (t && !seen.has(t) && !NO_ITEMS.test(t)) seen.set(t, { group: isGroupOption(r), at: rowIndex(r) ?? 1e6 + seen.size });
    }
  };
  const sc = scrollerOf(list);
  if (sc && sc.scrollTop > 0) {
    sc.scrollTop = 0;
    await sleep(150);
  }
  take();
  for (let round = 0, idle = 0; sc && round < 60 && idle < 3 && seen.size < max && !atEnd(sc); round++) {
    const before = seen.size;
    sc.scrollTop += Math.max(64, sc.clientHeight - 32);
    await sleep(130);
    take();
    idle = seen.size === before ? idle + 1 : 0;
  }
  // back at the top (its first rows are the ones clicked most)
  if (sc && sc.scrollTop > 0) {
    sc.scrollTop = 0;
    await sleep(150);
  }
  // in the list's own order (a virtual list's elements are not always in it)
  return [...seen].sort((a, b) => a[1].at - b[1].at).map(([t, v]) => ({ t, group: v.group }));
}

/** A row's place in its list (Workday: aria-posinset), when the page tells. */
function rowIndex(r: Element): number | null {
  const pos = Number(r.getAttribute('aria-posinset') ?? NaN);
  if (Number.isFinite(pos) && pos > 0) return pos;
  const i = Number(r.querySelector('[data-uxi-multiselectlistitem-index]')?.getAttribute('data-uxi-multiselectlistitem-index') ?? NaN);
  return Number.isFinite(i) && i >= 0 ? i + 1 : null;
}

export type RowClick = 'picked' | 'deeper' | 'nothing';

/**
 * Click the row with this text, looked up again now (scrolled into view), and see what it did: a pill in the box =
 * picked; another level (a new header, or our row gone for others) = deeper. A click that did nothing is done again
 * as a real click (Chrome), then on the row's radio.
 */
export async function clickPromptRow(ref: FieldRef, t: string, trusted?: { click(el: Element): Promise<boolean> }): Promise<RowClick> {
  const was = comboDisplay(ref.el);
  const picked = () => {
    const s = comboDisplay(ref.el);
    return !!s && s !== was;
  };
  for (const way of ['click', 'real', 'radio'] as const) {
    if (way === 'real' && !trusted) continue;
    const list = promptList(ref);
    const row = list ? await liveOption(list, t) : null;
    if (!list || !row) break;
    const radio = row.querySelector('input[type="radio"], input[type="checkbox"]');
    if (way === 'radio' && !radio) continue;
    const level = promptLevel(list);
    const target = way === 'radio' ? radio! : optionTarget(row);
    if (way === 'real') await trusted!.click(target);
    else humanClick(target);
    const did = await waitFor((): RowClick | null => {
      if (picked()) return 'picked';
      const l = promptList(ref);
      if (!l) return null; // closed: its pill may still come
      const lv = promptLevel(l);
      if (lv !== level) return lv ? 'deeper' : null;
      const rows = optionNodes(l);
      // still open, the row marked chosen (the page behind an open list is hidden: its pill shows once it closes)
      const mine = rows.find((r) => rowText(r) === t);
      if (mine && (mine.getAttribute('aria-selected') === 'true' || mine.querySelector('[data-automation-checked="Checked"], input:checked'))) return 'picked';
      return !lv && rows.length && !mine ? 'deeper' : null;
    }, 1500, 100);
    if (did) return did;
    if (!promptList(ref)) break; // closed with no pill
  }
  return picked() ? 'picked' : 'nothing';
}

/** Back to the prompt's first level (Workday opens it again inside the group it was left in). True = there. */
export async function promptToTop(ref: FieldRef, trusted?: { click(el: Element): Promise<boolean> }): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    const list = promptList(ref);
    if (!list) return false;
    const level = promptLevel(list);
    if (!level) return true;
    const pop = list.closest('[data-associated-widget], [data-uxi-widget-type="prompt"]');
    const back = pop?.querySelector('[data-automation-id="backButton"]') ?? pop?.querySelector('[data-uxi-multiselectlistheader-clickable="true"]');
    if (!back) return false;
    const up = () => promptLevel(promptList(ref)) !== level;
    humanClick(back);
    if (await waitFor(up, 1500, 100)) continue;
    if (!trusted) return false;
    await trusted.click(back);
    if (!(await waitFor(up, 1500, 100))) return false;
  }
  return !promptLevel(promptList(ref));
}

/**
 * The prompt open at its first level with this row in it: as it is, else back up, else closed and opened again (a
 * list with no way back). False = that row cannot be reached.
 */
export async function promptShowing(ref: FieldRef, t: string, trusted?: { click(el: Element): Promise<boolean> }): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    if (i) await closePrompt(ref);
    if (!(await openPrompt(ref))) continue;
    await promptToTop(ref, trusted);
    const l = promptList(ref);
    if (l && (await liveOption(l, t))) return true;
  }
  return false;
}

/** The choices inside one group of a prompt; null when it did not open a deeper level. */
async function readPromptGroup(ref: FieldRef, group: string): Promise<string[] | null> {
  if (!(await promptShowing(ref, group))) return null;
  if ((await clickPromptRow(ref, group)) !== 'deeper') return null;
  return (await promptRows(ref)).map((r) => r.t).filter((t) => !isBackOption(t, group) && !isPlaceholderText(t));
}

/**
 * A Workday prompt's options, each group read as "Group › Choice" (up to 15 groups: more takes too long, and then
 * the group is chosen first and a choice inside it at fill time). Null = it did not open.
 */
async function harvestPrompt(ref: FieldRef): Promise<{ texts: string[]; multi: boolean } | null> {
  let list: Element | null = null;
  for (let tryNo = 0; tryNo < 2 && !list; tryNo++) {
    if (tryNo) {
      await closePrompt(ref);
      await sleep(500);
    }
    list = await openPrompt(ref);
  }
  if (!list) return null;
  try {
    await promptToTop(ref);
    const top = (await promptRows(ref)).filter((r) => !isPlaceholderText(r.t));
    const l = promptList(ref) ?? list;
    const multi =
      ref.el.getAttribute('aria-multiselectable') === 'true' ||
      l.getAttribute('aria-multiselectable') === 'true' ||
      !!l.querySelector('[aria-multiselectable="true"]') ||
      !!l.closest('[data-uxi-prompt-type="multiselect"], [data-automation-type="multiSelectPrompt"]');
    const groups = top.filter((r) => r.group);
    if (!groups.length || groups.length > 15) return { texts: top.map((r) => r.t), multi };
    const texts: string[] = [];
    for (const r of top) {
      const sub = r.group ? await readPromptGroup(ref, r.t) : null;
      if (sub?.length) texts.push(...sub.map((s) => `${r.t}${LEVEL_SEP}${s}`));
      else texts.push(r.t);
    }
    return { texts, multi };
  } finally {
    await closePrompt(ref);
  }
}

/**
 * Open each custom dropdown that still needs an answer, read all its options, close it. No options = "type to search".
 * Dropdowns that already show a value are not opened (opening and closing them again is slow and can undo them),
 * nor the ones in `skip` (field signatures already answered in this run). Lists with levels (Workday "How Did You Hear
 * About Us?": Job Board > LinkedIn) are read level by level and become "Job Board › LinkedIn" options.
 */
/** All the lists of one page read are opened within this time (see harvestOptions). */
export const HARVEST_BUDGET_MS = 120_000;

export async function harvestOptions(refs: FieldRef[], opts: { skip?: Set<string>; all?: boolean; budgetMs?: number } = {}): Promise<void> {
  // a time budget for all the lists of one read: on a slow connection each list loads its options late, and a page
  // with many (Rippling, Xplor 2026-12-07) took over 3 min ("No progress"). The lists not read in time are opened
  // when they are filled (their answer is picked by its text)
  const end = Date.now() + (opts.budgetMs ?? HARVEST_BUDGET_MS);
  for (const ref of refs) {
    if (ref.kind !== 'combobox' || ref.field.options?.length || ref.field.kind === 'search_choice') continue;
    if (Date.now() > end) break;
    if (opts.skip?.has(ref.field.sig)) continue;
    if (!opts.all && ref.field.current && !ref.field.invalid) continue;
    if (isPromptBox(ref.el)) {
      // Workday: its own popup, levels read inside it, closed by a click beside the form (see "Workday prompts")
      const got = await harvestPrompt(ref);
      if (!got?.texts.length) {
        ref.field.kind = 'search_choice'; // "No Items." until a search runs (School, Skills)
        continue;
      }
      const all = got.texts.map((t, i) => ({ k: `o${i + 1}`, t }));
      ref.field.options = trimOptions(all, MAX_OPTIONS);
      if (all.length > MAX_OPTIONS) ref.field.optionsTruncated = true;
      if (got.multi) ref.field.kind = 'multi_choice';
      continue;
    }
    // open the list and read it; a list that did not open or showed nothing gets ONE more try before the box counts
    // as "type to search" (Greenhouse Conga 2026-12-07: one Yes/No list among identical ones was not read, DeepSeek
    // then answered "o2" and that was typed into the box)
    let read: { list: Element; raw: Array<{ t: string; el: Element }> } | null = null;
    for (let tryNo = 0; tryNo < 2 && !read; tryNo++) {
      if (tryNo) await sleep(500);
      const list = await openDropdown(ref);
      if (!list) {
        closeDropdown(ref);
        continue;
      }
      const raw = await readListOptions(list);
      if (raw.some((o) => !isPlaceholderText(o.t))) read = { list, raw };
      else closeDropdown(ref);
    }
    if (!read) {
      ref.field.kind = 'search_choice';
      closeDropdown(ref);
      continue;
    }
    const { list, raw } = read;
    const isMulti =
      ref.el.getAttribute('aria-multiselectable') === 'true' ||
      list.getAttribute('aria-multiselectable') === 'true' ||
      !!list.querySelector('[aria-multiselectable="true"]') ||
      /--is-multi\b|\bmulti-?select\b/i.test(`${comboRoot(ref.el).getAttribute('class') ?? ''} ${ref.container.getAttribute('class') ?? ''}`);
    const groups = raw.filter((o) => isGroupOption(o.el)).map((o) => o.t);
    closeDropdown(ref);
    await sleep(80);
    const options = raw.map((o) => o.t).filter((t) => !isPlaceholderText(t));
    if (!options.length) {
      ref.field.kind = 'search_choice';
      continue;
    }
    let texts = options;
    if (groups.length && groups.length <= 15) {
      texts = [];
      for (const t of options) {
        const sub = groups.includes(t) ? await readGroup(ref, t) : null;
        if (sub?.length) texts.push(...sub.map((s) => `${t}${LEVEL_SEP}${s}`));
        else texts.push(t);
      }
    }
    const all = texts.map((t, i) => ({ k: `o${i + 1}`, t }));
    ref.field.options = trimOptions(all, MAX_OPTIONS);
    if (all.length > MAX_OPTIONS) ref.field.optionsTruncated = true;
    if (isMulti) ref.field.kind = 'multi_choice';
  }
}

// ---------------------------------------------------------------- recipes

function refContaining(refs: FieldRef[], el: Element): FieldRef | undefined {
  return refs.find((r) => r.el === el || r.members.includes(el) || r.el.contains(el) || el.contains(r.el) || r.members.some((m) => m.contains(el)));
}

/** Apply Train-mode corrections: skip ignored elements, fix labels/kinds, add missed fields, attach macros. */
export function applyRecipes(doc: Document, refs: FieldRef[], recipes: RecipeData[]): FieldRef[] {
  let out = [...refs];
  for (const r of recipes) {
    for (const s of r.ignore) {
      const el = findBySig(doc, s);
      if (el) out = out.filter((ref) => ref !== refContaining(out, el));
    }
    for (const f of r.fix) {
      const el = findBySig(doc, f.sig);
      const ref = el ? refContaining(out, el) : undefined;
      if (!ref) continue;
      if (f.label) ref.field.label = f.label;
      if (f.kind) ref.field.kind = f.kind;
    }
    for (const a of r.add) {
      const el = findBySig(doc, a.sig);
      if (!el || refContaining(out, el)) continue;
      const kind: RefKind = isTextLike(el) ? (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? 'native_text' : 'contenteditable') : 'combobox';
      const ref = makeRef(kind, a.kind ?? (kind === 'combobox' ? 'single_choice' : textKind(el)), el, [], [], a.label);
      ref.field.label = a.label;
      out.push(ref);
    }
    for (const m of r.macros) {
      const el = findBySig(doc, m.sig);
      const ref = el ? refContaining(out, el) : undefined;
      if (ref) {
        ref.kind = 'combobox';
        ref.macro = { open: m.open, option: m.option };
        if (!ref.field.options?.length) ref.field.kind = 'single_choice';
      }
    }
  }
  return out.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** Full read: fields, recipes, dropdown options, ids f1, f2… in page order. */
export async function readForm(doc: Document, opts: { recipes?: RecipeData[]; harvest?: boolean; skip?: Set<string> } = {}): Promise<ReadResult> {
  let refs = readFormSync(doc);
  if (opts.recipes?.length) refs = applyRecipes(doc, refs, opts.recipes);
  if (opts.harvest !== false) await harvestOptions(refs, { skip: opts.skip });
  const map = new Map<string, FieldRef>();
  refs.forEach((r, i) => {
    r.field.id = `f${i + 1}`;
    map.set(r.field.id, r);
  });
  return { fields: refs.map((r) => r.field), refs: map };
}

/** The field a page element belongs to (for the tooltip). */
export function refForElement(result: ReadResult, el: Element): FieldRef | undefined {
  return refContaining([...result.refs.values()], el);
}
