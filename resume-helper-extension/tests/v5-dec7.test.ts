// @vitest-environment happy-dom
/**
 * V5-108…V5-113: fixes from the 2026-12-07 run (Greenhouse "Yay!" confirmation, Workday step 1 loop, Workday
 * "Autofill with Resume", sign-in ways, "How Did You Hear About Us?").
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { attachVerified, uploadError } from '../src/autofill/filler';
import { nextStep, snapshotHtml } from '../src/autofill/content';
import { classifyPage, pageAct, pageErrors, submitState, uploadsBusy, workdayBlankStep, workdayBusy } from '../src/autofill/page-kind';
import { readForm } from '../src/autofill/reader';
import { isSourceQuestion, uploadPurpose } from '../src/autofill/rules';

beforeEach(() => {
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
});

describe('V5-108 Greenhouse confirmation with its own words (Nearform "Yay!")', () => {
  const page = () => {
    history.replaceState(null, '', '/embed/job_app/confirmation?for=nearform&token=7619114003');
    document.body.innerHTML = `<main><h1>Yay!</h1><p>You’ve submitted your application.</p><p>Thanks for your interest in a position with Nearform.</p>
      <p>Check your inbox for next steps! For now, best of luck.</p><a href="#">View more jobs at Nearform</a><a href="#">Back to job post</a></main>`;
  };

  it('is "confirmed", never "confirm your email" (its "check your inbox" is no link to click)', () => {
    page();
    expect(submitState(document).kind).toBe('confirmed');
  });

  it('"You’ve submitted your application" (curly apostrophe) is a thank-you text', () => {
    page();
    expect(classifyPage(document).kind).toBe('submitted');
  });

  it('a confirmation address with no words we know: still confirmed when no form and no Submit are left', () => {
    history.replaceState(null, '', '/embed/job_app/confirmation?for=acme');
    document.body.innerHTML = '<main><h1>Woohoo!</h1><p>We got it. Talk soon.</p></main>';
    expect(submitState(document).kind).toBe('confirmed');
  });
});

/** Workday's upload box while it uploads (snapshot Capital One 2026-12-07). */
const WD_UPLOADING = (name: string) => `<div data-automation-id="formField-resume"><div><div data-automation-id="ariaLive"><div data-automation-id="ariaLiveMessage" aria-atomic="true" aria-live="polite" role="alert">${name} loading</div></div>
  <div data-automation-id="file-upload-item-name">${name}</div><div>130.6 KB</div><div data-automation-id="file-loading-dots" style="width:30px;height:8px"><div></div><div></div></div></div></div>`;

describe('V5-109 Workday "Resume.pdf loading" is its progress, not an error (it reloaded the page: back to step 1)', () => {
  it('the error reader ignores it; the page counts as still uploading', () => {
    document.body.innerHTML = WD_UPLOADING('Brian Carl Rogers Resume.pdf');
    expect(uploadError(document.body)).toBe('');
    expect(uploadsBusy(document)).toBe(true);
  });

  it('the upload is attached, not "the site did not take the file"', async () => {
    document.body.innerHTML = `<div data-automation-id="formField-resume" role="group"><label>Upload a file</label><div class="zone"><input type="file" id="f"></div></div>`;
    const input = document.getElementById('f') as HTMLInputElement;
    input.addEventListener('change', () => {
      const name = input.files![0]!.name;
      document.querySelector('[role="group"]')!.innerHTML = WD_UPLOADING(name);
    });
    const r = await attachVerified(input, new File(['x'], 'Brian Carl Rogers Resume.pdf', { type: 'application/pdf' }));
    expect(r.error).toBeUndefined();
    expect(r.attached).toBe(true);
  });
});

const WD_FRAME = (active: number, body: string) => `<div data-automation-id="applyFlowPage"><a data-automation-id="backToJobPosting" href="#">Back to Job Posting</a><h2>On-Site Applications Engineer</h2>
  <div data-automation-id="progressBar">${['My Information', 'My Experience', 'Application Questions', 'Review']
    .map((s, i) => `<div data-automation-id="${i === active ? 'progressBarActiveStep' : 'progressBarInactiveStep'}">${s}</div>`)
    .join('')}</div><h2>Step</h2><p>* Indicates a required field</p>${body}
  <div data-automation-id="pageFooter"><button data-automation-id="pageFooterNextButton" disabled>Save and Continue</button></div></div>`;

describe('V5-110 a Workday step that is not drawn yet is "loading" and knows its step (never reloaded past step 1)', () => {
  it('an empty "Application Questions" step: loading, step 2', () => {
    document.body.innerHTML = WD_FRAME(2, '');
    expect(workdayBlankStep(document)).toBe(true);
    const info = classifyPage(document);
    expect(info).toMatchObject({ kind: 'unknown', loading: true, step: 2 });
  });

  it('a drawn step is not blank', () => {
    document.body.innerHTML = WD_FRAME(0, '<div data-automation-id="formField-city"><label for="c">City</label><input id="c" type="text"></div>');
    expect(workdayBlankStep(document)).toBe(false);
    expect(classifyPage(document).step).toBe(0);
  });
});

describe('V5-111 sign-in ways: the email one is chosen (never Google / Apple)', () => {
  it('"Sign in with Google / Apple / email": choose_login, and the email button is clicked', async () => {
    document.body.innerHTML = `<main><h2>Sign In</h2><button id="g">Sign in with Google</button><button id="a">Sign in with Apple</button><button id="e">Sign in with email</button></main>`;
    let clicked = '';
    for (const b of Array.from(document.querySelectorAll('button'))) b.addEventListener('click', () => (clicked = b.id));
    const info = classifyPage(document);
    expect(info.kind).toBe('choose_login');
    expect(await pageAct(document, { act: 'email-way' })).toMatchObject({ done: true, label: 'Sign in with email' });
    expect(clicked).toBe('e');
  });

  it('a lone "Continue with email" without other ways is not a choice page', () => {
    document.body.innerHTML = `<main><h2>Welcome</h2><button>Continue with email</button></main>`;
    expect(classifyPage(document).kind).not.toBe('choose_login');
  });
});

describe('V5-112 Workday "Start Your Application": Autofill with Resume', () => {
  it('its button is pressed, not Apply Manually', async () => {
    document.body.innerHTML = `<div role="dialog"><h2>Start Your Application</h2><a role="button" data-automation-id="autofillWithResume" id="auto">Autofill with Resume</a>
      <a role="button" data-automation-id="applyManually" id="man">Apply Manually</a></div>`;
    let clicked = '';
    for (const b of Array.from(document.querySelectorAll('a'))) b.addEventListener('click', () => (clicked = b.id));
    expect(await pageAct(document, { act: 'manual' })).toMatchObject({ done: true, label: 'Autofill with Resume' });
    expect(clicked).toBe('auto');
  });
});

describe('V5-114 Workday greys out "Save and Continue" while it saves / draws a step (Flowserve, Las Vegas Sands: "Step 3: no Next button")', () => {
  const MY_INFO = '<div data-automation-id="formField-city"><label for="c">City</label><input id="c" type="text" value="Miami"></div>';
  const MY_EXP = '<div data-automation-id="formField-jobTitle"><label for="j">Job Title</label><input id="j" type="text"></div>';

  it('a greyed-out footer button or the loading page is "busy", a greyed-out Submit is not', () => {
    document.body.innerHTML = WD_FRAME(1, MY_INFO);
    expect(workdayBusy(document)).toBe(true);
    (document.querySelector('[data-automation-id="pageFooterNextButton"]') as HTMLButtonElement).disabled = false;
    expect(workdayBusy(document)).toBe(false);
    document.body.insertAdjacentHTML('beforeend', '<div data-automation-id="applyFlowLoadingPage"><div></div></div>');
    expect(workdayBusy(document)).toBe(true);
    document.body.innerHTML = WD_FRAME(3, '').replace('Save and Continue', 'Submit');
    expect(workdayBusy(document)).toBe(false);
  });

  it('the loading page over the old step: Auto bid waits ("loading"), never fills the old fields', () => {
    document.body.innerHTML = WD_FRAME(1, MY_INFO + MY_INFO.replace(/"c"/g, '"c2"') + MY_INFO.replace(/"c"/g, '"c3"')) + '<div data-automation-id="applyFlowLoadingPage"></div>';
    expect(classifyPage(document)).toMatchObject({ kind: 'unknown', loading: true, step: 1 });
  });

  it('waits for the button, clicks it, and returns only when the next step is drawn (not while the old one still shows)', async () => {
    document.body.innerHTML = WD_FRAME(1, `<div id="step">${MY_INFO}</div>`);
    const btn = document.querySelector('[data-automation-id="pageFooterNextButton"]') as HTMLButtonElement;
    setTimeout(() => (btn.disabled = false), 600); // Workday finished saving
    btn.addEventListener('click', () => {
      // the steps bar moves at once; the old fields stay under the loading page; the new step comes 1 s later
      const bar = document.querySelector('[data-automation-id="progressBar"]')!;
      bar.children[1]!.setAttribute('data-automation-id', 'progressBarCompletedStep');
      bar.children[2]!.setAttribute('data-automation-id', 'progressBarActiveStep');
      btn.disabled = true;
      document.body.insertAdjacentHTML('beforeend', '<div data-automation-id="applyFlowLoadingPage"></div>');
      setTimeout(() => {
        document.getElementById('step')!.innerHTML = MY_EXP;
        document.querySelector('[data-automation-id="applyFlowLoadingPage"]')!.remove();
        btn.disabled = false;
      }, 1000);
    });
    const r = await nextStep(document, 5000);
    expect(r).toMatchObject({ clicked: true, moved: true, label: 'Save and Continue' });
    expect(document.getElementById('j')).not.toBeNull();
    expect(workdayBusy(document)).toBe(false);
  }, 15_000);

  it('still greyed out after the wait: "busy", not "no button"', async () => {
    document.body.innerHTML = WD_FRAME(2, MY_INFO);
    expect(await nextStep(document, 300)).toMatchObject({ clicked: false, busy: true, submit: false });
  });
});

describe('V5-119 Workday "wrong email or password" (Kaleris): a refused sign-in, with its "Create Account" link to try', () => {
  it('is a sign-in page with bad_login, and "Create Account" is the sign-up link that is clicked', async () => {
    document.body.innerHTML = `<div role="dialog"><h2>Sign In</h2>
      <div data-automation-id="errorMessage" role="alert">You may have entered the wrong email address or password or your account might be locked.</div>
      <label for="em">Email Address*</label><input id="em" type="text" data-automation-id="email" value="jane@example.com">
      <label for="pw">Password*</label><input id="pw" type="password" data-automation-id="password" value="x">
      <button data-automation-id="signInSubmitButton">Sign In</button>
      <p>Don't have an account yet? <button data-automation-id="createAccountLink" id="ca">Create Account</button></p>
      <button data-automation-id="forgotPasswordLink">Forgot your password?</button></div>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'signin', accountError: 'bad_login' });
    let clicked = '';
    document.getElementById('ca')!.addEventListener('click', () => (clicked = 'create'));
    expect(await pageAct(document, { act: 'to-signup' })).toMatchObject({ done: true, label: 'Create Account' });
    expect(clicked).toBe('create');
  });
});

describe('V5-121 Workday Submit (Clio): "X.pdf successfully uploaded" is no error; "Congratulations! … has successfully been submitted" is', () => {
  it('the review page with the upload note: no error ("Submit did not go through" came 1 s after Submit)', () => {
    document.body.innerHTML = `<div data-automation-id="applyFlowPage"><h2>Review</h2>
      <div data-automation-id="ariaLive" style="display:block"><div data-automation-id="ariaLiveMessage" aria-atomic="true" aria-live="polite" role="alert">Brian Carl Rogers Resume.pdf successfully uploaded</div></div>
      <div data-automation-id="file-upload-item-name">Brian Carl Rogers Resume.pdf</div>
      <div data-automation-id="pageFooter"><button data-automation-id="pageFooterNextButton" disabled>Submit</button></div></div>`;
    expect(pageErrors(document)).toBe('');
    expect(submitState(document).kind).not.toBe('errors');
    // a real upload error is still one
    document.querySelector('[data-automation-id="ariaLiveMessage"]')!.textContent = 'The file could not be uploaded';
    expect(pageErrors(document)).toContain('could not be uploaded');
  });

  it('the thank-you box that offers an account (email, password, verify password): submitted / confirmed', () => {
    history.replaceState(null, '', '/en-US/cliocareersite?Job_Application_ID=ca651fd4');
    document.body.innerHTML = `<main><h2>149 JOBS FOUND</h2><a href="#">Technical Trainer</a></main>
      <div role="dialog"><h2>Congratulations!</h2><p>Your application has successfully been submitted.</p>
      <p>Creating an account enables you to see your application status or change your contact info.</p>
      <label for="e">Email Address*</label><input id="e" type="text" value="jane@example.com" disabled>
      <label for="p1">Password*</label><input id="p1" type="password"><label for="p2">Verify New Password*</label><input id="p2" type="password">
      <button data-automation-id="createAccountSubmitButton">Create Account</button></div>`;
    expect(classifyPage(document).kind).toBe('submitted');
    expect(submitState(document).kind).toBe('confirmed');
  });

  it('a real sign-up page is still a sign-up page', () => {
    document.body.innerHTML = `<h2>Create Account</h2><label for="e">Email Address*</label><input id="e" type="email">
      <label for="p1">Password*</label><input id="p1" type="password"><label for="p2">Verify New Password*</label><input id="p2" type="password"><button>Create Account</button>`;
    expect(classifyPage(document).kind).toBe('signup');
  });
});

describe('V5-122 a Yes/No list whose options did not show the first time it was opened (Greenhouse Conga)', () => {
  /** React-Select like Greenhouse's; `lazy`: the first press does nothing (its menu came too late). */
  const select = (lazy: number) => {
    document.body.innerHTML = `<form><div class="select__container"><label id="q-label" for="q">Are you related to anyone to who works at Conga?<span aria-hidden="true">*</span></label>
      <div class="select-shell"><div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>
      <div class="select__input-container"><input class="select__input" id="q" role="combobox" aria-expanded="false" aria-haspopup="true" aria-labelledby="q-label" aria-required="true" type="text" value=""></div></div></div></div></div></form>`;
    const input = document.getElementById('q') as HTMLInputElement;
    const shell = document.querySelector('.select-shell')!;
    let presses = 0;
    input.addEventListener('mousedown', () => {
      if (++presses <= lazy || shell.querySelector('.select__menu')) return;
      shell.insertAdjacentHTML('beforeend', '<div class="select__menu"><div role="listbox"><div role="option" class="select__option">Yes</div><div role="option" class="select__option">No</div></div></div>');
    });
    input.addEventListener('keydown', (e) => (e as KeyboardEvent).key === 'Escape' && shell.querySelector('.select__menu')?.remove());
  };

  it('is opened once more and read as a Yes / No list (never a "type to search" box)', async () => {
    select(1);
    const ref = [...(await readForm(document)).refs.values()][0]!;
    expect(ref.field.kind).toBe('single_choice');
    expect(ref.field.options?.map((o) => o.t)).toEqual(['Yes', 'No']);
  });

  it('a list that never opens stays a search box (then the service reads it again without typing)', async () => {
    select(99);
    const ref = [...(await readForm(document)).refs.values()][0]!;
    expect(ref.field.kind).toBe('search_choice');
  });
});

describe('V5-123 Workday "Create Account" that ignores script clicks (Nebraska Blue, Kaleris, Postman)', () => {
  /** Like the snapshot: a click layer over a hidden submit button; script clicks only restyle it, real ones send. */
  const form = () => {
    document.body.innerHTML = `<div><h2>Create Account</h2><form>
      <label for="e">Email Address*</label><input id="e" type="text" data-automation-id="email" aria-required="true">
      <label for="p1">Password*</label><input id="p1" type="password" data-automation-id="password" autocomplete="new-password">
      <label for="p2">Verify New Password*</label><input id="p2" type="password" data-automation-id="verifyPassword" autocomplete="new-password">
      <input id="c" type="checkbox" data-automation-id="createAccountCheckbox"><label for="c">I understand and acknowledge the terms of use.</label>
      <div data-automation-id="noCaptchaWrapper"><div><div><div aria-label="Create Account" role="button" tabindex="0" data-automation-id="click_filter" id="layer"></div>
      <button type="submit" data-automation-id="createAccountSubmitButton" tabindex="-2" aria-hidden="true">Create Account</button></div></div></div></form>
      <button data-automation-id="signInLink">Sign In</button></div>`;
    document.querySelector('form')!.addEventListener('submit', (e) => e.preventDefault());
    const layer = document.getElementById('layer')!;
    layer.addEventListener('click', () => layer.classList.add('css-focus-ring')); // the page changes, nothing is sent
    let real = 0;
    const trusted = {
      click: async () => {
        real++;
        document.body.innerHTML = '<h2>Verify your account</h2><p>We sent a verification email. Check your email to activate your account.</p>';
      },
      insertText: async (el: HTMLInputElement, t: string) => void (el.value = t)
    };
    return { trusted, realClicks: () => real };
  };

  it('a script click that only restyles the page is not taken for "done": the real click is made, once', async () => {
    const { trusted, realClicks } = form();
    const r = await pageAct(document, { act: 'signup', email: 'jane@example.com', password: 'Secret#123abc' }, trusted as never);
    expect(r).toMatchObject({ done: true, label: 'Create Account' });
    expect(realClicks()).toBe(1);
    expect(document.body.textContent).toContain('verification email');
  }, 20_000);

  it('a form that never reacts: "did not react", not done (no account is remembered for it)', async () => {
    form();
    const r = await pageAct(document, { act: 'signup', email: 'jane@example.com', password: 'Secret#123abc' }, undefined);
    expect(r.done).toBe(false);
    expect(r.error).toContain('did not react');
  }, 30_000);

  it('snapshots never hold the typed password', () => {
    form();
    (document.getElementById('p1') as HTMLInputElement).setAttribute('value', 'Secret#123abc');
    const html = snapshotHtml(document);
    expect(html).not.toContain('Secret#123abc');
    expect(html).toContain('••••••');
  });
});

describe('V5-113 "How Did You Hear About Us?" and the cover letter box', () => {
  it('source questions are known', () => {
    for (const l of ['How Did You Hear About Us?', 'How did you hear about this job?', 'Source', 'Where did you find this position?', 'Referral source']) expect(isSourceQuestion(l)).toBe(true);
    for (const l of ['Resource management experience', 'Open source contributions', 'Country']) expect(isSourceQuestion(l)).toBe(false);
  });

  it('Greenhouse "Attach" boxes: told apart by their name (cover_letter / resume)', () => {
    expect(uploadPurpose({ label: 'Attach', hint: 'cover_letter .pdf,.doc Cover Letter* Attach Dropbox' })).toBe('cover');
    expect(uploadPurpose({ label: 'Attach', hint: 'resume .pdf,.doc Resume/CV* Attach Dropbox' })).toBe('resume');
  });
});
