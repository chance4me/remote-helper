// @vitest-environment happy-dom
/**
 * V8-35 — Submit pressed, nothing happens (Greenhouse and others, reported 2026-12-30: "when extension click
 * submit button but there is no effect. but when I click manually the application submitted"). There is no log
 * of it — the run was on another computer — so this is fixed where the weakness is: one click was sent, "clicked
 * ✓" was reported whatever happened, and the job then waited for a thank-you page that never came.
 *
 * Submit is now pressed until the PAGE REACTS — a click, a real click (Chrome's own), a real Enter on the button,
 * and last the form's own submit with that button as its submitter. Each way is tried only while nothing at all
 * has happened (another address, the button gone / busy / renamed, a new message, the page redrawn, or the form's
 * submit event firing), so a page that does take the first press is never pressed twice. A page that ignores
 * every way says so instead of reporting a sent application.
 */
import { describe, expect, it, vi } from 'vitest';
import { submitForm } from '../src/autofill/page-kind';

/** A Greenhouse-like application form: the real submit button of a real form. */
function form(opts: { onClick?: (e: Event) => void; disabled?: boolean } = {}) {
  document.title = 'Apply | Greenhouse';
  document.body.innerHTML = `<main>
    <form id="application-form">
      <label for="first_name">First Name *</label><input id="first_name" value="Brian">
      <label for="email">Email *</label><input id="email" value="b@outlook.com">
      <p>Fill out the form below to apply. We will be in touch about the next steps once the team has read it.</p>
      <button type="submit" id="submit_app" ${opts.disabled ? 'disabled' : ''}>Submit Application</button>
    </form>
  </main>`;
  const btn = document.getElementById('submit_app') as HTMLButtonElement;
  if (opts.onClick) btn.addEventListener('click', opts.onClick);
  return btn;
}

describe('V8-35 Submit is pressed until the page reacts', () => {
  it('presses once when the site takes the first press', async () => {
    let clicks = 0;
    const btn = form({
      onClick: () => {
        clicks++;
        btn.disabled = true;
        btn.textContent = 'Submitting…';
      },
    });
    const r = await submitForm(document);
    expect(r).toMatchObject({ clicked: true, label: 'Submit Application' });
    expect(clicks).toBe(1);
  });

  it('the form really being sent counts, even when the page shows nothing of it', async () => {
    let clicks = 0;
    form({ onClick: () => clicks++ });
    let sent = 0;
    document.getElementById('application-form')!.addEventListener('submit', (e) => {
      e.preventDefault(); // the site sends it itself and leaves the page as it is
      sent++;
    });
    const r = await submitForm(document);
    expect(r.clicked).toBe(true);
    expect(sent).toBe(1);
    expect(clicks).toBe(1);
  });

  it('goes on to the next way when the click is swallowed, and the form\u2019s own submit gets it through', async () => {
    let swallowed = 0;
    form({
      onClick: (e) => {
        swallowed++;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
    });
    let sent = 0;
    document.getElementById('application-form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      sent++;
    });
    const r = await submitForm(document);
    expect(r.clicked).toBe(true);
    expect(swallowed).toBeGreaterThanOrEqual(1);
    expect(sent).toBe(1);
  });

  it('says so when the page does not react to any way', async () => {
    document.title = 'Apply | Greenhouse';
    document.body.innerHTML = `<main>
      <p>Fill out the form below to apply. We will be in touch about the next steps once the team has read it.</p>
      <div role="button" tabindex="0" id="fake">Submit Application</div>
    </main>`;
    const r = await submitForm(document);
    expect(r.clicked).toBe(false);
    expect(r.error).toMatch(/did not react at all/);
    expect(r.label).toBe('Submit Application');
  }, 30_000);

  it('waits for a Submit button that is greyed out for a moment', async () => {
    const btn = form({ disabled: true });
    setTimeout(() => {
      btn.disabled = false;
      btn.addEventListener('click', () => {
        btn.disabled = true;
        btn.textContent = 'Submitting…';
      });
    }, 1200);
    const r = await submitForm(document);
    expect(r).toMatchObject({ clicked: true, label: 'Submit Application' });
  }, 20_000);

  it('a real click is used when Chrome can give one, and the page reacts to it', async () => {
    const btn = form();
    const trusted = {
      click: vi.fn(async () => {
        btn.disabled = true;
        btn.textContent = 'Submitting…';
        return true;
      }),
      insertText: async () => true,
    };
    const r = await submitForm(document, trusted);
    expect(r.clicked).toBe(true);
    expect(trusted.click).toHaveBeenCalledTimes(1);
  });
});
