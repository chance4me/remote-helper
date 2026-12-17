// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { calendarMonth, dateFormatOf, findCalendar, formatDate, parseDate, pickInCalendar, showsDate } from '../src/autofill/dates';
import { fillField, searchQueries } from '../src/autofill/filler';
import { readFormSync } from '../src/autofill/reader';

const today = new Date(2026, 10, 21); // 21 Nov 2026, local

describe('V5-40 dates: any answer, the box\'s own format (#10)', () => {
  it('reads dates and relative answers without a time-zone shift', () => {
    expect(parseDate('11/21/2026')).toEqual({ y: 2026, m: 11, d: 21 });
    expect(parseDate('21/11/2026')).toEqual({ y: 2026, m: 11, d: 21 });
    expect(parseDate('2026-11-21')).toEqual({ y: 2026, m: 11, d: 21 });
    expect(parseDate('November 21, 2026')).toEqual({ y: 2026, m: 11, d: 21 });
    expect(parseDate('21st Nov 2026')).toEqual({ y: 2026, m: 11, d: 21 });
    expect(parseDate('Nov 2026')).toEqual({ y: 2026, m: 11, d: 1 });
    expect(parseDate('Immediately', today)).toEqual({ y: 2026, m: 11, d: 21 });
    expect(parseDate('2 weeks', today)).toEqual({ y: 2026, m: 12, d: 5 });
    expect(parseDate('in two weeks', today)).toEqual({ y: 2026, m: 12, d: 5 });
    expect(parseDate('Yes')).toBeNull();
  });
  it('formats: from the hint, default MM/DD/YYYY', () => {
    expect(dateFormatOf('mm/dd/yyyy')).toBe('MM/DD/YYYY');
    expect(dateFormatOf('', 'DD-MM-YYYY')).toBe('DD-MM-YYYY');
    expect(dateFormatOf('Start date (MM/YYYY)')).toBe('MM/YYYY');
    expect(dateFormatOf('Enter a date')).toBeNull();
    const p = { y: 2026, m: 3, d: 7 };
    expect(formatDate(p)).toBe('03/07/2026');
    expect(formatDate(p, 'DD-MM-YYYY')).toBe('07-03-2026');
    expect(formatDate(p, 'MM/YYYY')).toBe('03/2026');
    expect(showsDate('03/07/2026', p)).toBe(true);
    expect(showsDate('03/2026', p, true)).toBe(true);
  });
});

/** A react-datepicker-like calendar: opens on click, header "Month YYYY", next / previous buttons, days named by date. */
function installCalendar(input: HTMLInputElement, start: { y: number; m: number }) {
  let shown = { ...start };
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const render = () => {
    document.getElementById('cal')?.remove();
    const cal = document.createElement('div');
    cal.id = 'cal';
    cal.className = 'react-datepicker';
    const days = new Date(shown.y, shown.m, 0).getDate();
    let html = `<div class="react-datepicker__header"><button aria-label="Previous Month">‹</button><span>${names[shown.m - 1]} ${shown.y}</span><button aria-label="Next Month">›</button></div><div role="listbox">`;
    for (let d = 1; d <= days; d++) html += `<div role="option" class="react-datepicker__day" aria-label="Choose ${names[shown.m - 1]} ${d}, ${shown.y}">${d}</div>`;
    cal.innerHTML = `${html}</div>`;
    document.body.appendChild(cal);
    cal.querySelector('[aria-label="Next Month"]')!.addEventListener('click', () => {
      shown = shown.m === 12 ? { y: shown.y + 1, m: 1 } : { y: shown.y, m: shown.m + 1 };
      render();
    });
    cal.querySelector('[aria-label="Previous Month"]')!.addEventListener('click', () => {
      shown = shown.m === 1 ? { y: shown.y - 1, m: 12 } : { y: shown.y, m: shown.m - 1 };
      render();
    });
    cal.querySelectorAll('[role="option"]').forEach((o) =>
      o.addEventListener('click', () => {
        const d = Number(o.textContent);
        input.value = `${String(shown.m).padStart(2, '0')}/${String(d).padStart(2, '0')}/${shown.y}`;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        cal.remove();
      })
    );
  };
  input.addEventListener('click', () => {
    if (!document.getElementById('cal')) render();
  });
}

describe('V5-41 the site\'s calendar', () => {
  it('opens it, walks to the month and clicks the day', async () => {
    document.body.innerHTML = `<label for="d">Available start date</label><input id="d" class="datepicker-input" placeholder="MM/DD/YYYY">`;
    const input = document.getElementById('d') as HTMLInputElement;
    installCalendar(input, { y: 2026, m: 11 });
    expect(await pickInCalendar(input, { y: 2027, m: 1, d: 15 })).toBe(true);
    expect(input.value).toBe('01/15/2027');
    expect(findCalendar(document)).toBeNull();
  });
  it('a "MM/DD/YYYY" box is a date field; the filler uses the calendar, else types the box\'s format', async () => {
    document.body.innerHTML = `<label for="d">Start date</label><input id="d" placeholder="MM/DD/YYYY">`;
    const input = document.getElementById('d') as HTMLInputElement;
    installCalendar(input, { y: 2026, m: 11 });
    const [ref] = readFormSync(document);
    expect(ref!.field.kind).toBe('date');
    const r = await fillField(ref!, { id: ref!.field.id, text: 'December 3, 2026' });
    expect(r).toMatchObject({ status: 'filled', value: '12/03/2026' });
    // no calendar: typed in the box's format
    document.body.innerHTML = `<label for="e">Graduation (DD-MM-YYYY)</label><input id="e" placeholder="DD-MM-YYYY">`;
    const [ref2] = readFormSync(document);
    const r2 = await fillField(ref2!, { id: ref2!.field.id, text: '2026-05-31' });
    expect(r2).toMatchObject({ status: 'filled', value: '31-05-2026' });
  }, 20_000);
  it('reads the month shown by month / year dropdowns', () => {
    document.body.innerHTML = `<div class="ui-datepicker"><select><option>Oct</option><option selected>Nov</option></select><select><option selected>2026</option></select></div>`;
    expect(calendarMonth(document.querySelector('.ui-datepicker')!)).toEqual({ y: 2026, m: 11 });
  });
});

describe('V5-42 search boxes never keep typed text without a pick (#9)', () => {
  it('tries shorter forms of the answer', () => {
    expect(searchQueries('Longwood, FL')).toEqual(['Longwood', 'Longwood, FL', 'Longw']);
    expect(searchQueries('NYU')).toEqual(['NYU']);
  });
  it('no suggestion for any form: the box is cleared and marked ✗', async () => {
    document.body.innerHTML = `<label for="c">City *</label><input id="c" role="combobox" aria-autocomplete="list" aria-controls="lb"><div id="lb" role="listbox"></div>`;
    const [ref] = readFormSync(document);
    ref!.field.kind = 'search_choice';
    ref!.kind = 'combobox';
    const r = await fillField(ref!, { id: ref!.field.id, text: 'Longwood' });
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/cleared/);
    expect((document.getElementById('c') as HTMLInputElement).value).toBe('');
  }, 60_000);
});
