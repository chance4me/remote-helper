// @vitest-environment happy-dom
/**
 * V5-142 Workday "How Did You Hear About Us?" always gets a choice (BCBSRI 2026-12-08, WFS and Baker Hughes 2026-12-07:
 * "Step 2: 1 required field(s) need you (✗): How Did You Hear About Us?", fill "Could not choose the option.").
 *
 * What the snapshots showed, and what this fake page does like them (markup copied from them):
 * - the list opens in a popup at the end of the page that names its box (data-associated-widget);
 * - it is VIRTUAL: only the ~10 rows in view exist; scrolling drops the others (WFS's "Direct" has 25 choices and was
 *   left scrolled to its end, its first 14 rows gone), and a row's element is reused for another row when the level
 *   changes. The old code read the whole list (scrolling it), then clicked an element from that reading: gone.
 * - a group row (">") opens a deeper level in the same list, under a header "← Direct"; the list keeps its scroll;
 * - Escape does NOT close it (it was still open when those jobs stopped); clicking the box while open closes it; a
 *   click beside the form closes it; it opens again in the level it was left in.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField, pickAnyLeaf, resetPageLearning, type Choose, type Trusted } from '../src/autofill/filler';
import { closeDropdown, readForm, readFormSync, type FieldRef } from '../src/autofill/reader';

const W = 'f0f1b13a-cfa1-455e-9b09-3a79b9a7fdde';
const ROW = 32;
const VIEW = 309;

type Tree = Record<string, string[] | null>; // null = a choice row on the first level

interface Fake {
  popupOpen(): boolean;
  /** The list left open (inside `level`, scrolled to `top`), as a stopped job left it. */
  stuck(level: string | null, top: number): void;
  /** Row texts clicked (any way), and the ones clicked for real. */
  clicks: string[];
  realClicks: string[];
  enters(): number;
}

/**
 * A Workday source prompt like the real ones. `realOnly`: its rows take real clicks only. `deadGroups`: its groups
 * open nothing (only its search, Enter, finds choices).
 */
function workday(tree: Tree, o: { realOnly?: boolean; deadGroups?: boolean } = {}): Fake {
  document.body.innerHTML = `<div data-automation-id="applyFlowPage"><h2>My Information</h2>
    <div data-automation-id="formField-source"><label for="source--source"><span>How Did You Hear About Us?<abbr aria-hidden="true">*</abbr></span></label>
    <div><div><div dir="ltr" tabindex="-1" data-automation-id="multiSelectContainer" id="${W}" data-uxi-element-id="${W}" data-uxi-widget-type="multiselect">
      <div data-automation-id="multiselectInputContainer" dir="ltr">
        <div data-automation-hiddensearch="true" data-automation-id="monikerSearchBox">
          <input enterkeyhint="search" dir="ltr" placeholder="Search" aria-invalid="false" aria-required="true" autocomplete="off" tabindex="0" data-uxi-element-id="selectinput-${W}" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="${W}" id="source--source" value="" data-automation-id="searchBox">
          <div data-automation-id="promptSelectionLabel"></div><div aria-hidden="true" data-automation-id="promptAriaInstruction">Minimized</div>
        </div>
        <div tabindex="-1" class="pills"></div>
      </div>
      <span data-automation-id="promptSearchButton" data-uxi-multiselect-id="${W}" data-uxi-selectinputicon-type="promptSearchButton"><svg class="wd-icon-prompts wd-icon"></svg></span>
    </div></div></div></div></div>`;
  const input = document.getElementById('source--source') as HTMLInputElement;
  const aria = document.querySelector('[data-automation-id="promptAriaInstruction"]')!;
  const pills = document.querySelector('.pills')!;
  const clicks: string[] = [];
  const realClicks: string[] = [];
  let enters = 0;
  let popup: HTMLElement | null = null;
  let list: HTMLElement | null = null;
  let level: string | null = null;
  let results: string[] | null = null; // search results shown instead of a level
  let top = 0;
  const rows = new Map<number, HTMLElement>(); // like React's rows keyed by their index
  const shownKey = new Map<HTMLElement, string>();

  const items = (): Array<{ t: string; group: boolean }> =>
    results
      ? results.map((t) => ({ t, group: false }))
      : level === null
        ? Object.entries(tree).map(([t, sub]) => ({ t, group: !!sub }))
        : (tree[level] ?? []).map((t) => ({ t, group: false }));
  const height = () => Math.max(1, items().length) * ROW;
  const setTop = (v: number) => {
    top = Math.max(0, Math.min(Math.max(0, height() - VIEW), Math.round(v)));
    setTimeout(render, 16); // (a real list draws its new rows on the scroll event, a moment later)
  };

  const rowHtml = (it: { t: string; group: boolean }, i: number) =>
    `<div data-automation-id="promptLeafNode" tabindex="-1" data-automation-checked="Not Checked" data-uxi-widget-type="multiselectlistitem" data-uxi-multiselect-id="${W}" data-uxi-multiselectlistitem-type="${it.group ? 2 : 1}" data-uxi-multiselectlistitem-index="${i}" data-uxi-multiselectlistitem-hassidecharm="${it.group}">` +
    (it.group ? '' : '<div><div><input type="radio" aria-checked="false" data-automation-id="radioBtn" value="" tabindex="-1"><span></span></div></div>') +
    `<div data-automation-id="promptOption" data-automation-label="${it.t}">${it.t}</div>` +
    (it.group ? '<div><span><svg class="wd-icon-chevron-right-small wd-icon" focusable="false" role="presentation"></svg></span></div>' : '') +
    '</div>';

  /**
   * Only the rows in view (one more each side) exist; a row keeps its element by index (new words in it when the level
   * changes); a new row's element is added at the end (the page's order is only in aria-posinset).
   */
  function render() {
    if (!list) return;
    const all = items();
    const inner = list.firstElementChild as HTMLElement;
    if (!all.length) {
      inner.innerHTML = `<div role="option" data-automation-id="menuItem" aria-posinset="1"><div data-automation-id="promptOption">No Items.</div></div>`;
      rows.clear();
      return;
    }
    inner.querySelector(':scope > [role="option"]:not([id])')?.remove();
    top = Math.min(top, Math.max(0, height() - VIEW));
    const first = Math.max(0, Math.floor(top / ROW) - 1);
    const last = Math.min(all.length - 1, Math.ceil((top + VIEW) / ROW));
    for (const [i, node] of rows) {
      if (i < first || i > last) {
        node.remove();
        rows.delete(i);
      }
    }
    for (let i = first; i <= last; i++) {
      const it = all[i]!;
      let node = rows.get(i);
      if (!node) {
        node = document.createElement('div');
        rows.set(i, node);
        inner.appendChild(node);
      }
      const key = `${results ? 'search' : (level ?? '')}|${it.t}`;
      if (shownKey.get(node) !== key) {
        shownKey.set(node, key);
        node.id = `menuItem-${i}-${Math.random().toString(36).slice(2, 8)}`;
        node.setAttribute('data-automation-id', 'menuItem');
        node.setAttribute('role', 'option');
        node.setAttribute('aria-setsize', String(all.length));
        node.setAttribute('aria-posinset', String(i + 1));
        node.setAttribute('aria-label', `${it.t} not checked`);
        node.setAttribute('aria-selected', 'false');
        node.setAttribute('style', `height: ${ROW}px; position: absolute; top: ${i * ROW}px; width: 100%;`);
        node.innerHTML = rowHtml(it, i);
        const index = i;
        for (const e of [node, ...node.querySelectorAll<HTMLElement>('*')]) (e as HTMLElement).scrollIntoView = () => setTop(index * ROW - (VIEW - ROW) / 2);
      }
    }
  }

  function header() {
    const head = popup!.querySelector('.head')!;
    head.innerHTML =
      level === null || results
        ? ''
        : `<div data-automation-id="multiSelectHeader" data-uxi-widget-type="multiselectlistheader" data-uxi-multiselect-id="${W}" data-uxi-multiselectlistheader-clickable="true"><div><span data-automation-id="backButton"><svg class="wd-icon-arrow-left wd-icon"></svg></span></div><div data-automation-id="promptTitle" aria-hidden="true" title="${level}">${level}</div></div>`;
  }

  function close() {
    popup?.remove();
    popup = null;
    list = null;
    rows.clear();
    results = null;
    aria.textContent = pills.textContent ? `1 item selected, ${pills.textContent}` : 'Minimized';
  }

  function show() {
    close();
    popup = document.createElement('div');
    popup.setAttribute('data-behavior-click-outside-close', 'topmost');
    popup.innerHTML = `<div class="m3c4fca"><div data-associated-widget="${W}" data-automation-mode="react" data-automation-type="singleSelectPrompt" data-automation-id="responsiveMonikerPrompt" data-uxi-widget-type="prompt" data-uxi-prompt-type="singleselect">
      <div class="head"></div>
      <div width="340" data-uxi-widget-type="multiselectlist"><div style="position: relative;"><div style="overflow: visible; height: 0px; width: 0px;">
        <div data-automation-id="activeListContainer" aria-label="Options Expanded" class="ReactVirtualized__Grid ReactVirtualized__List" role="listbox" tabindex="-1" style="height: ${VIEW}px; overflow: auto;">
          <div class="ReactVirtualized__Grid__innerScrollContainer" role="presentation" style="overflow: hidden; position: relative;"></div>
        </div></div></div></div></div></div>`;
    document.body.appendChild(popup);
    list = popup.querySelector('[data-automation-id="activeListContainer"]');
    Object.defineProperty(list, 'scrollTop', { get: () => top, set: (v: number) => setTop(v), configurable: true });
    Object.defineProperty(list, 'clientHeight', { get: () => Math.min(VIEW, height()), configurable: true });
    Object.defineProperty(list, 'scrollHeight', { get: () => height(), configurable: true });
    popup.addEventListener('click', onClick);
    header();
    render();
    aria.textContent = 'Expanded';
  }

  function onClick(e: Event) {
    const real = !!(e as Event & { real?: boolean }).real;
    const t = e.target as Element;
    if (t.closest('[data-automation-id="backButton"], [data-uxi-multiselectlistheader-clickable="true"]')) {
      level = null;
      header();
      render();
      return;
    }
    const row = t.closest('[data-automation-id="menuItem"]');
    const it = row ? items()[Number(row.getAttribute('aria-posinset')) - 1] : undefined;
    if (!it) return;
    if (o.realOnly && !real) return; // (this list's rows take real clicks only)
    clicks.push(it.t);
    if (real) realClicks.push(it.t);
    if (it.group) {
      if (o.deadGroups) return;
      level = it.t; // (the list keeps its scroll, as ReactVirtualized does)
      header();
      render();
      return;
    }
    pills.innerHTML = `<ul role="listbox" tabindex="0" data-automation-id="selectedItemList" aria-label="items selected" data-uxi-widget-type="selectinputlist"><li role="presentation" data-automation-id="menuItem" data-automation-selected="false"><div aria-posinset="1" aria-setsize="1" aria-label="${it.t}, press delete to clear value." role="option" data-automation-id="selectedItem" dir="ltr"><div data-automation-id="DELETE_charm" role="presentation" aria-hidden="true" tabindex="-1"><span><svg class="wd-icon-x-small wd-icon"></svg></span></div><p data-automation-id="promptOption" data-automation-label="${it.t}">${it.t}</p></div></li></ul>`;
    level = null;
    input.value = '';
    close();
  }

  // clicking the box: opens the list, or closes it when it is open
  input.addEventListener('click', () => (popup ? close() : show()));
  // a click anywhere else closes it (data-behavior-click-outside-close); Escape does nothing
  document.addEventListener(
    'mousedown',
    (e) => {
      const t = e.target as Node;
      if (popup && !popup.contains(t) && !document.getElementById(W)!.contains(t)) close();
    },
    true
  );
  // its search: Enter shows the choices (of every level) holding the words, a moment later
  input.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Enter') return;
    enters++;
    const q = input.value.trim().toLowerCase();
    setTimeout(() => {
      if (!popup) show();
      const leaves = Object.entries(tree).flatMap(([g, sub]) => (sub ? sub : [g]));
      results = q ? [...new Set(leaves.filter((l) => l.toLowerCase().includes(q)))] : [];
      top = 0;
      header();
      rows.clear();
      (list!.firstElementChild as HTMLElement).innerHTML = '';
      render();
    }, 300);
  });

  return {
    popupOpen: () => !!popup,
    stuck(lv, t) {
      level = lv;
      show();
      top = t;
      render();
    },
    clicks,
    realClicks,
    enters: () => enters
  };
}

const pill = () => [...document.querySelectorAll('[data-automation-id="selectedItem"]')].map((p) => p.textContent?.trim());
const askNone: Choose = async () => null;

async function sourceRef(): Promise<FieldRef> {
  const scan = await readForm(document);
  return [...scan.refs.values()].find((r) => r.field.label === 'How Did You Hear About Us?')!;
}

/** A real click (Chrome's debugger) for the test page: a click the page can tell from a script's. */
const realClick: Trusted = {
  async click(el) {
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'real', { value: true });
    el.dispatchEvent(ev);
    return true;
  },
  insertText: async () => false
};

const SITES = ['CareerBuilder', 'Dice', 'Facebook', 'Glassdoor', 'Google Jobs', 'Handshake', 'Indeed', 'LinkedIn', 'Monster', 'Nexxt', 'SimplyHired', 'Snagajob', 'The Ladders', 'ZipRecruiter'];
/** BCBSRI's list (2026-12-08): five choices and one group of job sites. */
const BCBSRI: Tree = { 'BCBSRI Recruiter': null, 'Career Website': null, 'Employee Referral': null, 'Internal Applicant': null, 'Job Sites': SITES, Other: null };
/** WFS's list (2026-12-07): two groups, "Direct" with 25 choices (the last 11 as its snapshot shows them). */
const DIRECT = ['Agency', 'Career Fair', 'Company Website', 'Craigslist', 'Facebook', 'Glassdoor', 'Hiring Our Heroes', 'Indeed', 'Job Fair', 'Jobs in Logistics', 'LinkedIn', 'Monster', 'Newspaper', 'NFU', 'Pathfinder', 'Reed', 'Referred by Employee', 'Requsition Management', 'RLC Foundation', 'RSL Queensland', 'Seek', 'Tenstreet', 'Women in Trucking (WIT)', 'ZipRecruiter', 'Zhilian Zhaopin'];
const WFS: Tree = { Direct: DIRECT, Universities: ['Texas A&M', 'University of Houston', 'Rice University'] };
/** Baker Hughes's list (2026-12-07): 16 groups (more than are read ahead). */
const BAKER_GROUPS = ['Baker Hughes Alumni', 'Baker Hughes Contractor', 'Baker Hughes Employee', 'Baker Hughes Return to Career Initiative', 'Career Event', 'Career Site', 'Contacted by Recruiter', 'Direct Contact', 'Employee Resource Group', 'Job Board', 'Media Advertising', 'Professional Association', 'Public Employment Agencies', 'Social Media', 'Technical School', 'University Recruiting'];
const BAKER: Tree = Object.fromEntries(
  BAKER_GROUPS.map((g) => [g, g === 'Job Board' ? ['CareerBuilder', 'Dice', 'Glassdoor', 'Indeed', 'LinkedIn', 'Monster', 'ZipRecruiter'] : [`${g} (1)`, `${g} (2)`]])
);

beforeEach(() => {
  document.body.innerHTML = '';
  resetPageLearning();
});

describe('V5-142 Workday "How Did You Hear About Us?" always gets a choice', () => {
  it('BCBSRI: read with its levels (every row of a long group), closed after reading; a choice scrolled out of view is still clicked', { timeout: 60_000 }, async () => {
    const page = workday(BCBSRI);
    const ref = await sourceRef();
    const texts = ref.field.options!.map((o) => o.t);
    expect(texts).toEqual([
      'BCBSRI Recruiter',
      'Career Website',
      'Employee Referral',
      'Internal Applicant',
      ...SITES.map((s) => `Job Sites › ${s}`),
      'Other'
    ]);
    expect(page.popupOpen()).toBe(false); // (Escape does nothing here: closed by a click beside the form)
    const k = ref.field.options!.find((o) => o.t === 'Job Sites › ZipRecruiter')!.k;
    const r = await fillField(ref, { id: ref.field.id, pick: [k] });
    expect(r).toMatchObject({ status: 'filled', value: 'ZipRecruiter' });
    expect(pill()).toEqual(['ZipRecruiter']);
    expect(page.popupOpen()).toBe(false);
    expect(readFormSync(document).find((x) => x.field.label === 'How Did You Hear About Us?')!.field.current).toBe('ZipRecruiter');
  });

  it('BCBSRI\'s own case: DeepSeek picked the group "Job Sites" (read flat): a job site inside it is chosen', { timeout: 60_000 }, async () => {
    workday(BCBSRI);
    const ref = readFormSync(document).find((x) => x.field.label === 'How Did You Hear About Us?')!;
    ref.field.id = 'f2';
    ref.field.required = true;
    ref.field.options = Object.keys(BCBSRI).map((t, i) => ({ k: `o${i + 1}`, t }));
    const asked: string[][] = [];
    const choose: Choose = async (_q, opts) => (asked.push(opts), 'LinkedIn');
    const r = await fillField(ref, { id: 'f2', pick: ['o5'] }, undefined, choose);
    expect(r.status).toBe('filled');
    expect(pill()).toEqual(['LinkedIn']);
    expect(asked).toEqual([SITES]); // DeepSeek saw every site of the group (also the ones out of view)
  });

  it('WFS: "Direct" (25 choices) read whole; the answer names only the group: DeepSeek\'s "LinkedIn" (row 11, out of view) is chosen', { timeout: 60_000 }, async () => {
    const page = workday(WFS);
    const ref = await sourceRef();
    const texts = ref.field.options!.map((o) => o.t);
    expect(texts).toHaveLength(28);
    expect(texts[0]).toBe('Direct › Agency');
    expect(texts).toContain('Direct › Zhilian Zhaopin');
    expect(texts.at(-1)).toBe('Universities › Rice University');
    const r = await fillField(ref, { id: ref.field.id, texts: ['Direct'] }, undefined, async () => 'LinkedIn');
    expect(r.status).toBe('filled');
    expect(pill()).toEqual(['LinkedIn']);
    expect(page.clicks).toContain('LinkedIn');
    expect(page.popupOpen()).toBe(false);
  });

  it('Baker Hughes: 16 groups (read flat), the answer "Job Board", DeepSeek has no pick: the likeliest job board in it', { timeout: 60_000 }, async () => {
    const page = workday(BAKER);
    const ref = await sourceRef();
    expect(ref.field.options!.map((o) => o.t)).toEqual(BAKER_GROUPS);
    const k = ref.field.options!.find((o) => o.t === 'Job Board')!.k;
    const r = await fillField(ref, { id: ref.field.id, pick: [k] }, undefined, askNone);
    expect(r.status).toBe('filled');
    expect(pill()).toEqual(['CareerBuilder']); // (the first job board of the group, in the list's own order)
    expect(page.clicks).toEqual(['Job Board', 'CareerBuilder']);
  });

  it('the list was left open inside a group, scrolled down (WFS\'s snapshot): no answer: back to the first level, a job site is chosen, the list closed', { timeout: 60_000 }, async () => {
    const page = workday(BCBSRI);
    const ref = readFormSync(document).find((x) => x.field.label === 'How Did You Hear About Us?')!;
    page.stuck('Job Sites', 200);
    expect(await pickAnyLeaf(ref, '')).toBe(true);
    expect(SITES).toContain(pill()[0]);
    expect(page.clicks[0]).toBe('Job Sites'); // (went back up first: the group was clicked again from the first level)
    expect(page.popupOpen()).toBe(false);
  });

  it('nothing like the answer in a required list: the likeliest choice (a job site), never left empty', { timeout: 60_000 }, async () => {
    workday(BCBSRI);
    const ref = await sourceRef();
    ref.field.required = true;
    const r = await fillField(ref, { id: ref.field.id, text: 'Magazine' }, undefined, askNone);
    expect(r.status).toBe('filled');
    expect(SITES).toContain(pill()[0]);
  });

  it('a list whose rows take only real clicks: each row is clicked again for real (Chrome)', { timeout: 60_000 }, async () => {
    const page = workday(BCBSRI, { realOnly: true });
    const ref = readFormSync(document).find((x) => x.field.label === 'How Did You Hear About Us?')!;
    ref.field.id = 'f2';
    const r = await fillField(ref, { id: 'f2', texts: ['Job Sites › Indeed'] }, realClick);
    expect(r.status).toBe('filled');
    expect(pill()).toEqual(['Indeed']);
    expect(page.realClicks).toEqual(['Job Sites', 'Indeed']);
  });

  it('groups that open nothing: Workday\'s own search (Enter) finds a choice; the list shown before Enter is not taken as its results', { timeout: 90_000 }, async () => {
    const page = workday({ 'Job Sites': SITES, 'Social Media': ['Facebook Page', 'X (Twitter)'], Campus: ['Career Center', 'Professor'] }, { deadGroups: true });
    const ref = readFormSync(document).find((x) => x.field.label === 'How Did You Hear About Us?')!;
    ref.field.id = 'f2';
    ref.field.required = true;
    const r = await fillField(ref, { id: 'f2', texts: ['Job Sites'] }, undefined, askNone);
    expect(r.status).toBe('filled');
    expect(pill()).toEqual(['LinkedIn']); // (its broad words: "Job Board" finds nothing, "LinkedIn" does)
    expect(page.enters()).toBeGreaterThan(1);
    expect(page.popupOpen()).toBe(false);
  });

  it('a list left open is closed by a click beside the form (Escape alone leaves it open)', async () => {
    const page = workday(BCBSRI);
    const ref = readFormSync(document).find((x) => x.field.label === 'How Did You Hear About Us?')!;
    page.stuck(null, 0);
    closeDropdown(ref);
    expect(page.popupOpen()).toBe(false);
  });
});
