// @vitest-environment happy-dom
/** V5-63…: fixes from the 2026-11-24 screenshots (GE Vernova Workday "How Did You Hear About Us?", Auto bid again). */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillField, pickAnyLeaf, resetPageLearning } from '../src/autofill/filler';
import { readForm, readFormSync } from '../src/autofill/reader';
import { appendJobs, newJob, resumeNext, type BidRun } from '../src/bid/plan';

beforeEach(() => {
  document.body.innerHTML = '';
  resetPageLearning();
});

/**
 * Like GE Vernova's real list (snapshot 2026-11-23): EVERY item is a group (chevron icon inside role="option"),
 * the click handler is on the inner [data-automation-id="promptOption"], and while inside a group the search box
 * shows the group's name (that is not a chosen value).
 */
function geVernova(): HTMLInputElement {
  const tree: Record<string, string[]> = {
    Campus: ['Handshake', 'University Website'],
    'Job Board': ['Glassdoor', 'Indeed', 'LinkedIn'],
    Referral: ['Employee Referral']
  };
  document.body.innerHTML = `<form><div data-automation-id="formField-source"><label for="source--source"><span>How Did You Hear About Us?<abbr aria-hidden="true">*</abbr></span></label>
    <div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><div class="css-3bv1o">
      <input placeholder="Search" aria-required="true" data-uxi-widget-type="selectinput" data-automation-id="searchBox" id="source--source" value="">
      <div data-automation-id="promptAriaInstruction">Expanded</div></div><div class="pills"></div></div></div></div>
    <div data-automation-id="errorBanner"><button aria-expanded="false" type="button"><span>Errors Found</span><svg class="chevron"></svg></button></div></form>`;
  const input = document.getElementById('source--source') as HTMLInputElement;
  const pills = document.querySelector('.pills')!;
  let popup: HTMLElement | null = null;
  const close = () => {
    popup?.remove();
    popup = null;
  };
  const show = (group: string | null) => {
    close();
    input.value = group ?? '';
    popup = document.createElement('div');
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    list.setAttribute('data-automation-id', 'activeListContainer');
    for (const t of group ? tree[group]! : Object.keys(tree)) {
      const item = document.createElement('div');
      item.setAttribute('role', 'option');
      item.setAttribute('data-automation-id', 'menuItem');
      item.innerHTML = `<div data-automation-id="promptLeafNode"><div data-automation-id="promptOption" data-automation-label="${t}">${t}</div>${group ? '' : '<div><span><svg class="wd-icon-chevron-right-small wd-icon"></svg></span></div>'}</div>`;
      item.querySelector('[data-automation-id="promptOption"]')!.addEventListener('click', () => {
        if (!group) return show(t);
        pills.innerHTML = `<ul role="listbox" data-automation-id="selectedItemList"><li><div data-automation-id="selectedItem" role="option">${t}</div></li></ul>`;
        input.value = '';
        close();
      });
      list.appendChild(item);
    }
    popup.appendChild(list);
    document.body.appendChild(popup);
  };
  input.addEventListener('mousedown', () => show(null));
  input.addEventListener('keydown', (e) => (e as KeyboardEvent).key === 'Escape' && close());
  return input;
}

describe('V5-63 Workday "How Did You Hear About Us?" where every option is a group (GE Vernova)', () => {
  it('the error summary is not a field; the options are read group by group; the chosen choice is taken', async () => {
    geVernova();
    const refs = [...(await readForm(document)).refs.values()];
    expect(refs.map((r) => r.field.label)).toEqual(['How Did You Hear About Us?']);
    const ref = refs[0]!;
    expect(ref.field.options!.map((o) => o.t)).toContain('Job Board › LinkedIn');
    const k = ref.field.options!.find((o) => o.t === 'Job Board › LinkedIn')!.k;
    expect((await fillField(ref, { id: ref.field.id, pick: [k] })).status).toBe('filled');
    expect(document.querySelector('[data-automation-id="selectedItem"]')!.textContent).toBe('LinkedIn');
    expect(readFormSync(document)[0]!.field.current).toBe('LinkedIn');
  });

  it('a plain "Job Board" answer: the group name in the search box is NOT a value; a choice inside the group is taken', async () => {
    geVernova();
    const ref = readFormSync(document)[0]!;
    ref.field.id = 'f1';
    const r = await fillField(ref, { id: 'f1', texts: ['Job Board'] });
    expect(r.status).toBe('filled');
    expect(document.querySelector('[data-automation-id="selectedItem"]')).not.toBeNull();
  });

  // (since V5-142, 2026-12-08: the likeliest choice for a source list, a job board, instead of the very first one)
  it('nothing like the answer: a required list still gets a choice, the likeliest one (Job Board › Glassdoor)', async () => {
    geVernova();
    const ref = readFormSync(document)[0]!;
    ref.field.id = 'f1';
    ref.field.required = true;
    const r = await fillField(ref, { id: 'f1', text: 'Magazine' });
    expect(r.status).toBe('filled');
    expect(document.querySelector('[data-automation-id="selectedItem"]')!.textContent).toBe('Glassdoor');
  });

  it('no answer at all: pickAnyLeaf goes down the likeliest options (Job Board › Glassdoor)', async () => {
    geVernova();
    const ref = readFormSync(document)[0]!;
    expect(await pickAnyLeaf(ref, '')).toBe(true);
    expect(document.querySelector('[data-automation-id="selectedItem"]')!.textContent).toBe('Glassdoor');
  });
});

describe('V5-64 Auto bid: a finished or applied job can be done again', () => {
  const run = (): BidRun => ({ id: 'r', profileId: 'p', profileName: 'P', email: 'p@x.com', createdAt: 0, status: 'done', message: '', groups: {}, jobs: [] });
  it('adding a finished job again puts it back in line (resume reused, done even when applied)', () => {
    const r = run();
    const done = newJob({ jobId: 'a', title: 'A', company: 'X', url: 'u', taskId: 't', readyResumeId: 'f' }, 1);
    done.state = 'ready';
    done.applied = true;
    done.reason = 'x';
    const busy = newJob({ jobId: 'b', title: 'B', company: 'X', url: 'u' }, 1);
    r.jobs = [done, busy];
    expect(appendJobs(r, [{ jobId: 'a', title: 'A', company: 'X', url: 'u' }, { jobId: 'b', title: 'B', company: 'X', url: 'u' }], 5)).toBe(1);
    expect(r.jobs.map((j) => j.jobId)).toEqual(['b', 'a']);
    expect(r.jobs[1]).toMatchObject({ state: 'queued', force: true, readyResumeId: 'f', stages: { resume: 'done' }, reason: undefined });
  });
  it('an applied resume task does not stop a job added again', () => {
    const t = { id: 't', status: 'ready', step: '', jobUrl: 'https://x.com/j', applyUrl: null, readyResumeId: 'f', applicationStatus: 'applied', lastError: null, lastErrorCode: null } as never;
    expect(resumeNext(t)).toEqual({ kind: 'applied' });
    expect(resumeNext(t, true)).toEqual({ kind: 'ready', url: 'https://x.com/j', review: false });
  });
});
