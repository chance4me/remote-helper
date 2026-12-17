// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { collectJobLinks } from '../src/capture/jobright-page';

describe('V2-03 collectJobLinks', () => {
  it('finds job links from anchors and page data, without duplicates or other links', () => {
    document.body.innerHTML = `
      <a href="https://jobright.ai/jobs/info/aaa111?utm_source=list">Job A</a>
      <a href="https://jobright.ai/jobs/info/aaa111#apply">Job A again</a>
      <a href="https://jobright.ai/jobs/recommend">Not a job</a>
      <a href="https://example.com/jobs/info/zzz">Other site</a>
      <script id="__NEXT_DATA__" type="application/json">{"x":"/jobs/info/bbb222","y":"/jobs/info/aaa111"}</script>`;
    const urls = collectJobLinks(document).sort();
    expect(urls).toEqual(['https://jobright.ai/jobs/info/aaa111', 'https://jobright.ai/jobs/info/bbb222']);
  });
});

import { collectJobCards } from '../src/capture/jobright-page';
import { salaryValue } from '../src/panel/JobsTab';

describe('collectJobCards: only "APPLY WITH AUTOFILL" (like the Jobright list)', () => {
  const card = (id: string, button: string) => `
    <div class="job-card">
      <div class="top"><a href="https://jobright.ai/jobs/info/${id}"><h2>Job ${id}</h2></a><span>NTT DATA</span></div>
      <div class="actions"><button>ASK ORION</button><button><span>${button}</span></button></div>
    </div>`;

  it('tells autofill cards from apply-now cards', () => {
    document.body.innerHTML = `<div class="list">${card('a1', 'APPLY NOW')}${card('b2', 'APPLY WITH AUTOFILL')}${card('c3', 'Apply with Autofill')}</div>`;
    const cards = collectJobCards(document);
    const kinds = Object.fromEntries(cards.map((c) => [c.url.split('/').pop(), c.kind]));
    expect(kinds).toEqual({ a1: 'apply', b2: 'autofill', c3: 'autofill' });
  });

  it('a link outside any card is unknown (never counted as autofill)', () => {
    document.body.innerHTML = `<a href="https://jobright.ai/jobs/info/zz9">x</a><div>${card('b2', 'APPLY WITH AUTOFILL')}</div>`;
    const kinds = Object.fromEntries(collectJobCards(document).map((c) => [c.url.split('/').pop(), c.kind]));
    expect(kinds.zz9).toBe('unknown');
    expect(kinds.b2).toBe('autofill');
  });
});

describe('salaryValue (sort by salary)', () => {
  it('reads yearly, hourly and plain amounts', () => {
    expect(salaryValue('$117K/yr - $216K/yr')).toBe(117000);
    expect(salaryValue('$50/hr - $60/hr')).toBe(104000);
    expect(salaryValue('$120,000')).toBe(120000);
    expect(salaryValue(null)).toBeNull();
    expect(salaryValue('Competitive')).toBeNull();
  });
});

import { sortMostRecent } from '../src/capture/jobright-page';

/** A small copy of Jobright's antd sort box: mousedown opens the list, clicking an option picks it and reloads the jobs. */
function sorterPage(start: 'Recommended' | 'Most Recent') {
  document.body.innerHTML = `
    <div class="ant-select index_jobs-recommend-sorter__W_BjI"><div class="ant-select-selector"><span class="ant-select-selection-item" title="${start}">${start}</span></div></div>
    <div id="list"><div><a href="https://jobright.ai/jobs/info/aaa111">Old</a><button>APPLY WITH AUTOFILL</button></div></div>`;
  const item = document.querySelector('.ant-select-selection-item')!;
  document.querySelector('.ant-select-selector')!.addEventListener('mousedown', () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div class="ant-select-dropdown"><div class="ant-select-item ant-select-item-option" title="Recommended"><div class="ant-select-item-option-content">Recommended</div></div>
       <div class="ant-select-item ant-select-item-option" title="Most Recent"><div class="ant-select-item-option-content">Most Recent</div></div></div>`
    );
    document.querySelectorAll('.ant-select-item-option').forEach((o) =>
      o.addEventListener('click', () => {
        item.textContent = o.getAttribute('title');
        document.querySelector('.ant-select-dropdown')!.classList.add('ant-select-dropdown-hidden');
        setTimeout(() => (document.getElementById('list')!.innerHTML = '<div><a href="https://jobright.ai/jobs/info/new999">New</a><button>APPLY WITH AUTOFILL</button></div>'), 50);
      })
    );
  });
}
const fast = { find: 0, open: 500, pick: 500, reload: 1000, settle: 0 };

describe('sort the Jobright list by Most Recent', () => {
  it('switches Recommended -> Most Recent and waits for the new list', async () => {
    sorterPage('Recommended');
    expect(await sortMostRecent(document, fast)).toBe('changed');
    expect(document.querySelector('.ant-select-selection-item')!.textContent).toBe('Most Recent');
    expect(collectJobCards(document).map((c) => c.url)).toEqual(['https://jobright.ai/jobs/info/new999']);
  });
  it('already Most Recent: nothing to do; no sort box: none', async () => {
    sorterPage('Most Recent');
    expect(await sortMostRecent(document, fast)).toBe('already');
    document.body.innerHTML = '<a href="https://jobright.ai/jobs/info/aaa111">x</a>';
    expect(await sortMostRecent(document, fast)).toBe('none');
  });
});

import { autoScrollCollect } from '../src/capture/jobright-page';

/**
 * Jobright-like VIRTUAL list: only the cards on screen exist; 20 more jobs load at the bottom, up to `total`.
 * Every 2nd job has "APPLY WITH AUTOFILL", the others "APPLY NOW".
 */
function virtualList(total: number) {
  const CARD = 244;
  let loaded = 20;
  let top = 0;
  document.body.innerHTML = '<div class="index_jobs-list-scrollable__oMkUx"><div class="inner"></div></div>';
  const list = document.querySelector<HTMLElement>('[class*="jobs-list-scrollable"]')!;
  const inner = list.querySelector('.inner')!;
  const draw = () => {
    const first = Math.floor(top / CARD);
    let html = '';
    for (let i = Math.max(0, first - 2); i < Math.min(loaded, first + 6); i += 1) {
      html += `<div data-index="${i}"><a href="https://jobright.ai/jobs/info/job${i}">Job ${i}</a><button>${i % 2 ? 'APPLY NOW' : 'APPLY WITH AUTOFILL'}</button></div>`;
    }
    inner.innerHTML = html;
  };
  Object.defineProperty(list, 'clientHeight', { get: () => 900 });
  Object.defineProperty(list, 'scrollHeight', { get: () => loaded * CARD });
  Object.defineProperty(list, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, loaded * CARD - 900));
      if (top + 900 >= loaded * CARD - 4 && loaded < total) setTimeout(() => ((loaded = Math.min(total, loaded + 20)), draw()), 5);
      draw();
    }
  });
  draw();
}
const quick = { stepMs: 0, loadMs: 20, quietTries: 3 };

describe('collect from the virtual Jobright list', () => {
  it('walks the list step by step: 200 "APPLY WITH AUTOFILL" jobs out of 500, none skipped in between', async () => {
    virtualList(500);
    const r = await autoScrollCollect(document, 200, true, quick);
    expect(r.urls).toHaveLength(200);
    expect(r.reason).toBe('limit reached');
    // the first 200 autofill jobs in order: job0, job2, job4 … job398
    expect(r.urls[0]).toBe('https://jobright.ai/jobs/info/job0');
    expect(r.urls[199]).toBe('https://jobright.ai/jobs/info/job398');
  });
  it('jobs already saved do not count: it keeps scrolling for new ones', async () => {
    virtualList(500);
    const saved = new Set(Array.from({ length: 50 }, (_, i) => `https://jobright.ai/jobs/info/job${i * 2}`));
    const r = await autoScrollCollect(document, 100, true, { ...quick, keep: async (u) => u.filter((x) => !saved.has(x)) });
    expect(r.urls).toHaveLength(100);
    expect(r.keptOut).toBe(50);
    expect(r.urls.some((u) => saved.has(u))).toBe(false);
  });
  it('the list ends before the limit: everything it has, reason "no more jobs loaded"', async () => {
    virtualList(60);
    const r = await autoScrollCollect(document, 200, true, quick);
    expect(r.urls).toHaveLength(30);
    expect(r.cardsSeen).toBe(60);
    expect(r.reason).toBe('no more jobs loaded');
  });
});
