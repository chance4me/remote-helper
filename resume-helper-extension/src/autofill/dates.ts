/**
 * Dates in forms (docs/PLAN-v5-autobid.md #10): read any answer ("11/21/2026", "November 21, 2026",
 * "Immediately", "2 weeks"), write it in the box's own format ("MM/DD/YYYY", "DD-MM-YYYY", "MM/YYYY"…),
 * and pick it in the site's calendar when it has one (react-datepicker, MUI, flatpickr, jQuery UI, plain
 * grids): typed dates often show an error on sites that only trust their calendar.
 */
import { humanClick, isOwnUi, isVisible, pressKey, sleep, textOf, waitFor } from './dom-util';

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monthOf = (word: string) => MONTHS.findIndex((m) => m.startsWith(word.toLowerCase().slice(0, 3))) + 1;
const valid = (p: Ymd) => p.m >= 1 && p.m <= 12 && p.d >= 1 && p.d <= 31 && p.y >= 1900 && p.y <= 2100;
const local = (d: Date): Ymd => ({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });
const plusDays = (today: Date, n: number) => local(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));
const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, six: 6, eight: 8 };

/** Any date answer → year / month / day (local time, no time-zone shift). Null when it is not a date. */
export function parseDate(text: string | null | undefined, today = new Date()): Ymd | null {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^(today|now|immediately|asap|as soon as possible|right away)\b/.test(t)) return local(today);
  const rel = t.match(/^(?:in\s+)?(\d+|one|two|three|four|six|eight)\s*(day|week|month)s?\b/);
  if (rel) {
    const n = Number(rel[1]) || WORD_NUM[rel[1]!] || 0;
    return plusDays(today, rel[2] === 'day' ? n : rel[2] === 'week' ? n * 7 : n * 30);
  }
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    const p = { y: +m[1]!, m: +m[2]!, d: +m[3]! };
    return valid(p) ? p : null;
  }
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    let a = +m[1]!;
    let b = +m[2]!;
    const y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
    if (a > 12 && b <= 12) [a, b] = [b, a]; // "21/11/2026": day first
    const p = { y, m: a, d: b };
    return valid(p) ? p : null;
  }
  m = t.match(/^(\d{1,2})[/.-](\d{4})$/); // "11/2026"
  if (m) {
    const p = { y: +m[2]!, m: +m[1]!, d: 1 };
    return valid(p) ? p : null;
  }
  m = t.match(new RegExp(`^${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`)); // "November 21, 2026"
  if (m) {
    const p = { y: +m[3]!, m: monthOf(m[1]!), d: +m[2]! };
    return valid(p) ? p : null;
  }
  m = t.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\.?,?\\s+(\\d{4})`)); // "21 November 2026"
  if (m) {
    const p = { y: +m[3]!, m: monthOf(m[2]!), d: +m[1]! };
    return valid(p) ? p : null;
  }
  m = t.match(new RegExp(`^${MONTH_RE}\\.?,?\\s+(\\d{4})$`)); // "Nov 2026"
  if (m) return { y: +m[2]!, m: monthOf(m[1]!), d: 1 };
  return null;
}

export const isoOf = (p: Ymd) => `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;

/** The date format a box shows ("MM/DD/YYYY", "dd-mm-yyyy", "MM/YYYY"…), or null. */
export function dateFormatOf(...hints: Array<string | null | undefined>): string | null {
  for (const h of hints) {
    const m = String(h ?? '').match(/\b(mm|dd|yyyy|yy|m|d)([/.\- ])(mm|dd|yyyy|yy|m|d)(?:\2(mm|dd|yyyy|yy|m|d))?\b/i);
    if (m && /y/i.test(m[0]) && /m/i.test(m[0])) return m[0].toUpperCase();
  }
  return null;
}

/** Write a date in a format: tokens YYYY, YY, MMMM ("December"), MMM ("Dec"), MM, M, DD, D. */
export function formatDate(p: Ymd, format = 'MM/DD/YYYY'): string {
  const month = MONTHS[p.m - 1] ?? '';
  const title = month.charAt(0).toUpperCase() + month.slice(1);
  return format.toUpperCase().replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D/g, (tok) => {
    if (tok === 'YYYY') return String(p.y);
    if (tok === 'YY') return String(p.y).slice(2);
    if (tok === 'MMMM') return title;
    if (tok === 'MMM') return title.slice(0, 3);
    if (tok === 'MM') return String(p.m).padStart(2, '0');
    if (tok === 'M') return String(p.m);
    if (tok === 'DD') return String(p.d).padStart(2, '0');
    return String(p.d);
  });
}

/**
 * Formats to try on a box that did not take the first one. A controlled date picker (react-datepicker, which
 * Recruiterflow uses with `dateFormat: "MMM yyyy"` and a keydown it blocks, 2026-12-29) empties itself again when
 * it cannot read what was written, so a format that stays in the box is one the site understood.
 */
export const OTHER_DATE_FORMATS = ['MMM YYYY', 'MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'MMMM D, YYYY'];

/** Does the box show this date (in any format)? Month-only formats compare year and month. */
export function showsDate(value: string, p: Ymd, monthOnly = false): boolean {
  const v = parseDate(value);
  return !!v && v.y === p.y && v.m === p.m && (monthOnly || v.d === p.d);
}

// ---------------------------------------------------------------- the site's calendar

/** Clickable day cells of a calendar (leaf elements showing 1..31). */
function dayCells(cal: Element): Element[] {
  return Array.from(cal.querySelectorAll('[role="gridcell"], td, button, [class*="day" i], [role="option"]')).filter(
    (e) => /^\d{1,2}$/.test(textOf(e).trim()) && !e.querySelector('[role="gridcell"], td, button, [class*="day" i]')
  );
}

/** An open calendar on the page (the smallest box holding a month of days). */
export function findCalendar(doc: Document): Element | null {
  const sel =
    '[data-automation-id*="datePicker" i], [data-automation-id*="calendar" i], [role="dialog"], [role="grid"], [role="application"], .react-datepicker, .flatpickr-calendar, .ui-datepicker, [class*="datepicker" i], [class*="date-picker" i], [class*="calendar" i], [class*="MuiPicker" i], [class*="DayPicker" i]';
  const cands = Array.from(doc.querySelectorAll(sel)).filter((e) => !isOwnUi(e) && isVisible(e) && dayCells(e).length >= 28);
  cands.sort((a, b) => textOf(a).length - textOf(b).length);
  // the smallest box that also shows its month ("December 2026"): the day grid alone does not say which month it is,
  // and the calendar could not go to another month (Workday)
  return cands.find((c) => calendarMonth(c)) ?? cands[0] ?? null;
}

/** The month the calendar shows ("November 2026" in its header, or its month / year dropdowns). */
export function calendarMonth(cal: Element): { y: number; m: number } | null {
  let y = 0;
  let m = 0;
  for (const s of Array.from(cal.querySelectorAll('select'))) {
    const t = textOf(s.selectedOptions[0] ?? null).trim();
    if (/^\d{4}$/.test(t)) y = +t;
    else if (monthOf(t) > 0 && /^[a-z]/i.test(t)) m = monthOf(t);
  }
  if (y && m) return { y, m };
  const hit = textOf(cal).toLowerCase().match(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{4})\\b`));
  return hit ? { y: +hit[2]!, m: monthOf(hit[1]!) } : null;
}

function navButton(cal: Element, forward: boolean): Element | null {
  for (const b of Array.from(cal.querySelectorAll('button, [role="button"], a, [class*="next" i], [class*="prev" i]'))) {
    if (!isVisible(b)) continue;
    const label = `${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''}`.toLowerCase();
    const cls = (b.getAttribute('class') ?? '').toLowerCase();
    const t = textOf(b).trim();
    if (forward ? /\bnext\b|forward/.test(label) || /next/.test(cls) || /^(›|»|→|>|▶)$/.test(t) : /\bprev(ious)?\b|\bback\b/.test(label) || /prev/.test(cls) || /^(‹|«|←|<|◀)$/.test(t)) return b;
  }
  return null;
}

/** The day to click: one named with the full date first (aria-label "November 21, 2026"), else the number in the shown month. */
function dayCell(cal: Element, p: Ymd, monthShown: boolean): Element | null {
  const cells = dayCells(cal).filter(
    (c) => !/outside|other-?month|disabled|adjacent|prev-?month|next-?month|\bold\b|\bnew\b|muted/i.test(`${c.getAttribute('class') ?? ''} ${c.parentElement?.getAttribute('class') ?? ''}`) && c.getAttribute('aria-disabled') !== 'true' && !c.hasAttribute('disabled')
  );
  const name = (c: Element) => {
    const td = c.closest('td');
    return `${c.getAttribute('aria-label') ?? ''} ${c.getAttribute('title') ?? ''} ${c.getAttribute('data-date') ?? ''} ${td?.getAttribute('aria-label') ?? ''} ${td?.getAttribute('data-date') ?? ''}`.toLowerCase();
  };
  const month = MONTHS[p.m - 1]!;
  const full = cells.find((c) => {
    const n = name(c);
    return (n.includes(isoOf(p)) || (n.includes(String(p.y)) && (n.includes(month) || n.includes(month.slice(0, 3))) && new RegExp(`\\b${p.d}(st|nd|rd|th)?\\b`).test(n)));
  });
  if (full) return full;
  // jQuery UI keeps month (0-based) and year on the cell
  const jq = cells.find((c) => {
    const td = c.closest('td');
    return td?.getAttribute('data-year') === String(p.y) && td?.getAttribute('data-month') === String(p.m - 1) && textOf(c).trim() === String(p.d);
  });
  if (jq) return jq;
  return monthShown ? (cells.find((c) => textOf(c).trim() === String(p.d)) ?? null) : null;
}

/** A calendar button next to a date box ("Choose date", a calendar icon). */
function calendarButton(input: Element): Element | null {
  let box: Element | null = input.parentElement;
  for (let i = 0; box && i < 3; i++, box = box.parentElement) {
    const b = Array.from(box.querySelectorAll('button, [role="button"]')).find((x) => {
      // (Workday: <div role="button" aria-label="Calendar" data-automation-id="dateIcon">)
      const id = `${x.getAttribute('aria-label') ?? ''} ${x.getAttribute('title') ?? ''} ${x.getAttribute('class') ?? ''} ${x.getAttribute('data-automation-id') ?? ''}`.toLowerCase();
      return isVisible(x) && /calendar|date|choose|picker/.test(id);
    });
    if (b) return b;
  }
  return null;
}

/** Open the site's calendar for this box and click the date. False = no calendar (type it instead). */
/**
 * A calendar still open after its day was clicked: a full-screen one (Workday in a narrow window) takes the day only on
 * its "OK" / "Done"; pressed (a real click when a script click did nothing), else Escape.
 */
export async function closeCalendar(doc: Document, click?: (el: Element) => Promise<boolean>): Promise<void> {
  const cal = findCalendar(doc);
  if (!cal) return;
  const box = cal.closest('[role="dialog"]') ?? cal;
  const gone = () => !findCalendar(doc);
  const ok = Array.from(box.querySelectorAll('button, [role="button"]')).find((b) => /^(ok|done|apply|select|set|confirm)$/i.test(textOf(b).trim()));
  if (ok) {
    humanClick(ok);
    if (await waitFor(gone, 800, 100)) return;
    if (click) {
      await click(ok);
      if (await waitFor(gone, 1000, 100)) return;
    }
  }
  pressKey(doc.activeElement ?? doc.body, 'Escape');
  await waitFor(gone, 600, 100);
}

export async function pickInCalendar(input: HTMLElement, p: Ymd, click?: (el: Element) => Promise<boolean>): Promise<boolean> {
  const doc = input.ownerDocument;
  let cal = findCalendar(doc);
  const open = async (target: Element) => {
    humanClick(target);
    (target as HTMLElement).focus?.();
    return waitFor(() => findCalendar(doc), 1200, 100);
  };
  const btn = calendarButton(input);
  // a box with its own calendar button (Workday's 📅): the button; else the box itself opens it
  if (!cal && !btn) cal = await open(input);
  if (!cal && btn) cal = await open(btn);
  // a script click is ignored by some calendars: a real one
  if (!cal && click && btn) {
    await click(btn);
    cal = await waitFor(() => findCalendar(doc), 2000, 100);
  }
  if (!cal && click && !btn) {
    await click(input);
    cal = await waitFor(() => findCalendar(doc), 1200, 100);
  }
  if (!cal) return false;
  // month / year dropdowns inside the calendar
  for (const s of Array.from(cal.querySelectorAll('select'))) {
    const opts = Array.from(s.options);
    const year = opts.find((o) => textOf(o).trim() === String(p.y));
    const month = opts.find((o) => monthOf(textOf(o).trim()) === p.m && /^[a-z]/i.test(textOf(o).trim()));
    const pick = year ?? month;
    if (pick && !pick.selected) {
      s.value = pick.value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(120);
      cal = findCalendar(doc) ?? cal;
    }
  }
  // walk to the month (at most 4 years)
  let shown = calendarMonth(cal);
  for (let i = 0; shown && i < 48 && !(shown.y === p.y && shown.m === p.m); i++) {
    const b = navButton(cal, shown.y < p.y || (shown.y === p.y && shown.m < p.m));
    if (!b) return false;
    humanClick(b);
    await sleep(120);
    cal = findCalendar(doc) ?? cal;
    shown = calendarMonth(cal);
  }
  const cell = dayCell(cal, p, !!shown && shown.y === p.y && shown.m === p.m);
  if (!cell) return false;
  humanClick(cell);
  await sleep(200);
  if (click && findCalendar(doc) === cal && cell.isConnected) {
    await click(cell);
    await sleep(200);
  }
  return true;
}
