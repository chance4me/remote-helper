// @vitest-environment happy-dom
/**
 * The 8 platforms' logs, 2026-12-07: pages built from the saved snapshots.
 *
 * V5-155 Workday's full-screen picker (a narrow window: Field of Study, Skills) is a dialog over the whole page with its
 *        own Search box ("Expanded"), list and "Done": its box was read as a question ("Expanded"), two were left
 *        open ("no Next"), and the search was typed into the box behind it. Now its controls are no questions, it is
 *        closed with "Done" (also before the page is looked at), and any open one is closed before another list opens.
 * V5-156 Ashby: the success box ("Success", "Thank you for your interest … we will be in touch": Crosswalk Health)
 *        is the site's thank-you; the blocked box ("We couldn't submit your application. No need to apply to every
 *        role…": Assured) is a refusal (skipped, never "needs you"), also when it shows in place of the form.
 * V5-157 After Submit the site is still at work: a blank page / spinner (Payscale), Workable's "Submitting…",
 *        Rippling's switched-off "Apply" with its spinner: loading (waited for up to 4 min, never a second press).
 * V5-158 Playlist (ClassPass on Ashby): the first cookie box was a "Cookie Preferences" link; TrustArc's sheet with
 *        "Ok" came later and covered the form's Submit. Every cookie box is tried now.
 * V5-159 Workday (Blattner) "The page you are looking for doesn't exist.": the job is closed (skipped).
 * V5-160 Workday (Northrop Grumman) questionnaire: the question is in the fieldset's <legend>; it was read as the
 *        button's name "d0311a3e6ad110019f20da3b262f0003".
 * V5-161 Workday (Pitney Bowes) after a guest Submit: "One more step! Your application is not complete! You must
 *        create a new password below to complete your application.": the account it asks for (was "form still there").
 * V5-162 Workday date (FICO, Quantiphi "date required"): the calendar is closed with its OK before the date is typed.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { closeCalendar, findCalendar } from '../src/autofill/dates';
import { classifyPage, closeStrayLists, pageAct, submitBusy, submitState } from '../src/autofill/page-kind';
import { closePromptDialog, openPromptDialogs, pressPromptDone, promptDialogOf, promptDialogSearch, readForm, readFormSync } from '../src/autofill/reader';

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = '';
});

/** Workday's full-screen picker for `label` (as in the Field of Study snapshot), closed by its Done (or X). */
function pickerDialog(label: string, widget: string, rows: string[], withDone = true): HTMLElement {
  const dlg = document.createElement('div');
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-label', label);
  dlg.innerHTML = `<div><div data-associated-widget="${widget}" data-automation-type="singleSelectPrompt" data-automation-id="responsiveMonikerPrompt" data-uxi-widget-type="prompt">
    <div><div>${label}</div><div data-automation-id="icon" tabindex="0"><span><svg></svg></span></div></div>
    <div data-automation-id="multiselectInputContainer"><div data-automation-id="monikerSearchBoxFullscreen" data-automation-hiddensearch="true">
      <input enterkeyhint="search" data-automation-id="searchBox" placeholder="Search" aria-describedby="exp-${widget}" aria-required="false" data-uxi-widget-type="selectinput" data-uxi-multiselect-id="" id="selectInputId-${widget}" value="">
      <div data-automation-id="promptSelectionLabel"></div><div id="exp-${widget}" aria-hidden="true" data-automation-id="promptAriaInstruction">Expanded</div></div></div>
    <div data-uxi-widget-type="multiselectlist"><div data-automation-id="activeListContainer" aria-label="Options Expanded" role="listbox" tabindex="-1"><div role="presentation">
      ${rows
        .map(
          (r, i) => `<div data-automation-id="menuItem" role="option" aria-label="${r} not checked" aria-selected="false"><div data-automation-id="promptLeafNode" data-uxi-multiselect-id="${widget}">
          <input id="r-${widget}-${i}" type="radio" data-automation-id="radioBtn" value="" tabindex="-1"><div data-automation-id="promptOption" data-automation-label="${r}">${r}</div></div></div>`
        )
        .join('')}
    </div></div></div>
    ${withDone ? '<div><button type="button"><span>Done</span></button></div>' : ''}
  </div></div>`;
  document.body.appendChild(dlg);
  const close = () => dlg.remove();
  dlg.querySelector('button')?.addEventListener('click', close);
  dlg.querySelector('[data-automation-id="icon"]')!.addEventListener('click', close);
  return dlg;
}

/** The page's own box of that prompt (behind the dialog). */
function promptBox(label: string, widget: string, required = true): void {
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div data-automation-id="formField-${widget}"><label for="in-${widget}">${label}${required ? '<abbr>*</abbr>' : ''}</label>
      <div data-automation-id="multiSelectContainer" id="${widget}"><div data-automation-id="multiselectInputContainer"><div data-automation-id="monikerSearchBox">
      <input placeholder="Search" ${required ? 'aria-required="true"' : ''} data-uxi-widget-type="selectinput" data-uxi-multiselect-id="${widget}" data-automation-id="searchBox" id="in-${widget}" value="">
      </div></div></div></div>
     <button data-automation-id="pageFooterNextButton" type="button">Save and Continue</button>`
  );
}

describe("V5-155 Workday's full-screen picker", () => {
  it('its Search box and rows are no questions: only the page\'s own "Field of Study" is read', async () => {
    promptBox('Field of Study', 'w1');
    const dlg = pickerDialog('Field of Study', 'w1', ['Molecular Biology', 'Molecular Genetics', 'Computer Science']);
    const labels = readFormSync(document).map((r) => r.field.label);
    expect(labels).toContain('Field of Study');
    expect(labels).not.toContain('Expanded');
    expect(labels.filter((l) => /search/i.test(l))).toEqual([]);
    const scan = await readForm(document, { harvest: false });
    expect([...scan.refs.values()].some((r) => dlg.contains(r.el))).toBe(false);
  });

  it('found, its own Search box, closed with "Done"', async () => {
    promptBox('Field of Study', 'w1');
    const dlg = pickerDialog('Field of Study', 'w1', ['Computer Science']);
    expect(openPromptDialogs(document)).toEqual([dlg]);
    expect(promptDialogOf(dlg.querySelector('[role="option"]'))).toBe(dlg);
    expect(promptDialogSearch(dlg)?.id).toBe('selectInputId-w1');
    expect(await closePromptDialog(dlg)).toBe(true);
    expect(dlg.isConnected).toBe(false);
    expect(openPromptDialogs(document)).toEqual([]);
  });

  it('no "Done": its X closes it', () => {
    const dlg = pickerDialog('Type to Add Skills', 'w2', ['Python'], false);
    expect(pressPromptDone(dlg)).toBe(true);
    expect(dlg.isConnected).toBe(false);
  });

  it('two left open (Campbell\'s "no Next"): both closed before the page is looked at', async () => {
    promptBox('Field of Study', 'w1');
    promptBox('Type to Add Skills', 'w2', false);
    pickerDialog('Field of Study', 'w1', ['Computer Science']);
    pickerDialog('Type to Add Skills', 'w2', ['Python']);
    expect(openPromptDialogs(document).length).toBe(2);
    expect(await closeStrayLists(document)).toBe(true);
    expect(openPromptDialogs(document)).toEqual([]);
  });
});

describe('V5-156 Ashby success and blocked boxes', () => {
  it('Crosswalk Health: the "Success" box is the thank-you, whatever its words', () => {
    document.body.innerHTML = `<div class="ashby-application-form-success-container" role="status" data-highlight="positive"><h2>Success</h2>
      <p>Thank you for your interest in Crosswalk Health! Our team is reviewing applications and will be in touch if there is a fit.</p></div>`;
    expect(submitState(document)).toMatchObject({ kind: 'confirmed', submitThere: false });
    expect(submitState(document).text).toMatch(/^Success/);
  });

  it('such words on a page with no form and no Submit left: confirmed', () => {
    document.body.innerHTML = `<main><h1>Thanks!</h1><p>Thank you for your interest in Payscale. We will be in touch soon about next steps for this role.</p></main>`;
    expect(submitState(document)).toMatchObject({ kind: 'confirmed' });
  });

  it('Assured: "We couldn\'t submit your application" is a refusal, after Submit and in place of the form', () => {
    document.body.innerHTML = `<div class="ashby-application-form-blocked-application-container" data-highlight="warning"><h2>We couldn't submit your application</h2>
      <p>No need to apply to every role, we have got you covered. Our team reviews every application for all of our open roles.</p></div>`;
    expect(submitState(document)).toMatchObject({ kind: 'errors', blocked: true });
    expect(submitState(document).text).toMatch(/^We couldn't submit your application/);
    expect(classifyPage(document).blocked).toMatch(/No need to apply to every role/);
  });

  it('the same words in an alert over the form', () => {
    document.body.innerHTML = `<form><label for="n">Name</label><input id="n" value="Pat Lee"><label for="e">Email</label><input id="e" type="email" value="pat@outlook.com">
      <div role="alert">We couldn't submit your application. No need to apply to every role, we have got you covered.</div><button type="submit">Submit Application</button></form>`;
    expect(submitState(document)).toMatchObject({ kind: 'errors', blocked: true });
  });

  it('an ordinary error is no refusal', () => {
    document.body.innerHTML = `<form><label for="n">Name</label><input id="n" value=""><div role="alert">Name is required.</div><button type="submit">Submit Application</button></form>`;
    expect(submitState(document).blocked).toBeUndefined();
  });
});

describe('V5-157 the site still at work after Submit', () => {
  const form = (button: string) =>
    `<form><h2>Apply</h2><label for="n">Full name</label><input id="n" value="Pat Lee"><label for="e">Email</label><input id="e" type="email" value="pat@outlook.com">
     <label for="p">Phone</label><input id="p" value="3025369348"><p>By applying you agree to our privacy policy and the processing of your data for this application.</p>${button}</form>`;

  it('Payscale: a blank page with a spinner', () => {
    document.body.innerHTML = '<div class="spinner" role="progressbar"></div>';
    expect(submitState(document)).toMatchObject({ kind: 'other', loading: true });
  });

  it('Workable: "Submitting…"', () => {
    document.body.innerHTML = form('<button type="submit" disabled>Submitting…</button>');
    expect(submitBusy(document)).toBe(true);
    expect(submitState(document)).toMatchObject({ kind: 'other', loading: true });
  });

  it('Rippling: the switched-off "Apply" with its spinner', () => {
    document.body.innerHTML = form('<button type="submit" disabled><span>Apply</span><span data-testid="spinner" aria-label="Loading..."></span></button>');
    expect(submitBusy(document)).toBe(true);
    expect(submitState(document)).toMatchObject({ kind: 'other', loading: true });
  });

  it('a busy Apply that still counts as there: form + loading (the runner does not press it again)', () => {
    document.body.innerHTML = form('<button type="submit" aria-busy="true"><span>Apply</span><span class="loading-spinner"></span></button>');
    expect(submitState(document)).toMatchObject({ kind: 'form', submitThere: true, loading: true });
  });

  it('an ordinary Submit is not busy', () => {
    document.body.innerHTML = form('<button type="submit">Submit Application</button>');
    expect(submitBusy(document)).toBe(false);
    expect(submitState(document).loading).toBeUndefined();
  });
});

describe('V5-158 every cookie box is tried (TrustArc after a "Cookie Preferences" link)', () => {
  it('the "Ok" of the TrustArc sheet is pressed', async () => {
    document.body.innerHTML = `<footer><a href="#" class="cookie-preferences-link">Cookie Preferences</a></footer>
      <main><h1>Account Executive</h1><p>Join the Playlist team.</p></main>
      <div id="truste-consent-track"><div id="truste-consent-content"><span>We use cookies to improve your experience on our site.</span>
        <button id="truste-consent-required">Required Only</button><button id="truste-consent-button">Ok</button></div></div>`;
    let pressed = false;
    document.getElementById('truste-consent-button')!.addEventListener('click', () => {
      pressed = true;
      document.getElementById('truste-consent-track')!.remove();
    });
    expect(classifyPage(document).cookieBanner).toBe(true);
    expect(await pageAct(document, { act: 'cookies' })).toMatchObject({ done: true, label: 'Ok' });
    expect(pressed).toBe(true);
  });
});

describe('V5-159 a removed Workday job page is closed', () => {
  it('Blattner: "The page you are looking for doesn\'t exist."', () => {
    document.body.innerHTML = `<main><h2>Oops!</h2><p>The page you are looking for doesn't exist.</p><a href="/">Search for Jobs</a></main>`;
    expect(classifyPage(document).closed).toBe(true);
  });
});

describe('V5-160 Workday questionnaire question in the <legend>', () => {
  it('Northrop Grumman: the question, never the button name', () => {
    document.body.innerHTML = `<div data-automation-id="primaryQuestionnaire"><fieldset><legend><div id="rich-label863"><div data-automation-id="richText"><p><b>Have you been suspended or debarred (or proposed to be suspended or debarred) from doing business with any governmental entity, including a state, federal or international entity?</b><abbr title="required">*</abbr></p></div></div></legend>
      <div><div><div><button aria-haspopup="listbox" type="button" value="" aria-label=" Select One Required" name="d0311a3e6ad110019f20da3b262f0003" id="primaryQuestionnaire--d0311a3e6ad110019f20da3b262f0003">Select One</button><input type="text" value=""></div></div></div></fieldset></div>`;
    const refs = readFormSync(document);
    const q = refs.find((r) => r.el.getAttribute('name') === 'd0311a3e6ad110019f20da3b262f0003')!;
    expect(q.field.label).toMatch(/^Have you been suspended or debarred/);
    expect(q.field.required).toBe(true);
    expect(refs.map((r) => r.field.label)).not.toContain('d0311a3e6ad110019f20da3b262f0003');
  });
});

describe('V5-161 Workday asks for an account to complete the application', () => {
  it('Pitney Bowes: "You must create a new password below to complete your application"', () => {
    document.body.innerHTML = `<div role="dialog"><h2>Congratulations!</h2><p>One more step! Your application is not complete! You must create a new password below to complete your application.</p>
      <label for="e">Email Address</label><input id="e" type="email" value="pat@outlook.com">
      <label for="p1">Password</label><input id="p1" type="password"><label for="p2">Verify Password</label><input id="p2" type="password">
      <button type="button">Create Account</button></div>`;
    const st = submitState(document);
    expect(st.kind).toBe('account');
    expect(st.text).toMatch(/create a new password below to complete your application/);
  });

  it('the thank-you that only OFFERS an account is still a thank-you', () => {
    document.body.innerHTML = `<div><h2>Congratulations!</h2><p>Your application has successfully been submitted. Creating an account enables you to see your application status.</p>
      <label for="p1">Password</label><input id="p1" type="password"></div>`;
    expect(submitState(document).kind).toBe('confirmed');
  });
});

describe('V5-162 the calendar is closed with its OK', () => {
  it('a Workday-like calendar with OK', async () => {
    const days = Array.from({ length: 31 }, (_, i) => `<button type="button" data-automation-id="datePickerDay">${i + 1}</button>`).join('');
    document.body.innerHTML = `<input id="d" value="12/07/2026"><div data-automation-id="datePickerPopup" role="dialog"><div>December 2026</div><div role="grid">${days}</div><button type="button">OK</button></div>`;
    document.querySelector('[role="dialog"] > button')!.addEventListener('click', () => document.querySelector('[role="dialog"]')!.remove());
    expect(findCalendar(document)).not.toBeNull();
    await closeCalendar(document);
    expect(findCalendar(document)).toBeNull();
  });
});
