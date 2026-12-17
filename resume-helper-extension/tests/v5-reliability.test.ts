// @vitest-environment happy-dom
/**
 * V5-80…V5-88: what broke on real runs (2026-11-24): a proxy that drops connections (Chrome "This site can't be
 * reached", ERR_TUNNEL_CONNECTION_FAILED), Greenhouse's upload failing when its page did not load fully, an optional
 * field holding the application up, a formatted phone marked "check", and the Outlook email / code part.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { attachVerified, fillField, resetPageLearning, uploadError } from '../src/autofill/filler';
import { fileShown } from '../src/autofill/dom-util';
import { finalCount } from '../src/autofill/final-check';
import { classifyPage, pageAct } from '../src/autofill/page-kind';
import type { PanelField } from '../src/autofill/protocol';
import { readFormSync } from '../src/autofill/reader';
import { currentFolder, itemStamp, listMail, newestBody, openFolder, openMail, stableText, summarize, watchList } from '../src/bid/outlook-page';
import { breaksPage, describeFails, isNetError } from '../src/common/net-watch';

beforeEach(() => {
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
  resetPageLearning();
});

const RESUME = () => new File(['x'], 'Brian Rogers Resume.pdf', { type: 'application/pdf' });

/** Greenhouse's new form: the resume box (snapshot of 2026-11-24, data-allow-s3="false"). */
const GH_UPLOAD = `<form><div class="field-wrapper"><div role="group" aria-labelledby="upload-label-resume" aria-required="true" class="file-upload" data-allow-s3="false">
  <div id="upload-label-resume" class="label upload-label">Resume/CV<span class="required">*</span></div>
  <div class="file-upload__wrapper"><div class="button-container"><div class="secondary-button"><div><button type="button" class="btn btn--pill">Attach</button>
  <label class="visually-hidden" for="resume">Attach</label><input id="resume" class="visually-hidden" type="file" accept=".pdf,.doc,.docx,.txt,.rtf"></div></div>
  <p id="accepted-filetypes" class="file-upload__filetypes">Accepted file types: pdf, doc, docx, txt, rtf</p></div></div></div></div></form>`;

describe('V5-80 the site did not take the upload (Greenhouse "…reading \'uploadFile\'")', () => {
  it('its own error under the box: NOT attached (with its words), and the input is emptied so nothing reads it as there', async () => {
    document.body.innerHTML = GH_UPLOAD;
    const input = document.getElementById('resume') as HTMLInputElement;
    const group = document.querySelector('[role="group"]')!;
    input.addEventListener('change', () => {
      // uploadManager.uploaders.resume is undefined (its setup request was dropped): their catch shows the message
      document.getElementById('upload-label-resume')!.classList.add('upload-label--error');
      group.insertAdjacentHTML('beforeend', `<p id="resume-error" class="helper-text helper-text--error" aria-live="polite">Cannot read properties of undefined (reading 'uploadFile')</p>`);
    });
    const r = await attachVerified(input, RESUME());
    expect(r.attached).toBe(false);
    expect(r.error).toBe("Cannot read properties of undefined (reading 'uploadFile')");
    expect(input.files?.length ?? 0).toBe(0);
    expect(fileShown(input)).toBe('');
  });

  it('an error that was there before (after a Submit) and goes away with the upload: attached', async () => {
    document.body.innerHTML = GH_UPLOAD;
    const group = document.querySelector('[role="group"]')!;
    group.insertAdjacentHTML('beforeend', `<p id="resume-error" class="helper-text helper-text--error">Resume/CV is required.</p>`);
    const input = document.getElementById('resume') as HTMLInputElement;
    input.addEventListener('change', () => {
      const name = input.files![0]!.name;
      document.getElementById('resume-error')!.remove();
      document.querySelector('.file-upload__wrapper')!.innerHTML = `<div class="file-upload__filename">${name}</div><button>Remove file</button>`;
    });
    expect(await attachVerified(input, RESUME())).toEqual({ attached: true });
  });

  it('the error reader: never the label, a progress or a success line', () => {
    document.body.innerHTML = `<div role="group" aria-labelledby="l"><div id="l" class="upload-label--error">Resume/CV*</div>
      <div class="upload-error-wrap"><span class="error-text">File could not be uploaded</span></div>
      <div class="progress-error">Uploading 40%</div><div role="alert">Successfully uploaded</div></div>`;
    expect(uploadError(document.querySelector('[role="group"]')!)).toBe('File could not be uploaded');
  });

  it('a plain form that keeps the file in its input (and says nothing) is attached quickly', async () => {
    document.body.innerHTML = `<form><div class="form-group"><label for="cv">Resume</label><input type="file" id="cv"></div></form>`;
    const input = document.getElementById('cv') as HTMLInputElement;
    const t = Date.now();
    expect(await attachVerified(input, RESUME())).toEqual({ attached: true });
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

describe('V5-81 a dropped connection: which failed requests break a page', () => {
  const f = (host: string, type: string, error = 'net::ERR_TUNNEL_CONNECTION_FAILED', initiator = 'https://job-boards.greenhouse.io') => ({ host, type, error, initiator });

  it('connection errors only (not a cancelled request, not an ad blocker)', () => {
    expect(isNetError('net::ERR_TUNNEL_CONNECTION_FAILED')).toBe(true);
    expect(isNetError('net::ERR_PROXY_CONNECTION_FAILED')).toBe(true);
    expect(isNetError('net::ERR_CONNECTION_RESET')).toBe(true);
    expect(isNetError('net::ERR_ABORTED')).toBe(false);
    expect(isNetError('net::ERR_BLOCKED_BY_CLIENT')).toBe(false);
  });

  it("Greenhouse's upload setup (boards.greenhouse.io) breaks the form; analytics, images and cancelled requests never", () => {
    const page = 'job-boards.greenhouse.io';
    expect(breaksPage(f('boards.greenhouse.io', 'xmlhttprequest'), page, 'site')).toBe(true);
    expect(breaksPage(f('job-boards.cdn.greenhouse.io', 'script'), page, 'site')).toBe(true);
    expect(breaksPage(f('www.google-analytics.com', 'script'), page, 'any')).toBe(false);
    expect(breaksPage(f('job-boards.cdn.greenhouse.io', 'image'), page, 'site')).toBe(false);
    expect(breaksPage(f('boards.greenhouse.io', 'xmlhttprequest', 'net::ERR_ABORTED'), page, 'site')).toBe(false);
    // a script from a CDN of another domain: only when the page was not recognized at all
    expect(breaksPage(f('cdn.jsdelivr.net', 'script', undefined, 'https://jobs.example.com'), 'jobs.example.com', 'site')).toBe(false);
    expect(breaksPage(f('cdn.jsdelivr.net', 'script', undefined, 'https://jobs.example.com'), 'jobs.example.com', 'any')).toBe(true);
    // the application form of an ATS inside a company page
    expect(breaksPage(f('job-boards.greenhouse.io', 'sub_frame', undefined, 'https://www.acme.com'), 'www.acme.com', 'site')).toBe(true);
  });

  it('said in one short line', () => {
    expect(describeFails([f('boards.greenhouse.io', 'xmlhttprequest'), f('job-boards.cdn.greenhouse.io', 'script'), f('a.greenhouse.io', 'script'), f('b.greenhouse.io', 'script')])).toBe(
      'ERR_TUNNEL_CONNECTION_FAILED: boards.greenhouse.io, job-boards.cdn.greenhouse.io (+2)'
    );
  });
});

describe('V5-82 the final check: only required fields hold the application up', () => {
  const pf = (o: Record<string, unknown>) => ({ frameId: 0, kind: 'text', label: 'x', required: false, sig: String(o.localId), id: `0:${o.localId}`, ...o }) as unknown as PanelField;
  const ok = (id: string, text: string) => ({ id, status: 'ok' as const, text, source: 'ai' as const });

  it('an optional "School" with no matching suggestion is left empty (skipped), not "need you" (DoorDash)', () => {
    const fields = [
      pf({ localId: 'f1', label: 'School', kind: 'search_choice', answer: ok('0:f1', 'Nanjing University'), fill: { id: 'f1', status: 'failed', reason: 'No suggestion for "Nanjing University": the box was cleared; pick it yourself.' } }),
      pf({ localId: 'f2', label: 'First Name', required: true, answer: ok('0:f2', 'Brian'), fill: { id: 'f2', status: 'filled', value: 'Brian' } }),
      pf({ localId: 'f3', label: 'Phone', required: true, answer: ok('0:f3', '5025134714'), fill: { id: 'f3', status: 'check', value: '(502) 513-4714' } })
    ];
    expect(finalCount(fields)).toEqual({ done: 1, check: 1, need: 0 });
    expect(fields[0]!.fill).toMatchObject({ status: 'skipped' });
    expect(fields[0]!.fill!.reason).toMatch(/^Optional, left empty \(No suggestion for "Nanjing University"/);
  });

  it('a required question without an answer, and a required upload the site did not take, need you', () => {
    const fields = [
      pf({ localId: 'f1', label: 'Are you authorized to work in the US?', kind: 'single_choice', required: true, answer: { id: '0:f1', status: 'none', reason: 'No answer.' } }),
      pf({ localId: 'f2', label: 'Resume/CV', kind: 'file', required: true, fill: { id: 'f2', status: 'failed', reason: 'The site did not take the file.' } })
    ];
    expect(finalCount(fields).need).toBe(2);
  });
});

describe('V5-83 a phone number the site formats is filled (not "check")', () => {
  it('"(502) 513-4714" for "5025134714"', async () => {
    document.body.innerHTML = `<form><div><label for="phone">Phone</label><input id="phone" type="tel"></div></form>`;
    const el = document.getElementById('phone') as HTMLInputElement;
    el.addEventListener('input', () => {
      const d = el.value.replace(/\D/g, '');
      if (d.length === 10) el.value = `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
    });
    const ref = readFormSync(document)[0]!;
    const r = await fillField(ref, { id: ref.field.id, text: '5025134714' });
    expect(r).toMatchObject({ status: 'filled', value: '(502) 513-4714' });
  });
});

describe('V5-84 Outlook: a new email inside a conversation that is already in the mailbox', () => {
  const ITEM = (time: string, preview: string, unread = true) =>
    `<div role="listbox" aria-label="Message list"><div role="option" data-convid="c1" aria-label="${unread ? 'Unread ' : ''}Greenhouse Security code for your application to EarnIn">
      <span title="no-reply@us.greenhouse-mail.io">Greenhouse</span><span>Security code for your application to EarnIn</span><span title="Mon 11/24/2026 ${time}">${time}</span><span class="pv">${preview}</span></div></div>`;

  it('the same conversation id, a new stamp when a new message joins; reading it keeps the stamp', () => {
    document.body.innerHTML = ITEM('12:38 PM', 'Copy and paste this code: XkPq3RmT');
    const a = itemStamp(document.querySelector('[data-convid]')!);
    expect(summarize(document.querySelector('[data-convid]')!).at).toBe(new Date(2026, 10, 24, 12, 38).getTime());
    document.body.innerHTML = ITEM('12:38 PM', 'Copy and paste this code: XkPq3RmT', false); // read
    expect(itemStamp(document.querySelector('[data-convid]')!)).toBe(a);
    document.body.innerHTML = ITEM('12:44 PM', 'Copy and paste this code: Zt7wQ2pL'); // "Resend"
    const b = itemStamp(document.querySelector('[data-convid]')!);
    expect(b).not.toBe(a);
    expect(summarize(document.querySelector('[data-convid]')!).key).toBe('c1');
    expect(stableText('Greenhouse 12:38 PM Mon Copy')).toBe('Greenhouse Copy');
  });

  it('a conversation with two open messages: the one the list previews (the newest) is read', async () => {
    const bodies = [
      { el: 'old', text: 'Hi Brian, copy and paste this code: XkPq3RmT. It expires in 10 minutes.' },
      { el: 'new', text: 'Hi Brian, your new code is Zt7wQ2pL. It expires in 10 minutes.' }
    ];
    expect(newestBody(bodies, 'Greenhouse Security code 12:44 PM Hi Brian, your new code is Zt7wQ2pL. It expires…')).toBe('new');
    expect(newestBody([bodies[0]!], 'anything')).toBe('old');
    expect(newestBody(bodies, 'nothing alike')).toBe('old'); // none matches: the first (newest on top)
    // in the page
    document.body.innerHTML = `${ITEM('12:44 PM', 'Hi Brian, your new code is Zt7wQ2pL. It expires in 10 minutes.')}<div id="pane"></div>`;
    document.querySelector('[data-convid]')!.addEventListener('click', () => {
      document.getElementById('pane')!.innerHTML = bodies.map((b) => `<div aria-label="Message body">${b.text}</div>`).join('');
    });
    const m = await openMail(document, 'c1');
    expect(m!.text).toContain('Zt7wQ2pL');
    expect(m!.text).not.toContain('XkPq3RmT');
  });

  it('folders are switched inside the page (a click in the folder pane), not by loading Outlook again', async () => {
    history.replaceState(null, '', '/mail/0/');
    document.body.innerHTML = `<div role="tree"><div role="treeitem" title="Inbox" data-folder-name="inbox">Inbox</div><div role="treeitem" title="Junk Email">Junk Email</div></div>`;
    document.querySelector('[title="Junk Email"]')!.addEventListener('click', () => history.pushState(null, '', '/mail/0/junkemail'));
    expect(currentFolder(document)).toBe('inbox');
    expect(await openFolder(document, 'junk')).toBe(true);
    expect(currentFolder(document)).toBe('junk');
    history.replaceState(null, '', '/mail/0/inbox/id/AAQkAD');
    expect(currentFolder(document)).toBe('inbox');
    history.replaceState(null, '', '/mail/0/sentitems');
    expect(currentFolder(document)).toBe('other');
  });

  it('Focused Inbox: the emails on "Other" are read too, and it is left on Focused', async () => {
    history.replaceState(null, '', '/mail/0/');
    const FOCUSED = `<div role="option" data-convid="f1" aria-label="Newsletter Weekly news"><span title="news@x.com">News</span></div>`;
    const OTHER = `<div role="option" data-convid="o1" aria-label="Unread Workday Verify your candidate account"><span title="noreply@myworkday.com">Workday</span></div>`;
    document.body.innerHTML = `<div role="tablist"><button role="tab" aria-selected="true" id="foc">Focused</button><button role="tab" aria-selected="false" id="oth">Other 1</button></div>
      <div role="listbox" aria-label="Message list">${FOCUSED}</div>`;
    const list = document.querySelector('[role="listbox"]')!;
    const foc = document.getElementById('foc')!;
    const oth = document.getElementById('oth')!;
    const show = (on: Element, off: Element, html: string) => () => {
      on.setAttribute('aria-selected', 'true');
      off.setAttribute('aria-selected', 'false');
      list.innerHTML = html;
    };
    oth.addEventListener('click', show(oth, foc, OTHER));
    foc.addEventListener('click', show(foc, oth, FOCUSED));
    const l = await listMail(document, 30, 100);
    expect(l.items.map((i) => i.key).sort()).toEqual(['f1', 'o1']);
    expect(foc.getAttribute('aria-selected')).toBe('true');
    // opening the email on "Other" switches to it first
    document.body.insertAdjacentHTML('beforeend', '<div id="pane"></div>');
    oth.addEventListener('click', () =>
      list.querySelector('[data-convid="o1"]')!.addEventListener('click', () => {
        document.getElementById('pane')!.innerHTML = '<div aria-label="Message body">Please verify. <a href="https://acme.wd5.myworkdayjobs.com/activate?token=9">Verify</a></div>';
      })
    );
    const m = await openMail(document, 'o1');
    expect(m!.links[0]!.href).toContain('token=9');
  });
});

describe('V5-85 the emailed code', () => {
  it('a code page with 6 boxes says the code has 6 characters', () => {
    document.body.innerHTML = `<h1>Enter the verification code we emailed you</h1><form>${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" aria-label="Digit ${i + 1}">`).join('')}<button>Verify</button></form>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'verify_code', codeLength: 6 });
  });

  it('the boxes must show the code: a widget that drops script typing gets real key presses from the first box', async () => {
    document.body.innerHTML = `<p>Enter the code</p><div>${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" aria-label="Code ${i + 1}">`).join('')}</div><button>Verify</button>`;
    const boxes = Array.from(document.querySelectorAll('input'));
    // keeps its own state: what a script put in is dropped right after the last box changes
    boxes[5]!.addEventListener('input', () => setTimeout(() => boxes.forEach((b) => (b.value = '')), 0));
    const typed: string[] = [];
    const trusted = {
      click: async () => true,
      insertText: async () => true,
      keys: async (_el: Element, t: string) => {
        if (t.length > 1) t.split('').forEach((c, i) => (boxes[i]!.value = c));
        typed.push(t);
        return true;
      }
    };
    const r = await pageAct(document, { act: 'code', code: 'A7K29Q' }, trusted);
    expect(r.done).toBe(true);
    expect(typed).toContain('A7K29Q');
    expect(boxes.map((b) => b.value).join('')).toBe('A7K29Q');
    // no real key presses possible: said, not "typed"
    boxes.forEach((b) => (b.value = ''));
    const r2 = await pageAct(document, { act: 'code', code: 'A7K29Q' });
    expect(r2.done).toBe(false);
    expect(r2.error).toMatch(/code boxes show/);
  }, 20_000);

  it('a widget that upper-cases what is typed still counts', async () => {
    document.body.innerHTML = `<p>Enter the code</p><div>${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" aria-label="Code ${i + 1}">`).join('')}</div><button>Verify</button>`;
    for (const b of Array.from(document.querySelectorAll('input'))) b.addEventListener('input', () => (b.value = b.value.toUpperCase()));
    expect((await pageAct(document, { act: 'code', code: 'a7k29q' })).done).toBe(true);
  });
});

describe('V5-93 Outlook reads are quick', () => {
  it('an empty Junk folder answers at once (no 12 s wait for a list that never comes)', async () => {
    history.replaceState(null, '', '/mail/0/junkemail');
    document.body.innerHTML = `<div role="tree"><div role="treeitem" title="Junk Email">Junk Email</div></div><div role="main"><div>Nothing in folder</div></div>`;
    const t = Date.now();
    const l = await listMail(document);
    expect(l.items).toEqual([]);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('the list watcher tells about a new email (once a second at most)', async () => {
    document.body.innerHTML = `<div role="listbox" aria-label="Message list"><div role="option" data-convid="a" aria-label="Old">Old</div></div>`;
    let n = 0;
    const stop = watchList(document, () => n++);
    document.querySelector('[role="listbox"]')!.insertAdjacentHTML('afterbegin', '<div role="option" data-convid="b" aria-label="Security code">Security code XkPq3RmT</div>');
    await new Promise((r) => setTimeout(r, 1300));
    stop();
    expect(n).toBe(1);
  });
});
