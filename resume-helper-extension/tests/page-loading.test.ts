// @vitest-environment happy-dom
/**
 * V5-100 A page that is still loading (Ashby: a blank page with a spinner while its app loads through the proxy) is not
 * "no application form": it is waited for and reloaded. V5-101 a closed job is said so. V5-102 Jobs tab fixed filters,
 * V5-103 the Todo site search.
 */
import { describe, expect, it } from 'vitest';
import { onSite } from 'resume-helper-shared';
import { classifyPage, stillLoading, submitForm, submitState } from '../src/autofill/page-kind';
import { fixedJobParams, siteColor } from '../src/panel/JobsTab';

describe('V5-100 still loading, not a missing form', () => {
  it('Ashby before its app is drawn: only <noscript> "enable JavaScript" and a spinner', () => {
    document.title = 'Senior Product Manager @ Assured';
    document.body.innerHTML = '<noscript>You need to enable JavaScript to run this app.</noscript><div id="root"><div class="_spinner_1x2y"><svg></svg></div></div>';
    const info = classifyPage(document);
    expect(info.kind).toBe('unknown');
    expect(info.loading).toBe(true);
    expect(info.closed).toBeUndefined();
  });

  it('"Loading…" text or a busy box on a short page', () => {
    document.body.innerHTML = '<header>Acme careers — open roles in engineering, product and design across our offices</header><main aria-busy="true"><p>Loading…</p></main>';
    expect(stillLoading(document)).toBe(true);
  });

  it('a page with real text and no form is not "loading"', () => {
    document.body.innerHTML = `<main><h1>About Acme</h1><p>${'We build tools for teams. '.repeat(20)}</p></main>`;
    expect(stillLoading(document)).toBe(false);
    expect(classifyPage(document).loading).toBeUndefined();
  });
});

describe('V5-101 a closed job', () => {
  it.each([
    'This job is no longer accepting applications.',
    'The position you are looking for has been filled.',
    'Job not found',
    'Sorry, this job posting has expired.'
  ])('"%s"', (msg) => {
    document.body.innerHTML = `<main><h1>Acme</h1><p>${msg}</p><a href="/jobs">See all open roles at Acme and learn more about the team</a></main>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'unknown', closed: true });
  });

  it('a job page with an Apply button is a job page, not closed', () => {
    document.body.innerHTML = '<main><h1>Engineer</h1><p>Applications closed for the old role; this one is open.</p><button>Apply now</button></main>';
    expect(classifyPage(document).kind).toBe('job');
  });
});

describe('V5-102 Jobs tab: the removed checkboxes are always on', () => {
  it('remote only, unknown company data included, applied / applied companies / resumed / deleted hidden', () => {
    const p = Object.fromEntries(fixedJobParams(new URLSearchParams(), true));
    expect(p).toEqual({ workModel: 'remote', includeUnknown: '1', hideApplied: '1', hideAppliedCompany: '1', hideGenerated: '1', hideResumeDeleted: '1', hideQueued: '1' });
    expect(Object.fromEntries(fixedJobParams(new URLSearchParams(), false))).toEqual({ workModel: 'remote', includeUnknown: '1' });
  });

  it('a site keeps its color', () => {
    expect(siteColor('greenhouse')).toEqual(siteColor('greenhouse'));
    expect(siteColor('greenhouse')).not.toEqual(siteColor('ashby'));
    expect(siteColor('careers.acme.com').background).toMatch(/^hsl/);
  });
});

describe('V5-103 Todo site search', () => {
  it('by site name, by any part of the apply link; empty = every job', () => {
    const gh = 'https://job-boards.greenhouse.io/earnin/jobs/1';
    expect(onSite(gh, 'greenhouse')).toBe(true);
    expect(onSite(gh, ' Greenhouse ')).toBe(true);
    expect(onSite(gh, 'ashby')).toBe(false);
    expect(onSite(gh, 'earnin')).toBe(true);
    expect(onSite('https://recruiting.ultipro.com/x', 'ukg')).toBe(true);
    expect(onSite(null, 'greenhouse')).toBe(false);
    expect(onSite(null, '')).toBe(true);
  });
});

describe('V5-107 a job left for you becomes Applied (and its tab closes) when you submit or mark it', () => {
  it('Ready / Needs you / Failed are yours; a job the runner is on, or already over, is not', async () => {
    const { leftForYou } = await import('../src/bid/plan');
    for (const s of ['ready', 'needs', 'failed'] as const) expect(leftForYou({ state: s })).toBe(true);
    for (const s of ['working', 'waiting', 'resume', 'queued', 'applied', 'skipped'] as const) expect(leftForYou({ state: s })).toBe(false);
  });
});

describe('V5-105 after Submit the site flags a question (Ashby Location typed, its suggestion not taken)', () => {
  const page = (flagged: boolean) => {
    document.title = 'G&A AI Builder @ UFORCE';
    document.body.innerHTML = `<div class="ashby-application-form-container">
      <div class="ashby-application-form-field-entry"><label for="_systemfield_name">Name</label><input id="_systemfield_name" required value="Brian Carl Rogers"></div>
      <div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title" for="loc">Location</label>
        <div><input id="loc" role="combobox" aria-autocomplete="list" aria-expanded="false" value="Longwood, Florida, United States" ${flagged ? 'aria-invalid="true"' : ''}></div>
        ${flagged ? '<p class="_error_x1y2 ashby-application-form-field-error">Missing entry for required field</p>' : ''}</div>
      <div class="ashby-application-form-field-entry"><label for="em">Email</label><input id="em" type="email" required value="b@outlook.com"></div>
      </div><button class="ashby-application-form-submit-button"><span>Submit Application</span></button>`;
  };

  it('the flagged question is named (so it is filled again), even without a message on top', () => {
    page(true);
    const st = submitState(document);
    expect(st.kind).toBe('errors');
    expect(st.fields).toEqual(['Location']);
    expect(st.text).toContain('Location');
  });

  it('an untouched form is "form" (nothing happened yet), not errors', () => {
    page(false);
    expect(submitState(document)).toMatchObject({ kind: 'form', submitThere: true });
  });

  it('Submit closes a box still being typed in first, then presses the button', async () => {
    page(false);
    const loc = document.getElementById('loc') as HTMLInputElement;
    loc.focus();
    let blurred = false;
    loc.addEventListener('blur', () => (blurred = true));
    let pressed = 0;
    // like a real site: the button goes busy on the press (that is the page reacting)
    const btn = document.querySelector('button') as HTMLButtonElement;
    btn.addEventListener('click', () => {
      pressed++;
      btn.disabled = true;
      btn.textContent = 'Submitting…';
    });
    const r = await submitForm(document);
    expect(r).toMatchObject({ clicked: true, label: 'Submit Application' });
    expect(blurred).toBe(true);
    expect(pressed).toBe(1);
  });
});
