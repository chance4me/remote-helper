// @vitest-environment happy-dom
/**
 * V5-139 Cloudflare's box (Rippling, 2026-12-07). Rippling draws the box when Apply is pressed, inside a closed
 * shadow root: no frame can be found, only its answer input `cf-turnstile-response` (empty until the box is passed)
 * inside the box. A box Cloudflare keeps hidden (drawn only when needed) is no box. Its frame (other sites) and its
 * full-page check also count as Cloudflare's. Next.js's hidden page-title announcement (role="alert", "Apply -
 * Senior Software Engineer") is never the site's error: it ended both Rippling jobs with "Submit did not go through".
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyPage, cloudflareBox, pageErrors, submitState, visibleCaptcha } from '../src/autofill/page-kind';
import { siteLabel } from '../src/bid/plan';

const rect = (w: number, h: number) => () => ({ x: 0, y: 0, top: 0, left: 0, right: w, bottom: h, width: w, height: h, toJSON: () => ({}) }) as DOMRect;
const TOKEN = '0.Zx9' + 'q'.repeat(400);
/** A frame showing this address at this size (set as a property: the test page never loads it over the network). */
function frameAt(f: HTMLIFrameElement, src: string, w: number, h: number) {
  Object.defineProperty(f, 'src', { value: src });
  f.getBoundingClientRect = rect(w, h);
}
const FIELDS = `<label>First name <input name="first" value="Jane"></label><label>Last name <input name="last" value="Doe"></label>
  <label>Email <input type="email" name="email" value="jane@outlook.com"></label>`;

beforeEach(() => {
  document.title = '';
  document.body.innerHTML = '';
  history.replaceState(null, '', '/proshop/jobs/e3c4b91f/apply?step=application');
});

/** Rippling's form right after Apply (as its snapshot shows it): Cloudflare's box, Next.js's announcer. */
function rippling(opts: { token?: string; boxHeight?: number } = {}) {
  document.title = 'Apply - Senior Software Engineer';
  document.body.innerHTML = `<form onsubmit="return false">${FIELDS}
      <div id="turnstile-container"><div id="cf-box"><div></div><input type="hidden" name="cf-turnstile-response" id="cf-chl-widget-cyxqr_response" value="${opts.token ?? ''}"></div></div>
      <button data-testid="Apply" type="submit">Apply</button></form>
    <next-route-announcer><p aria-live="assertive" id="__next-route-announcer__" role="alert" style="position:absolute;width:1px;height:1px;overflow:hidden">Apply - Senior Software Engineer</p></next-route-announcer>`;
  document.getElementById('cf-box')!.getBoundingClientRect = rect(545, opts.boxHeight ?? 65);
}

describe("V5-139 Cloudflare's box on the page", () => {
  it("Rippling after Apply: the box waiting = captcha, Cloudflare's; the page title read aloud is no error", () => {
    rippling();
    expect(cloudflareBox(document)).toBe(true);
    expect(visibleCaptcha(document)).toBe(true);
    expect(pageErrors(document)).toBe('');
    expect(submitState(document)).toEqual({ kind: 'captcha', captcha: true, cloudflare: true, submitThere: true });
  });

  it('passed (its answer filled): read as the form again, still marked as a CAPTCHA form', () => {
    rippling({ token: TOKEN });
    expect(submitState(document)).toMatchObject({ kind: 'form', captcha: true, cloudflare: true });
  });

  it('kept hidden by Cloudflare (drawn only when needed): no box, no CAPTCHA', () => {
    rippling({ boxHeight: 0 });
    expect(cloudflareBox(document)).toBe(false);
    const st = submitState(document);
    expect(st.kind).toBe('form');
    expect(st.captcha).toBeUndefined();
    expect(st.cloudflare).toBeUndefined();
  });

  it("a real message in a role=\"alert\" box still counts; Next.js's announcer never does", () => {
    rippling({ boxHeight: 0 });
    document.body.insertAdjacentHTML('beforeend', '<div role="alert">Phone is required</div>');
    expect(pageErrors(document)).toBe('Phone is required');
    expect(submitState(document)).toMatchObject({ kind: 'errors', text: 'Phone is required' });
  });

  it("Cloudflare's frame (other sites) is Cloudflare's; a reCAPTCHA is not", () => {
    document.body.innerHTML = `<form>${FIELDS}<div class="cf-turnstile"><iframe></iframe></div><button type="submit">Submit application</button></form>`;
    frameAt(document.querySelector('iframe')!, 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x', 300, 65);
    expect(submitState(document)).toMatchObject({ kind: 'captcha', cloudflare: true });

    document.body.innerHTML = `<form>${FIELDS}<div class="g-recaptcha"><iframe></iframe></div><button type="submit">Submit application</button></form>`;
    frameAt(document.querySelector('iframe')!, 'https://www.google.com/recaptcha/api2/anchor?k=abc', 304, 78);
    const st = submitState(document);
    expect(st.kind).toBe('captcha');
    expect(st.cloudflare).toBeUndefined();
  });

  it("Cloudflare's full-page check is Cloudflare's; another \"are you human\" page is not", () => {
    document.title = 'Just a moment...';
    document.body.innerHTML = `<main><h1>ats.rippling.com</h1><p>Verify you are human by completing the action below.</p>
      <p>ats.rippling.com needs to review the security of your connection before proceeding.</p></main>
      <footer><div>Ray ID: 8c1f2a3b4c5d6e7f</div><div>Performance &amp; security by Cloudflare</div></footer>`;
    expect(classifyPage(document)).toMatchObject({ kind: 'captcha', cloudflare: true });

    document.title = 'Security check';
    document.body.innerHTML = '<h1>Are you a robot?</h1><p>Press and hold the button.</p>';
    const info = classifyPage(document);
    expect(info.kind).toBe('captcha');
    expect(info.cloudflare).toBeUndefined();
  });

  it("the notification's site name", () => {
    expect(siteLabel('https://ats.rippling.com/proshop/jobs/e3c4b91f/apply')).toBe('Rippling');
    expect(siteLabel('https://job-boards.greenhouse.io/acme/jobs/1')).toBe('Greenhouse');
    expect(siteLabel('https://careers.acme.com/jobs/1')).toBe('acme.com');
    expect(siteLabel('')).toBe('Auto bid');
  });
});
