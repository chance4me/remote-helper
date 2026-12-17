// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage, pageAct, titleMatch } from '../src/autofill/page-kind';

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = '';
});

describe('V4-11 page check: what is this page?', () => {
  it('a job description with an Apply button (LinkedIn / Save / Share buttons ignored)', () => {
    document.body.innerHTML = `<main><h1>Cloud Engineer</h1><p>About the role…</p>
      <button>Save job</button><a href="https://linkedin.com/x">Apply with LinkedIn</a><a class="btn" href="/apply">Apply now</a></main>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'job', label: 'Apply now' });
  });

  it('HiringCafe’s job page: "Apply directly on employer’s site" is the Apply button (Save job, Track, Hide, Talent Agent are not)', async () => {
    const page = (apostrophe: string) => `<header><a href="/">HiringCafe</a><input placeholder="Search" value="site reliability engineer">
        <button>Europe or United States</button><button>Talent Agent</button></header>
      <main><p>Posted 1d ago</p><h1>Site Reliability Engineer [IC3]</h1><h2>Sourcegraph</h2><a href="https://sourcegraph.com" target="_blank">sourcegraph.com</a>
        <a href="/company/sourcegraph">View all open roles</a><span>$111k-$148k/yr</span><span>Remote</span><span>Full Time</span>
        <a id="go" href="https://jobs.ashbyhq.com/sourcegraph/123" target="_blank" rel="noopener">Apply directly on employer${apostrophe}s site<svg></svg></a>
        <button>Save job</button><button>Track</button><button>Hide</button><button aria-label="Report"></button>
        <div role="tablist"><button role="tab">Job info</button><button role="tab">Job description</button><button role="tab">Company info</button></div>
        <p>RESPONSIBILITIES managing Kubernetes fleet</p><button>Try Talent Agent</button></main>`;
    for (const apostrophe of ["'", '’']) {
      document.body.innerHTML = page(apostrophe);
      expect(classifyPage(document)).toMatchObject({ kind: 'job', label: `Apply directly on employer${apostrophe}s site` });
      const clicked: string[] = [];
      const catcher = (e: Event) => {
        const a = (e.target as Element).closest('a, button');
        if (a) clicked.push(a.id || a.textContent || '');
        e.preventDefault(); // no navigation in the test page
      };
      document.addEventListener('click', catcher);
      try {
        expect(await pageAct(document, { act: 'apply' })).toMatchObject({ done: true, label: `Apply directly on employer${apostrophe}s site` });
      } finally {
        document.removeEventListener('click', catcher);
      }
      expect(clicked).toContain('go');
    }
  });

  it('Workday: the "Apply" adventure button, then "Apply Manually"', () => {
    document.body.innerHTML = `<div><h2>Cloud and DevOps Engineer</h2><a data-automation-id="adventureButton" href="#" role="button">Apply</a></div>`;
    expect(classifyPage(document).kind).toBe('job');
    document.body.innerHTML = `<div role="dialog"><h2>Start Your Application</h2>
      <a role="button" data-automation-id="autofillWithResume">Autofill with Resume</a><a role="button" data-automation-id="applyManually">Apply Manually</a></div>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'choose_method' });
  });

  it('an application form beats the Apply button on the same page', () => {
    document.body.innerHTML = `<form><label>First name <input name="first"></label><label>Last name <input name="last"></label>
      <label>Email <input type="email" name="email"></label><input type="file" name="resume"></form><button>Apply</button>`;
    expect(classifyPage(document).kind).toBe('form');
  });

  it('create account (2 passwords), sign in (1 password), "account exists" / wrong password messages', () => {
    document.body.innerHTML = `<h2>Create Account</h2><input data-automation-id="email"><input type="password"><input type="password"><button>Create Account</button>`;
    expect(classifyPage(document).kind).toBe('signup');
    document.body.innerHTML = `<h2>Create Account</h2><div role="alert">An account with this email already exists.</div><input type="email"><input type="password"><input type="password">`;
    expect(classifyPage(document)).toMatchObject({ kind: 'signup', accountError: 'exists' });
    document.body.innerHTML = `<h2>Sign In</h2><input type="email"><input type="password"><button>Sign In</button><a href="#">Create Account</a>`;
    expect(classifyPage(document).kind).toBe('signin');
    document.body.innerHTML = `<h2>Sign In</h2><p>Invalid email or password.</p><input type="email"><input type="password">`;
    expect(classifyPage(document)).toMatchObject({ kind: 'signin', accountError: 'bad_login' });
  });

  it('"check your email" page, code page (one box or 6 boxes), submitted page', () => {
    document.body.innerHTML = `<h2>Verify your account</h2><p>We have sent you an email with a link to activate your account.</p>`;
    expect(classifyPage(document).kind).toBe('email_sent');
    document.body.innerHTML = `<p>Enter the code we emailed you</p><input autocomplete="one-time-code"><button>Verify</button>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'verify_code', needsSend: false });
    document.body.innerHTML = `<p>Confirm your email</p><div class="otp"><div>${'<input maxlength="1">'.repeat(6)}</div></div><button>Send code</button>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'verify_code', needsSend: true });
    document.body.innerHTML = `<h1>Thank you for applying!</h1><p>We have received your application.</p>`;
    expect(classifyPage(document).kind).toBe('submitted');
  });
});

describe('V4-12 page actions', () => {
  it('sign up: email, both passwords, the terms box, then Create Account (Workday click layer)', async () => {
    let created = false;
    document.body.innerHTML = `<form onsubmit="return false"><input data-automation-id="email"><input type="password" id="p1"><input type="password" id="p2">
      <label><input type="checkbox" id="terms"> I agree to the Terms and Privacy Policy</label>
      <label><input type="checkbox" id="news"> Send me marketing emails</label>
      <div><button type="button" data-automation-id="createAccountSubmitButton">Create Account</button><div data-automation-id="click_filter" id="cf"></div></div></form>`;
    // (the site answers the press: the account form goes away; the boxes are checked before that)
    const seen: Record<string, string | boolean> = {};
    document.getElementById('cf')!.addEventListener('click', () => {
      created = true;
      seen.email = (document.querySelector('[data-automation-id="email"]') as HTMLInputElement).value;
      seen.p1 = (document.getElementById('p1') as HTMLInputElement).value;
      seen.p2 = (document.getElementById('p2') as HTMLInputElement).value;
      seen.terms = (document.getElementById('terms') as HTMLInputElement).checked;
      seen.news = (document.getElementById('news') as HTMLInputElement).checked;
      document.body.innerHTML = '<p>We sent you a verification email. Check your email to activate your account.</p>';
    });
    const r = await pageAct(document, { act: 'signup', email: 'jane@outlook.com', password: 'Str0ng!Pass' });
    expect(r.done).toBe(true);
    expect(seen).toEqual({ email: 'jane@outlook.com', p1: 'Str0ng!Pass', p2: 'Str0ng!Pass', terms: true, news: false });
    expect(created).toBe(true);
  });

  it('a code into 6 one-character boxes', async () => {
    document.body.innerHTML = `<div><div>${'<input maxlength="1">'.repeat(6)}</div></div><button>Verify</button>`;
    const r = await pageAct(document, { act: 'code', code: 'A7K29Q' });
    expect(r.done).toBe(true);
    expect(Array.from(document.querySelectorAll('input')).map((i) => i.value).join('')).toBe('A7K29Q');
  });

  it('Apply never clicks LinkedIn / Easy Apply', async () => {
    document.body.innerHTML = `<button id="li">Easy Apply</button>`;
    expect(classifyPage(document).kind).toBe('unknown');
    expect((await pageAct(document, { act: 'apply' })).done).toBe(false);
  });
});

describe('V4-44 Outlook page reading', () => {
  it('account email, message list, open a message (text + links)', async () => {
    const { accountEmails, listMail, openMail } = await import('../src/bid/outlook-page');
    document.title = 'Mail - Jane Doe - Outlook';
    document.body.innerHTML = `<div role="tree"><div role="treeitem" title="jane.doe@outlook.com">jane.doe@outlook.com</div></div>
      <div role="listbox" aria-label="Message list">
        <div role="option" data-convid="c1" aria-label="Unread Honest Health Careers Please verify your candidate account 10:42 AM"><span title="noreply@myworkday.com">Honest Health Careers</span> Please verify…</div>
        <div role="option" data-convid="c2" aria-label="Newsletter Weekly news"><span title="news@x.com">News</span></div>
      </div><div id="pane"></div>`;
    expect(accountEmails(document)).toContain('jane.doe@outlook.com');
    const l = await listMail(document, 30, 100);
    expect(l.items.map((i) => i.key)).toEqual(['c1', 'c2']);
    expect(l.items[0]!.from).toContain('noreply@myworkday.com');
    document.querySelector('[data-convid="c1"]')!.addEventListener('click', () => {
      document.getElementById('pane')!.innerHTML = `<div aria-label="Message body">Hi Jane, please verify. <a href="https://honesthealth.wd503.myworkdayjobs.com/activate?token=1">Verify Account</a></div>`;
    });
    const m = await openMail(document, 'c1');
    expect(m!.links[0]!.href).toContain('activate?token=1');
    expect(m!.text).toContain('please verify');
  });
});

describe("V5-176 a list of the company's open jobs: the job's own entry is opened", () => {
  const TITLE = 'Site Reliability Engineer [IC3]';
  /** Clicks on the page: which element (its id, else its text), without leaving the test page. */
  async function clickedBy(action: Parameters<typeof pageAct>[1]) {
    const clicked: string[] = [];
    const catcher = (e: Event) => {
      const a = (e.target as Element).closest('a, button');
      if (a) clicked.push(a.id || (a.textContent ?? '').trim());
      e.preventDefault();
    };
    document.addEventListener('click', catcher);
    try {
      return { r: await pageAct(document, action), clicked };
    } finally {
      document.removeEventListener('click', catcher);
    }
  }

  it('titles compared: the same words, or one side without its extra part; never another title', () => {
    expect(titleMatch(TITLE, 'Site Reliability Engineer (IC3)')).toBe(1);
    expect(titleMatch(TITLE, 'Site Reliability Engineer - IC3')).toBe(1);
    expect(titleMatch(TITLE, 'Site Reliability Engineer')).toBe(0.9);
    expect(titleMatch('Software Engineer', 'Software Engineer (Remote, US)')).toBe(0.9);
    expect(titleMatch('Software Engineer', 'Software Engineer - Europe')).toBe(0.9);
    expect(titleMatch('Sr. Data Engineer II', 'Senior Data Engineer 2')).toBe(1);
    expect(titleMatch('Product Manager - Payments', 'Product Manager, Payments')).toBe(1);
    expect(titleMatch('Software Engineer', 'Senior Software Engineer')).toBe(0);
    expect(titleMatch('Senior Software Engineer, Backend', 'Senior Software Engineer, Frontend')).toBe(0);
    expect(titleMatch('Engineer', 'Engineer (Remote)')).toBe(0);
    expect(titleMatch(TITLE, '')).toBe(0);
  });

  it('a Greenhouse board: the entry with the title is clicked (not the "Senior" one, not the first)', async () => {
    document.title = 'Jobs at Sourcegraph';
    document.body.innerHTML = `<h1>Current openings at Sourcegraph</h1><section><h3>Engineering</h3>
      <div class="opening"><a href="https://boards.greenhouse.io/sourcegraph/jobs/111">Senior Site Reliability Engineer</a> <span>Remote</span></div>
      <div class="opening"><a id="ours" href="https://boards.greenhouse.io/sourcegraph/jobs/222">Site Reliability Engineer [IC3]</a> <span>Europe or United States</span></div>
      <div class="opening"><a href="https://boards.greenhouse.io/sourcegraph/jobs/333">Software Engineer</a> <span>Remote</span></div></section>`;
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'job_list', label: TITLE, listCount: 3 });
    expect(classifyPage(document, { title: TITLE }).listSame).toBeUndefined();
    expect(classifyPage(document).kind).toBe('unknown'); // without a job (the side panel's autofill): as before
    const { r, clicked } = await clickedBy({ act: 'open-job', title: TITLE });
    expect(r).toEqual({ done: true, label: TITLE });
    expect(clicked).toEqual(['ours']);
  });

  it('a Lever list with an Apply button on every row: the job\'s title link, never the first row\'s Apply', async () => {
    const row = (id: string, uuid: string, name: string, place: string) =>
      `<div class="posting"><div class="posting-apply"><a class="posting-btn-submit" href="https://jobs.lever.co/acme/${uuid}/apply">Apply</a></div>
        <a id="${id}" class="posting-title" href="https://jobs.lever.co/acme/${uuid}"><h5>${name}</h5> <div><span>${place}</span> <span>Engineering</span></div></a></div>`;
    document.title = 'Acme jobs';
    document.body.innerHTML = `<div class="postings-group"><div class="posting-category-title">Engineering</div>
      ${row('a', 'aaaaaaaa-1111-2222-3333-444444444444', 'Data Analyst', 'Remote')}
      ${row('b', 'bbbbbbbb-1111-2222-3333-444444444444', 'Backend Engineer', 'Berlin')}
      ${row('ours', 'cccccccc-1111-2222-3333-444444444444', 'Site Reliability Engineer', 'Europe')}</div>`;
    expect(classifyPage(document).kind).toBe('job'); // without the job's title its first "Apply" would be taken (another job)
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'job_list', label: 'Site Reliability Engineer' });
    const { clicked } = await clickedBy({ act: 'open-job', title: TITLE });
    expect(clicked).toEqual(['ours']);
  });

  it('Ashby cards (title, team and place in one link) and a list with filter boxes', async () => {
    const card = (id: string, uuid: string, name: string) =>
      `<a id="${id}" href="https://jobs.ashbyhq.com/acme/${uuid}"><h3>${name}</h3><p>Engineering • Remote</p></a>`;
    document.body.innerHTML = `<h1>Open Positions (3)</h1>
      <label>Department <select><option>All</option></select></label><label>Location <select><option>All</option></select></label>
      <label>Type <select><option>All</option></select></label>
      ${card('x', '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', 'Product Designer')}
      ${card('ours', '1f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', 'Site Reliability Engineer (IC3)')}
      ${card('y', '2f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', 'Account Executive')}`;
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'job_list', label: 'Site Reliability Engineer (IC3)' });
    expect((await clickedBy({ act: 'open-job', title: TITLE })).clicked).toEqual(['ours']);
  });

  it('the job is not in the list (only "Senior" and "Staff" ones): said, nothing clicked', async () => {
    document.body.innerHTML = `<h1>Careers</h1>
      <a href="https://acme.example/jobs/1">Senior Software Engineer</a><a href="https://acme.example/jobs/2">Staff Software Engineer</a>
      <a href="https://acme.example/jobs/3">Software Engineering Manager</a>`;
    expect(classifyPage(document, { title: 'Software Engineer' })).toMatchObject({ kind: 'job_list', listMiss: true, listCount: 3 });
    const { r, clicked } = await clickedBy({ act: 'open-job', title: 'Software Engineer' });
    expect(r.done).toBe(false);
    expect(clicked).toEqual([]);
  });

  it('the same title twice (two places): the first is taken and the count is said', async () => {
    document.body.innerHTML = `<h1>Open roles</h1>
      <a id="first" href="https://acme.example/jobs/1">Site Reliability Engineer [IC3]</a> <span>New York</span>
      <a id="second" href="https://acme.example/jobs/2">Site Reliability Engineer [IC3]</a> <span>Remote</span>
      <a href="https://acme.example/jobs/3">Designer</a>`;
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'job_list', listSame: 1 });
    expect((await clickedBy({ act: 'open-job', title: TITLE })).clicked).toEqual(['first']);
  });

  it('a row opened in place (its title is a button): the row\'s own Apply', async () => {
    document.body.innerHTML = `<h1>Careers at Acme</h1><p>Open positions</p>
      <div><button aria-expanded="false" aria-controls="r1">Data Analyst</button><div id="r1" hidden><a href="https://acme.example/apply/1">Apply now</a></div></div>
      <div><button id="ours" aria-expanded="true" aria-controls="r2">${TITLE}</button><div id="r2"><p>About the role</p><a id="ours-apply" href="https://acme.example/apply/2">Apply now</a></div></div>
      <div><button aria-expanded="false" aria-controls="r3">Software Engineer</button><div id="r3" hidden><a href="https://acme.example/apply/3">Apply now</a></div></div>`;
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'job_list', label: `Apply now (${TITLE})` });
    expect((await clickedBy({ act: 'open-job', title: TITLE })).clicked).toEqual(['ours-apply']);
    // closed: its title button opens it
    document.getElementById('ours')!.setAttribute('aria-expanded', 'false');
    document.getElementById('r2')!.hidden = true;
    expect((await clickedBy({ act: 'open-job', title: TITLE })).clicked).toEqual(['ours']);
  });

  it('never a list: the job\'s own page (other openings below), a closed job page, an application form', () => {
    const others = `<h3>Other openings</h3><a href="https://acme.example/jobs/1">Designer</a><a href="https://acme.example/jobs/2">Analyst</a>
      <a href="https://acme.example/jobs/3">Account Executive</a>`;
    document.body.innerHTML = `<h1>${TITLE}</h1><p>About the role…</p><a href="https://acme.example/jobs/9/apply">Apply for this job</a>${others}`;
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'job', label: 'Apply for this job' });
    document.body.innerHTML = `<h1>Sorry, this job is no longer available</h1><p>See our open positions:</p>${others}`;
    expect(classifyPage(document, { title: TITLE })).toMatchObject({ kind: 'unknown', closed: true });
    document.body.innerHTML = `<h1>Apply</h1><a href="https://acme.example/jobs">View all jobs</a><form><label>First name <input name="first"></label>
      <label>Last name <input name="last"></label><label>Email <input type="email" name="email"></label><input type="file" name="resume"></form>${others}`;
    expect(classifyPage(document, { title: TITLE }).kind).toBe('form');
  });
});
