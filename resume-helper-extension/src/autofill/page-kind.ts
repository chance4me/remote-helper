/**
 * PAGE CHECK (Auto bid): what is this page, and the few actions that lead from a job page to the
 * application form — Apply, "Apply Manually", cookie banner, sign in, create account, verification code, resend.
 * The application's own Submit button is pressed only by `submitForm` below (Auto bid, when "Submit by itself" is on).
 */
import { isPlaceholderOption } from 'resume-helper-shared';
import { deepQueryAll, humanClick, isOwnUi, isVisible, pressKey, setNativeValue, sleep, textOf, waitFor } from './dom-util';
import type { Trusted } from './filler';
import { closePromptDialog, openPromptDialogs, readFormSync } from './reader';

export type PageKind = 'form' | 'job' | 'job_list' | 'choose_method' | 'choose_login' | 'signin' | 'signup' | 'verify_code' | 'email_sent' | 'captcha' | 'submitted' | 'unknown';

export interface PageInfo {
  kind: PageKind;
  /** Form fields (not counting sign-in boxes). */
  fields: number;
  passwords: number;
  /** A message the site shows about the account ("already exists", "wrong password", "verify your email first",
   *  reset: "You need to reset your password due to an administrator request", bad_link: the emailed verification
   *  link was refused, Workday "Invalid Token" after it was opened). */
  accountError?: 'exists' | 'bad_login' | 'unverified' | 'reset' | 'bad_link';
  /** Text of the button that would be clicked ("Apply now"; on a job list: the entry of the job). */
  label?: string;
  /** (job_list) The list does not have the job (its title is on no entry). */
  listMiss?: boolean;
  /** (job_list) Other entries with the same title (the same job in other places): the first is taken. */
  listSame?: number;
  /** (job_list) Job links on the page. */
  listCount?: number;
  /** A "Send code" button is there (the code is sent only when it is pressed). */
  needsSend?: boolean;
  /** Characters the code boxes take (one box per character, or the box's max length). */
  codeLength?: number;
  cookieBanner?: boolean;
  /**
   * (unknown pages) The page is still being drawn: almost no text yet, or a spinner / "Loading…" is shown.
   * Single-page apps (Ashby, Lever, Workday, BambooHR…) load the form after the page itself: wait, then reload.
   */
  loading?: boolean;
  /** (unknown pages) The site says the job is closed / no longer there. */
  closed?: boolean;
  /** The site refuses an application from this person (Ashby: "We couldn't submit your application"): its words. */
  blocked?: string;
  /**
   * (unknown pages only) What the page did show: its buttons and headings. Written in the job's line when Auto bid
   * gives up on it ("no form fields and no Apply button"), so the page can be recognized without opening it again.
   */
  shown?: { buttons: string[]; headings: string[]; fields?: string[] };
  /** Workday: the step its steps bar shows (0 = the first). A reload of a later step starts the application over. */
  step?: number;
  /**
   * It is Cloudflare's check: a click on its box may be all it needs (you are called for it). On a captcha page: the
   * whole page is Cloudflare's check; on another page (sign-in, sign-up…): the unsolved box shown is Cloudflare's.
   */
  cloudflare?: boolean;
  /** (any page but captcha) An unsolved CAPTCHA box is shown on it (a sign-in / sign-up page with its own box). */
  captchaBox?: boolean;
  /**
   * (form pages) The page is the LAST step of creating the account, not the application: the site asks for the
   * name / phone before it lets the person in ("Almost there! Please provide your name to set up your account",
   * UKG 2026-12-30). It is filled like a form, but it belongs to the account step and its button is
   * "Create account".
   */
  accountStep?: boolean;
  /** Some page text (for the log; never contains field values). */
  title: string;
}

export type PageAction =
  | { act: 'apply' }
  /** A list of the company's open jobs: open the entry with this title. */
  | { act: 'open-job'; title: string }
  | { act: 'manual' }
  | { act: 'email-way' }
  | { act: 'cookies' }
  | { act: 'to-signup' }
  | { act: 'to-signin' }
  | { act: 'signin'; email: string; password: string }
  | { act: 'signup'; email: string; password: string }
  /** `submit`: the code was asked for after the application's Submit: press the form's Submit again when there is no Verify button. */
  | { act: 'code'; code: string; submit?: boolean }
  | { act: 'send-code' }
  | { act: 'resend' };

export interface ActResult {
  done: boolean;
  label?: string;
  error?: string;
}

// ---------------------------------------------------------------- words

const APPLY_RE = /^(apply|apply now|apply here|apply today|apply online|apply for (this )?(job|position|role|opportunity)|apply to (this )?(job|position|role)|apply (directly )?(on|at|via) (the )?(company|employer|hiring company)(['’]s)? (site|website|career site|careers site|careers page|page)|apply directly|start (your |my )?application|begin application|i'?m interested|submit (your )?(application|resume|cv)|apply with (your )?(resume|cv))$/i;
const NOT_APPLY_RE = /linkedin|indeed|glassdoor|ziprecruiter|easy apply|autofill|orion|save|share|refer|email|alert|similar|sign ?in|log ?in|google|facebook|apple/i;
const MANUAL_RE = /^(apply|continue|proceed|start) manually\b|^manual(ly)? appl(y|ication)$|^fill (out|in) (the )?(form|application)( manually)?$|^enter (my )?(information|details) manually$/i;
/** Workday "Start Your Application": "Autofill with Resume" is chosen (the resume is uploaded, the site pre-fills). */
const AUTOFILL_RESUME_RE = /^autofill (with|from) (my |your )?(resume|cv|r[eé]sum[eé])$/i;
const AUTOFILL_RESUME_IDS = ['autofillWithResume'];
/** Dayforce's flow page (…/apply?flowSelection=true): one button, "Use my profile", and nothing else on it. */
const PROFILE_WAY_RE = /^(use|apply with|continue with) (my|your) (saved )?profile( (information|data|details))?$|^use (my )?profile$/i;
/** jobdiva's "Register with Us" (2026-12-07): "Start with my resume" (the site reads the resume and pre-fills its steps). */
const START_RESUME_RE = /^(start|begin|continue|register|sign up) with (my |your |a )?(resume|cv|r[eé]sum[eé])$/i;
/** "Sign in with email" among Google / Apple / LinkedIn buttons (Workday and others): the email way is ours. */
const EMAIL_WAY_RE = /^((sign|log) ?in|sign ?up|continue|register|create (an |your )?account|get started)( with)? (your |an )?e-?mail( address)?$|^(use|with) (your |an )?e-?mail( address)?( instead)?$|^e-?mail( address)?$/i;
const EMAIL_WAY_IDS = ['SignInWithEmailButton', 'signInWithEmailButton', 'signInWithEmail', 'createAccountWithEmail'];
const OTHER_WAY_RE = /google|apple|linked ?in|facebook|microsoft|indeed|github|sso|single sign/i;
// ("Create one now." — Dayforce's sign-in page, with its full stop)
const SIGNUP_LINK_RE =
  /^(create (an |your |new )?account|sign up|register( now)?|new user\??|don'?t have an account\??( sign up| create one| register)?|create account here|join now|create one( now)?)\.?$/i;
const SIGNIN_LINK_RE = /^(sign in|log ?in|already have an account\??( sign in| log in)?|back to sign in|sign in here|existing user\??)$/i;
const SIGNUP_BTN_RE = /^(create (an |my )?account|register|sign up|create|continue|next|submit|create account and continue)$/i;
const SIGNIN_BTN_RE = /^(sign in|log ?in|login|continue|next|submit|sign in to continue)$/i;
const CODE_BTN_RE = /^(verify|verify (code|email|account)|submit|continue|confirm|next|done|validate)$/i;
const SEND_CODE_RE = /^(send|get|email( me)?|request)( a| the| my)?( verification| security| one[- ]time)? (code|passcode|pin)$/i;
const RESEND_RE = /resend|send (it )?again|send (a )?new (code|link|email)|didn'?t (get|receive)|request a new (code|link)/i;
const COOKIE_RE = /^(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree( and close)?|got it|ok(ay)?|accept and close|i accept|consent)$/i;

/** (page text is read with ’ turned into ', so "You’ve submitted" matches too) */
export const TEXT_SUBMITTED =
  /thank(s| you) for (applying|your application|submitting)|application submitted\b|application (was |has been |has |is )?(successfully )?(been )?(submitted|received|sent)|we('ve| have) (successfully )?received your application|your application is complete|application (is )?completed?[!.]|you('ve| have) (successfully |now )?(applied|submitted (your|an|the|this) application)\b|successfully (applied|submitted)\b|submission (was )?(received|successful)/i;
/**
 * The site says this application is in ALREADY (received before): Lever's "already-received" page after a second
 * Submit of the same posting ("Your application was already submitted. … We received your previous application on
 * December 7, 2026", 2026-12-07), "You've already applied to this job". Not "If you have already applied, …".
 */
export const TEXT_ALREADY =
  /\bapplication (was |has |had |is )?already (been )?(submitted|received|sent)\b|\balready (received|got|have) your application\b|\breceived your (previous|earlier|prior|last) application\b|(?<!\bif )\byou('ve| have)? already (applied|submitted (your|an|the|this) application)\b/i;
export const TEXT_EMAIL_SENT =
  /check your (email|inbox|mail)|verify your (email|e-mail|account)|verification (email|e-mail|link) (has been |was )?sent|we('ve| have)? (just )?sent (you )?an? (email|e-mail|link|verification)|activate your account|confirm your (email|e-mail)( address)?|activation (email|link)|sent a (verification|confirmation|activation) (email|link)/i;
/**
 * "Are you human" words. (Cloudflare's full-page check: "Verify you are human by completing the action below",
 * "Verifying you are human. This may take a few seconds", "… needs to review the security of your connection
 * before proceeding", "Performing security verification"; jobdiva's own box: "Quick security check. Please confirm
 * you're human to continue.")
 */
const TEXT_CAPTCHA =
  /verify(ing)? (that )?you('re| are) (a )?human|confirm (that )?you('re| are) (a )?human|verif(y|ies|ying) (that )?you('re| are) not a (ro)?bot|are you a robot|press (and|&) hold|i'?m not a robot|security check|checking your browser|review the security of your connection|performing security verification/i;
/** (never the link words "Already registered? Sign in": a question is no message) */
const TEXT_EXISTS =
  /already (exists|in use|taken|associated)|already registered\b(?!\s*[?:])|account (with this|for this) email|email (address )?is already|user already|already used by (a |an )?(candidate|user|applicant|account)/i;
const TEXT_BAD_LOGIN = /(invalid|incorrect|wrong|not recogni[sz]ed)\b.{0,30}\b(email|password|credentials|username|user ?name|sign ?in|login)|(email|password|credentials).{0,20}(invalid|incorrect|wrong|do(es)? not match)|sign ?in failed|unable to sign in|account (is )?locked/i;
/**
 * The emailed verification link was refused: Workday's sign-in page after the link ("/login/error": "Invalid Token",
 * Stryker 2026-12-07). Its "Invalid Token" right above "Email Address" was read as "invalid … email" = wrong password.
 */
const TEXT_BAD_LINK =
  /\binvalid (verification |activation |confirmation )?(token|link)\b|\b(token|verification link|activation link|confirmation link|link) (is |was |has )?(invalid|expired|no longer valid|already (been )?used)\b|\b(token|link) has expired\b/gi;
export const TEXT_CLOSED =
  /no longer (accepting (applications|candidates)|available|open|active|posted|exists?)|(job|position|posting|role|opening|vacancy|requisition)( you('re| are) looking for)? (is |has been |was )?(closed|filled|expired|removed|deleted|unpublished|archived|not (found|available))|(job|position|posting|page)( you('re| are) (looking|searching) for)? (not found|doesn'?t exist|does not exist|no longer exists|could not be found|cannot be found|can'?t be found)|applications? (are |is )?(now )?closed|not accepting applications|this job (posting )?(has )?expired|^\s*(404|page not found)\b/i;
const TEXT_LOADING = /^(loading|please wait|one moment|just a moment)\b|\bloading\.\.\.|loading…/i;
/** The site locked the password and wants it reset first (Workday: "You need to reset your password due to an administrator request. Click Forgot Password to continue."). */
export const TEXT_RESET_PASSWORD =
  /((need|have|required) to|must) (reset|change|update) your password|reset your password (due to|before|to continue)|password (has )?expired|password reset (is )?required|click (on )?forgot (your )?password to continue/i;
const TEXT_UNVERIFIED =/(verify|confirm|activate) your (email|e-mail|account) (before|first|to continue)|not (yet )?(been )?verified|(email|account) (is )?not (yet )?(verified|activated|confirmed)/i;

// ---------------------------------------------------------------- helpers

const CLICKABLE_SEL = 'button, a[href], a[role="button"], [role="button"], input[type="submit"], input[type="button"], [data-automation-id]';
/** A design system's own button tag: <ignite-button> (UKG), <sl-button>, <mwc-button>, <ion-button>, <ui5-button>. */
const CUSTOM_BUTTON_TAG = /^[a-z0-9]+(-[a-z0-9]+)*-(button|btn|link)$/i;

function clickables(doc: Document): Element[] {
  const out = deepQueryAll(doc, CLICKABLE_SEL);
  // A custom button tag with a CLOSED shadow root hides its real <button> from every query: then the tag itself is
  // the button. (An open one needs nothing here: deepQueryAll reaches inside it, and labelHost finds the words.)
  for (const el of deepQueryAll(doc, '*')) {
    if (CUSTOM_BUTTON_TAG.test(el.tagName) && !el.shadowRoot && !el.querySelector('button, a[href], [role="button"]')) out.push(el);
  }
  return out.filter((e) => !isOwnUi(e) && isVisible(e) && !(e as HTMLButtonElement).disabled && e.getAttribute('aria-disabled') !== 'true');
}

/** The custom element a shadow-DOM element is drawn inside, or null when it is in the page itself. */
function shadowHostOf(el: Element): Element | null {
  const root = el.getRootNode?.() as (Node & { host?: Element }) | undefined;
  return (root && root !== el.ownerDocument && root.host) || null;
}

/**
 * The element whose words name this button. A design system draws its button as a custom element with the real
 * <button> inside a shadow root and the words left outside it, in a slot (UKG's Ignite:
 * `<ignite-button>Apply now</ignite-button>`). The inner button — the one this engine finds and clicks — then has
 * no text at all, so the words are read from the custom element around it. Before this, UKG job pages (Ignite)
 * ended as "no form fields and no Apply button" although their "Apply now" was right there (2026-12-29).
 */
function labelHost(el: Element): Element {
  if (textOf(el)) return el;
  for (let h = shadowHostOf(el); h; h = shadowHostOf(h)) if (textOf(h)) return h;
  return el;
}

/**
 * Where a button sits in the PAGE: one drawn inside a shadow root is placed by the custom element around it, since
 * `closest` never crosses that boundary (a <button> inside <spl-button> inside the page footer is in the footer).
 */
export function inPage(el: Element): Element {
  let e = el;
  for (let h = shadowHostOf(e); h; h = shadowHostOf(h)) e = h;
  return e;
}

export function labelOfButton(el: Element): string {
  const e = labelHost(el);
  return (textOf(e) || (e as HTMLInputElement).value || e.getAttribute('aria-label') || e.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
}

/** A button's name for the log ("Sign In"; a click layer is named by its button's words, not "Submit"). */
function buttonName(b: Element, fallback: string): string {
  return labelOfButton(b) || fallback;
}

/**
 * A button's words without the decoration around them: arrows and punctuation ("Apply Now »", "Apply!"), and the
 * note sites add for a new tab ("Apply (opens in a new window)"). APPLY_RE / MANUAL_RE match the whole label, so
 * without this an "Apply Now »" button is no Apply button at all.
 */
export function plainLabel(label: string): string {
  return label
    .replace(/\s*\((?:opens?|will open)[^)]*\)\s*$/i, '')
    .replace(/^[\s\u2190-\u21ff\u25b6\u27a1«»‹›<>|•·—–-]+|[\s\u2190-\u21ff\u25b6\u27a1«»‹›<>|•·—–!.…]+$/g, '')
    .trim();
}

/** (a design system's icon tag too: UKG's <ukg-icon> inside its "Apply now" button, <sl-icon>, <ion-icon>…) */
const ICON_SEL =
  'svg, i, [aria-hidden="true"], [class*="icon"], [class*="Icon"], [class*="ICON"], ukg-icon, ignite-icon, sl-icon, ion-icon, mwc-icon, md-icon, material-icon';

/**
 * A button's words without its icon's. A font icon carries its own name as text (Material Symbols:
 * `<span class="material-icons">badge</span>`), so the whole label reads "badge Apply now" and matches no rule.
 * '' when the button has no icon in it.
 */
function wordsWithoutIcons(el: Element): string {
  const host = labelHost(el);
  if (!host.querySelector(ICON_SEL)) return '';
  const copy = host.cloneNode(true) as Element;
  copy.querySelectorAll(ICON_SEL).forEach((n) => n.remove());
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Do this button's words match `re`? Its plain words count too (decoration, a new-tab note, an icon's name). */
export function labelMatches(el: Element, re: RegExp, not?: RegExp): boolean {
  const t = labelOfButton(el);
  if (!t.length || t.length > 60 || (not && not.test(t))) return false;
  if (re.test(t) || re.test(plainLabel(t))) return true;
  const plain = wordsWithoutIcons(el);
  return !!plain && (re.test(plain) || re.test(plainLabel(plain)));
}

function findButton(doc: Document, re: RegExp, opts: { not?: RegExp; within?: Element | null; auto?: string[] } = {}): Element | null {
  for (const id of opts.auto ?? []) {
    const el = deepQueryAll(doc, `[data-automation-id="${id}"]`).find((e) => isVisible(e));
    if (el) return el;
  }
  const root = opts.within ?? null;
  const list = clickables(doc).filter((e) => (!root || root.contains(e)) && labelMatches(e, re, opts.not));
  // the page's own content first: a "Sign In" / "Login" in its top bar is a last choice
  return list.find((e) => !inPageBar(e)) ?? list[0] ?? null;
}

/**
 * "Start with my resume" on a register / apply page: a real button, or a card's title (jobdiva draws a plain div card,
 * no button role: "Start with my resume" over a line of help; the click on its title reaches the card). Before this,
 * the false CAPTCHA stopped every jobdiva job ahead of this page; it would then have been "no application form".
 */
function resumeChoice(doc: Document): Element | null {
  const b = findButton(doc, START_RESUME_RE);
  if (b) return b;
  for (const el of deepQueryAll(doc, 'div, span, p, h2, h3, h4, h5, strong, label')) {
    if (el.children.length || isOwnUi(el)) continue;
    const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (t.length <= 40 && START_RESUME_RE.test(t) && isVisible(el) && !inPageBar(el)) return el;
  }
  return null;
}

/** In the page's top bar / menu / footer (Workday's "Sign In" in the top bar, a "Login" in the site menu). */
function inPageBar(e: Element): boolean {
  return !!e.closest('header, nav, footer, [role="banner"], [role="navigation"], [role="menubar"], [data-automation-id="header"], [data-automation-id^="utilityButton"]');
}

/**
 * The account form's own button (Sign In / Create Account), never one of the page's top bar. Thomson Reuters
 * (Workday, 2026-12-07): its top bar has a "Sign In" button too, it came first in the page and was pressed four times
 * instead of the form's ("Could not sign in"). Workday hides the form's real button under a click layer: then that
 * button is returned (the click goes to its layer; the form's own submit uses the button).
 */
function accountButton(doc: Document, re: RegExp, auto: string[], not: RegExp, near: Element | null): Element | null {
  for (const id of auto) {
    for (const el of deepQueryAll(doc, `[data-automation-id="${id}"]`)) {
      if (isOwnUi(el)) continue;
      if (isVisible(el)) return el;
      const layer = clickTarget(el);
      if (layer !== el && isVisible(layer)) return el;
    }
  }
  const list = clickables(doc).filter((e) => {
    const t = labelOfButton(e);
    return t.length > 0 && t.length <= 60 && re.test(t) && !not.test(t) && !inPageBar(e);
  });
  const form = near?.closest('form') ?? null;
  // in the boxes' own form; else the first one after the boxes; else any outside the top bar
  return (form && list.find((e) => form.contains(e))) || (near && list.find((e) => !!(near.compareDocumentPosition(e) & 4))) || list[0] || null;
}

/** Workday puts a transparent "click_filter" layer over its buttons: the click must hit that layer. */
function clickTarget(el: Element): Element {
  const filter = el.parentElement?.querySelector('[data-automation-id="click_filter"]');
  return filter ?? el;
}

export async function click(el: Element, trusted?: Trusted): Promise<void> {
  const doc = el.ownerDocument;
  const look = () => `${doc.location.href}|${doc.body.innerHTML.length}`;
  const before = look();
  const t = clickTarget(el);
  humanClick(t);
  if (t !== el && el.isConnected && look() === before) humanClick(el);
  if (!trusted) return void (await sleep(150));
  // pages that ignore script clicks (Workday sign-in): a real click on the same spot — only when NOTHING changed,
  // so a form is never sent twice
  const changed = await waitFor(() => look() !== before, 1500, 150);
  if (!changed && el.isConnected) await trusted.click(t);
}

/**
 * Press a form's own button (Create Account, Sign In) until the FORM reacts (`reacted`: the page moved, the form
 * went away, or the site shows a new message), not merely until something on the page changed: Workday's sign-up
 * (Postman, Kaleris, Nebraska Blue 2026-12-07) ignores script clicks while its page still changes a little (focus,
 * styles), so the real click was never made and "Account creation did not go through". One way after another, each
 * given a few seconds: script click, real click on its click layer, real click on the button, the form's own submit.
 */
export async function pressUntil(el: Element, reacted: () => boolean, trusted?: Trusted, waitMs = 4000): Promise<boolean> {
  const t = clickTarget(el);
  const ways: Array<() => unknown> = [() => humanClick(t)];
  if (trusted) {
    ways.push(() => trusted.click(t));
    if (t !== el) ways.push(() => trusted.click(el));
  } else if (t !== el) ways.push(() => humanClick(el));
  ways.push(() => {
    // (a click layer found by its own name: the form's submit button under it)
    const btn = el instanceof HTMLButtonElement ? el : el.parentElement?.querySelector('button[type="submit"]');
    const form = btn?.closest('form');
    if (form && btn instanceof HTMLButtonElement && btn.type === 'submit') form.requestSubmit(btn);
  });
  for (const way of ways) {
    if (reacted()) return true;
    try {
      await way();
    } catch {
      /* the next way */
    }
    if (await waitFor(() => reacted(), waitMs, 200)) return true;
  }
  return reacted();
}

/**
 * The account form reacted: another address, fewer password boxes, the password box emptied or drawn again, a new
 * message, or a code / email page. A message that was on the page BEFORE the press is no reaction (Stryker
 * 2026-12-07: Workday's "Invalid Token" stood there already, the cookie banner closed, and that counted as the
 * site's answer, so Sign In was never really pressed).
 */
function formReacted(doc: Document): () => boolean {
  const url = doc.location.href;
  const pw0 = passwordInputs(doc);
  const typed = pw0.filter((p) => p.value !== '');
  const errs = pageErrors(doc);
  const text0 = pageText(doc);
  const said = (text: string) => [TEXT_EMAIL_SENT.test(text) ? 'sent' : '', TEXT_CODE.test(text) ? 'code' : '', accountError(text) ?? ''].filter(Boolean);
  const said0 = said(text0);
  return () => {
    if (doc.location.href !== url) return true;
    const pw = passwordInputs(doc);
    if (pw.length < pw0.length) return true;
    // the site emptied the password (it refused it) or drew the form again
    if (typed.some((p) => !p.isConnected || p.value === '')) return true;
    const e = pageErrors(doc);
    if (e && e !== errs) return true;
    const text = pageText(doc);
    if (Math.abs(text.length - text0.length) <= 40) return false;
    return said(text).some((s) => !said0.includes(s));
  };
}

const visibleInputs = (doc: Document, sel: string) => deepQueryAll<HTMLInputElement>(doc, sel).filter((e) => !isOwnUi(e) && isVisible(e) && !e.disabled && !e.readOnly);

function passwordInputs(doc: Document): HTMLInputElement[] {
  return visibleInputs(doc, 'input[type="password"]');
}

function emailInput(doc: Document): HTMLInputElement | null {
  const list = visibleInputs(doc, 'input:not([type]), input[type="email"], input[type="text"]');
  return (
    list.find((i) => i.type === 'email') ??
    list.find((i) => /e-?mail|username|user ?name|login/i.test(`${i.name} ${i.id} ${i.getAttribute('autocomplete') ?? ''} ${i.getAttribute('data-automation-id') ?? ''} ${i.getAttribute('aria-label') ?? ''} ${i.placeholder} ${(i.labels?.[0] && textOf(i.labels[0])) || ''}`)) ??
    null
  );
}

const USER_NAME_RE = /user ?name|\buser ?id\b|login ?id|\blogin\b/i;

function boxWords(i: HTMLInputElement): string {
  return `${i.name} ${i.id} ${i.getAttribute('autocomplete') ?? ''} ${i.getAttribute('data-automation-id') ?? ''} ${i.getAttribute('aria-label') ?? ''} ${i.placeholder} ${(i.labels?.[0] && textOf(i.labels[0])) || ''}`;
}

/**
 * The boxes of a sign-up form. A site asks for the email twice ("Email Address", "Re-enter Email Address") and may
 * want a user name of its own beside it (Taleo's "New User Registration": User Name, Password, Re-enter Password,
 * Email Address, Re-enter Email Address). Before this only ONE box was filled — the first that looked like an email,
 * which on Taleo was the User Name box — so Cognizant's registration came back with 'The value entered in the field
 * "User Name" is invalid' and no email at all (2026-12-29).
 */
function accountBoxes(doc: Document): { emails: HTMLInputElement[]; user: HTMLInputElement | null; passwords: HTMLInputElement[] } {
  const list = visibleInputs(doc, 'input:not([type]), input[type="email"], input[type="text"]');
  const passwords = passwordInputs(doc);
  let emails = list.filter((i) => i.type === 'email' || /e-?mail/i.test(boxWords(i)));
  let user = list.find((i) => !emails.includes(i) && USER_NAME_RE.test(boxWords(i))) ?? null;
  // a form that only asks for a "username" means the email by it (most sign-in / sign-up forms)
  if (!emails.length && user) [emails, user] = [[user], null];
  return { emails, user, passwords };
}

/**
 * The user name a site wants beside the email. The email's own name is used, so it is the same on every site and the
 * person can sign in later ("brian.rogers.722@outlook.com" → "brian.rogers.722"); Taleo refuses spaces and :><() in it.
 */
export function userNameFor(email: string): string {
  const name = (email.split('@')[0] ?? '').replace(/[\s:<>()]+/g, '').slice(0, 100);
  return name.length >= 3 ? name : email.replace(/[\s:<>()@]+/g, '').slice(0, 100) || 'candidate';
}

/**
 * Which password rule printed on the page the job-site password breaks, in the person's words, or null. Taleo
 * (Cognizant, 2026-12-29): "Passwords must be at least 6 characters, no more than 32 and must contain 1 letter and
 * no more than 2 identical consecutive characters. Password cannot contain the username." A password that breaks one
 * of these is refused by the site with no sign of which rule it was, so it is said before the form is sent.
 */
export function passwordProblem(text: string, password: string, user: string): string | null {
  const min = /at least (\d+) characters/i.exec(text);
  if (min && password.length < Number(min[1])) return `it is shorter than ${min[1]} characters`;
  const max = /(?:no more than|at most|maximum of|up to) (\d+) characters(?! ?[,.]? ?(?:in a row|identical|consecutive))/i.exec(text);
  if (max && password.length > Number(max[1])) return `it is longer than ${max[1]} characters`;
  if (/must contain (?:at least )?\d+ letter|at least one letter|(?:one|a) (?:upper|lower)case letter/i.test(text) && !/[a-z]/i.test(password)) {
    return 'it has no letter in it';
  }
  if (/must contain (?:at least )?\d+ (?:number|digit)|at least one (?:number|digit)/i.test(text) && !/\d/.test(password)) return 'it has no number in it';
  const run = /no more than (\d+) identical consecutive/i.exec(text);
  if (run && new RegExp(`(.)\\1{${Number(run[1])}}`).test(password)) return `it has more than ${run[1]} identical characters in a row`;
  if (/password cannot contain the (?:user ?name|login)/i.test(text) && user.length >= 3 && password.toLowerCase().includes(user.toLowerCase())) {
    return `it contains the user name (${user})`;
  }
  return null;
}

/** The password rules as the page prints them, for the job's line ('' when it prints none). */
function passwordRuleText(doc: Document): string {
  const m = /passwords? (?:must|cannot|can not|should|needs? to|has to)[^.!?]*[.!?]/i.exec(pageText(doc));
  return (m?.[0] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Code boxes: one "code" input, or 4–8 one-character boxes in a row. */
export function codeInputs(doc: Document): HTMLInputElement[] {
  const all = visibleInputs(doc, 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])');
  const single = all.filter((i) => {
    if (i.getAttribute('autocomplete') === 'one-time-code') return true;
    const t = `${i.name} ${i.id} ${i.placeholder} ${i.getAttribute('aria-label') ?? ''} ${i.getAttribute('data-automation-id') ?? ''} ${(i.labels?.[0] && textOf(i.labels[0])) || ''}`;
    return /\b(otp|passcode|pin|one[- ]?time|verification ?code|security ?code|access ?code|code)\b/i.test(t) && !/zip|postal|promo|coupon|country|area|referral|discount/i.test(t);
  });
  // Greenhouse: only the FIRST of its 8 one-character boxes is labelled "Security code" (security-input-0); the others
  // have no label. The whole code went into that one box ("Incorrect security code"): its row of boxes is the code.
  const first = single[0];
  if (first && first.maxLength === 1) {
    const row = all.filter((i) => i.maxLength === 1 && i.parentElement === first.parentElement);
    if (row.length >= 4 && row.length <= 8) return row;
  }
  if (single.length === 1) return single;
  const sameGroup = (list: HTMLInputElement[]) => list.every((b) => b.parentElement?.parentElement === list[0]!.parentElement?.parentElement || b.parentElement === list[0]!.parentElement);
  // one box per character, each labelled "code" (Greenhouse "security-input-0…7")
  if (single.length >= 4 && single.length <= 8 && sameGroup(single)) return single;
  const boxes = all.filter((i) => i.maxLength === 1);
  if (boxes.length >= 4 && boxes.length <= 8 && boxes.every((b) => b.parentElement?.parentElement === boxes[0]!.parentElement?.parentElement || b.parentElement === boxes[0]!.parentElement)) return boxes;
  return single.slice(0, 1);
}

async function typeInto(el: HTMLInputElement, value: string, trusted?: Trusted): Promise<boolean> {
  el.focus();
  humanClick(el);
  setNativeValue(el, value);
  el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
  el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await sleep(80);
  if (el.value === value) return true;
  if (trusted) {
    el.focus();
    el.select?.();
    await trusted.insertText(el, value);
    await sleep(120);
  }
  return el.value === value;
}

function pageText(doc: Document): string {
  return textOf(doc.body).slice(0, 30_000).replace(/[’‘]/g, "'");
}

const CAPTCHA_FRAME_RE = /recaptcha\/api2\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha/i;
const CLOUDFLARE_FRAME_RE = /challenges\.cloudflare\.com|turnstile/i;

/**
 * Clipped out of sight: inside (or itself) a box under 2 px wide or high whose overflow is hidden. jobdiva
 * (2026-12-07) keeps its "Quick security check" dialog, Cloudflare's box inside, in a 0 x 0 box with its overflow
 * hidden while Cloudflare checks by itself; the dialog only shows when a person is needed. Its words made every
 * jobdiva job a CAPTCHA page ("solve it, then press Again") although nothing was on screen.
 */
export function clippedAway(el: Element): boolean {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  if (!win) return false;
  // an absolutely placed box below: a static box with its overflow hidden does not clip it (only its containing block)
  let escapes = false;
  for (let p: Element | null = el; p && p !== doc.body && p !== doc.documentElement; p = p.parentElement) {
    const st = win.getComputedStyle(p);
    const clips = /hidden|clip|scroll|auto/.test(`${st.overflow} ${st.overflowX} ${st.overflowY}`);
    if (clips && !(escapes && (st.position || 'static') === 'static')) {
      const w = parseFloat(st.width);
      const h = parseFloat(st.height);
      if ((Number.isFinite(w) && w < 2) || (Number.isFinite(h) && h < 2)) return true;
    }
    if (st.position === 'fixed') return false;
    if (st.position === 'absolute') escapes = true;
    else if (st.position && st.position !== 'static') escapes = false;
  }
  return false;
}

/** Really on screen: visible, and not clipped away. */
function onScreen(el: Element): boolean {
  return isVisible(el) && !clippedAway(el);
}

/** CAPTCHA frames drawn at a box's size (the invisible reCAPTCHA badge does not count). */
function captchaFrames(doc: Document, re: RegExp): HTMLIFrameElement[] {
  return Array.from(doc.querySelectorAll('iframe')).filter((f) => {
    // (the invisible reCAPTCHA's badge, 256 x 60, has no box for a person)
    if (!re.test(f.src || '') || /[?&]size=invisible\b/.test(f.src)) return false;
    const r = f.getBoundingClientRect();
    return isVisible(f) && r.width >= 120 && r.height >= 60 && !clippedAway(f);
  });
}

/**
 * The page SHOWS "are you human" words: in a box on screen, not only in a hidden or clipped one (jobdiva's dialog
 * waiting in a 0 x 0 box). The smallest box that says them is the one looked at.
 */
function captchaWordsShown(doc: Document): boolean {
  if (!doc.body) return false;
  const says = (e: Element) => TEXT_CAPTCHA.test((e.textContent ?? '').replace(/\s+/g, ' ').replace(/[’‘]/g, "'"));
  for (const e of Array.from(doc.body.getElementsByTagName('*'))) {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG)$/i.test(e.tagName) || isOwnUi(e)) continue;
    if ((e.textContent ?? '').length > 2000 || !says(e)) continue;
    if (Array.from(e.children).some(says)) continue; // a smaller box inside says them
    if (onScreen(e)) return true;
  }
  return false;
}

/**
 * Cloudflare's box (Turnstile) is on the page: its frame, or the box around its answer input. Rippling (2026-12-07)
 * draws the box inside a closed shadow root, so no frame can be found there: only its answer input
 * `cf-turnstile-response` is in the page, inside the box. A box Cloudflare keeps hidden (drawn only when needed)
 * does not count.
 */
export function cloudflareBox(doc: Document): boolean {
  if (captchaFrames(doc, CLOUDFLARE_FRAME_RE).length) return true;
  return Array.from(doc.querySelectorAll('input[name="cf-turnstile-response"]')).some((input) => {
    const box = input.parentElement;
    if (!box) return false;
    const r = box.getBoundingClientRect();
    return isVisible(box) && r.width >= 120 && r.height >= 40 && !clippedAway(box);
  });
}

export function visibleCaptcha(doc: Document): boolean {
  return captchaFrames(doc, CAPTCHA_FRAME_RE).length > 0 || cloudflareBox(doc);
}

/**
 * A page that is an "are you human" check is Cloudflare's: its box, its challenge script (full-page check "Just a
 * moment…", "Verify you are human"), its Turnstile script or answer input (any site's own box: Rippling, jobdiva…),
 * or its words ("Performance & security by Cloudflare").
 */
function cloudflarePage(doc: Document, text: string): boolean {
  return (
    cloudflareBox(doc) ||
    !!doc.querySelector('script[src*="/cdn-cgi/challenge-platform/"], script[src*="challenges.cloudflare.com"], input[name="cf-turnstile-response"], .cf-turnstile, [data-cf-turnstile]') ||
    /security by cloudflare|cloudflare ray id/i.test(text)
  );
}

/**
 * The answer box a CAPTCHA widget fills when it is solved (reCAPTCHA / hCaptcha textarea, Turnstile / Friendly
 * Captcha input), in the page itself. True = solved (by you, or a captcha helper extension), false = not yet, null =
 * the page has no such box (cannot tell).
 */
export function captchaSolved(doc: Document): boolean | null {
  const boxes = Array.from(
    doc.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
      'textarea[name="g-recaptcha-response"], textarea[name="h-captcha-response"], input[name="cf-turnstile-response"], input[name="frc-captcha-solution"]'
    )
  );
  if (!boxes.length) return null;
  return boxes.some((b) => b.value.trim().length > 20);
}

/**
 * The page itself is a privacy / consent notice standing in front of the job (Cognizant's careers site, 2026-12-29:
 * the job page never came, "Could not find the application form on this page ("Privacy Notice")"). Its accept button
 * is not in a cookie-looking box, so it is taken only when the page says what it is and has no form on it.
 */
const TEXT_NOTICE_PAGE =
  /^(privacy|cookie|data privacy|data protection)\s*(notice|policy|statement)$|^terms (of (use|service)|and conditions)$|^(candidate|applicant) privacy|^(data |applicant |candidate )?consent$|^data (privacy|protection) consent$/i;
/** ("I Confirm" is Taleo's: its careersection puts the Privacy Notice in front of the application form.) */
const NOTICE_ACCEPT_RE =
  /^(accept( all| and continue)?( cookies)?|agree( and continue)?|i (accept|agree|understand|confirm|consent)|confirm( and continue)?|acknowledge|continue|proceed|ok(ay)?|got it)$/i;

/** A page whose whole content is a consent text ("I have read and agree…", terms, a data-privacy consent). */
const TEXT_CONSENT_PAGE =
  /\bi (have read|agree|consent|accept|acknowledge)\b|\bterms (of (use|service)|and conditions)\b|\bprivacy (policy|notice|statement)\b|\bdata (privacy|protection)\b|\bconsent to (the|this|receive|my)\b|\bby (clicking|continuing|submitting)\b.{0,40}\b(agree|accept|consent)\b/i;
/** The button of such a page: only a real agreement word (never a bare "Continue" / "OK", which any page has). */
const AGREE_ONLY_RE = /^(accept( all| and continue)?|agree( and continue)?|i (accept|agree|consent|have read|understand|confirm|acknowledge)|acknowledge( and continue)?|confirm( and continue)?|accept and (continue|proceed))$/i;

function noticePage(doc: Document, fields: number): boolean {
  if (fields >= 2) return false;
  const heads = [doc.title, textOf(doc.querySelector('h1')), textOf(doc.querySelector('h2'))];
  if (heads.some((h) => TEXT_NOTICE_PAGE.test((h ?? '').replace(/\s+/g, ' ').trim()))) return true;
  // a page that is nothing but a consent text and its "I Agree" button, whatever its heading says (ADP after the
  // emailed code, 2026-12-30: the application went no further because nobody pressed it)
  const text = pageText(doc);
  return text.length < 8000 && TEXT_CONSENT_PAGE.test(text) && !!findButton(doc, AGREE_ONLY_RE, { not: NOT_APPLY_RE });
}

/**
 * The tick boxes of a consent page ("I have read and accept the Terms"), unticked: the Agree button does nothing
 * until they are ticked. Only boxes whose own words are about agreeing / reading / consenting.
 */
function consentBoxes(doc: Document): HTMLInputElement[] {
  return deepQueryAll(doc, 'input[type="checkbox"]')
    .filter((e): e is HTMLInputElement => e instanceof HTMLInputElement)
    .filter((e) => !isOwnUi(e) && isVisible(e) && !e.checked && !e.disabled)
    .filter((e) => {
      const near = `${textOf(e.closest('label, [class*="checkbox" i], li, div') ?? e.parentElement) } ${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('name') ?? ''}`;
      return TEXT_CONSENT_PAGE.test(near.replace(/\s+/g, ' ').slice(0, 600));
    });
}

/**
 * A consent page that asks WHERE the applicant lives before it shows anything (Jobvite's "Data Consent":
 * "Location of Residence and Language" with one list and a "Back" button — its consent text and its "I Accept"
 * are drawn only once the list is answered, so there was no accept button to press and nothing else on the page:
 * "Could not find the application form on this page ("Abrigo Careers") … buttons: Back, Powered by Jobvite"
 * (2026-12-30). The list is answered — the United States first, then the United Kingdom, then any English
 * entry — and the "I Accept" it draws is pressed.
 */
export function consentGate(doc: Document, fields: number): HTMLSelectElement | null {
  if (fields > 2 || doc.querySelector('input[type="password"], input[type="file"]')) return null;
  const sel = deepQueryAll(doc, 'select').find(
    (s): s is HTMLSelectElement => s instanceof HTMLSelectElement && !isOwnUi(s) && isVisible(s) && !s.multiple && s.options.length > 1
  );
  if (!sel) return null;
  // nothing chosen yet (its "Select your location of residence and language")
  const chosen = sel.selectedOptions[0];
  if (chosen && !isPlaceholderOption(textOf(chosen) || chosen.value, chosen.getAttribute('value'), sel.selectedIndex)) return null;
  const near = `${sel.getAttribute('aria-label') ?? ''} ${sel.name} ${sel.id} ${textOf(sel.closest('div, section, form') ?? sel).slice(0, 400)} ${doc.title} ${textOf(doc.querySelector('h1, h2'))}`;
  return /location of residence|country of residence|residence and language|data consent|select your (location|country|region)|language/i.test(near) ? sel : null;
}

/** The entry of a residence / language list to take: the United States, then the United Kingdom, then English. */
export function consentChoice(sel: HTMLSelectElement): HTMLOptionElement | null {
  const options = Array.from(sel.options).filter((o, i) => !isPlaceholderOption(textOf(o) || o.value, o.getAttribute('value'), i));
  const by = (re: RegExp) => options.find((o) => re.test(`${textOf(o)} ${o.value}`.replace(/\s+/g, ' ').trim()));
  return (
    by(/united states.*english|english.*united states/i) ??
    by(/\bunited states\b|\bu\.?s\.?a?\b/i) ??
    by(/united kingdom|\bu\.?k\.?\b|great britain/i) ??
    by(/english/i) ??
    options[0] ??
    null
  );
}

function cookieButton(doc: Document, fields = 2): Element | null {
  // every box that looks like a cookie banner, until one has an accept button: the first such box is often a menu link
  // ("Cookie Preferences" on Playlist, 2026-12-07), while TrustArc's sheet with its "Ok" came later and covered the
  // embedded form's Submit
  const banners = deepQueryAll(
    doc,
    '[id*="cookie" i], [class*="cookie" i], [id*="onetrust" i], [id*="consent" i], [class*="consent" i], [id^="truste" i], [id*="trustarc" i], [aria-label*="cookie" i]'
  ).filter((e) => !isOwnUi(e) && isVisible(e) && textOf(e).length < 3000);
  for (const banner of banners.slice(0, 20)) {
    const b = findButton(doc, COOKIE_RE, { within: banner, auto: ['legalNoticeAcceptButton'] });
    if (b) return b;
  }
  // the whole page is the notice: its accept / continue button, wherever it stands
  if (noticePage(doc, fields)) return findButton(doc, NOTICE_ACCEPT_RE, { not: NOT_APPLY_RE });
  return null;
}

function accountError(text: string): PageInfo['accountError'] {
  if (TEXT_EXISTS.test(text)) return 'exists';
  if (TEXT_UNVERIFIED.test(text)) return 'unverified';
  if (TEXT_RESET_PASSWORD.test(text)) return 'reset';
  // "Invalid Token" is about the emailed link, not the password: read without it ("Invalid Token Email Address *")
  const rest = text.replace(TEXT_BAD_LINK, ' ');
  if (TEXT_BAD_LOGIN.test(rest)) return 'bad_login';
  if (rest !== text) return 'bad_link';
  return undefined;
}

// ---------------------------------------------------------------- a list of the company's open jobs

const ROMAN: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5' };

/**
 * The words of a job title as compared: lowercase, "&" = "and", "Sr." = "senior", "II" = "2", signs and brackets
 * out ("Site Reliability Engineer [IC3]" = "site reliability engineer ic3", "Engineer - Backend" = "engineer backend").
 */
export function titleWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/\bsr\b\.?/g, 'senior')
    .replace(/\bjr\b\.?/g, 'junior')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => ROMAN[w] ?? w);
}

/** A title without its parts in brackets and what follows " - ", " | " or ", " ("Engineer (Remote)", "Engineer - US"). */
function titleCore(s: string): string {
  return titleWords(s.replace(/\(.*?\)|\[.*?\]/g, ' ').split(/\s[-–—|]\s|,\s|\s\/\s/)[0] ?? '').join(' ');
}

/**
 * How well a text names the job title: 1 = the same words; 0.9 = the same once ONE side's extra part (in brackets,
 * after " - " or ", ") is left out ("Site Reliability Engineer" for "Site Reliability Engineer [IC3]", "Software
 * Engineer (Remote, US)" for "Software Engineer"); 0 = another title ("Senior Software Engineer" is never "Software
 * Engineer", "Engineer, Frontend" never "Engineer, Backend").
 */
export function titleMatch(title: string, text: string): number {
  const t = titleWords(title).join(' ');
  const x = titleWords(text).join(' ');
  if (!t || !x) return 0;
  if (t === x) return 1;
  const tc = titleCore(title);
  const xc = titleCore(text);
  if ((tc === x && tc.includes(' ')) || (xc === t && xc.includes(' '))) return 0.9;
  return 0;
}

/** Links of job postings (Greenhouse /jobs/123, Lever and Ashby ids, Workday /job/…, Workable /j/…, gh_jid=…). */
const JOB_HREF_RE =
  /\/(jobs?|careers?|positions?|openings?|postings?|vacanc(?:y|ies)|opportunit(?:y|ies)|requisitions?|roles?|job-details?|details|apply|o|j|p)\/[^/?#]+|[?&](gh_jid|jobid|job_id|jid|jobreqid|reqid|req_id|requisitionid|posting_id|pid)=|(lever\.co|ashbyhq\.com)\/[^/?#]+\/[0-9a-f-]{16,}/i;
/** Words of a careers page / job board ("Open positions", "Current openings", "12 jobs", "Join our team"). */
const LIST_WORDS_RE =
  /\b(open (positions|roles|jobs|opportunities)|current (openings|opportunities|vacancies|positions)|job openings|all (jobs|openings|positions|departments|locations)|view (all )?(jobs|openings|positions)|we'?re hiring|join (our|the) team|(careers?|jobs) at|search (jobs|openings)|\d+ (jobs|open (positions|roles)|results|openings))\b/i;

/** In the site's top bar, menu, footer or breadcrumb trail: never an entry of the list. */
function inSiteChrome(e: Element): boolean {
  return inPageBar(e) || !!e.closest('[aria-label*="breadcrumb" i], .breadcrumb, .breadcrumbs, [class*="breadcrumb"]');
}

interface ListHit {
  el: Element;
  label: string;
  score: number;
  href: string;
}

export interface JobListScan {
  /** The job's entry (its link; in a row opened in place, the row's Apply button). Null = the list lacks it. */
  hit: ListHit | null;
  /** Other entries with as good a title (the same job in other places): the first is taken. */
  same: number;
  /** Job links on the page. */
  entries: number;
}

/** Texts that may be an entry's title: its own words, and each of its headings / single lines (a card: title, place…). */
function entryTexts(el: Element): string[] {
  const out = new Set<string>();
  const own = labelOfButton(el);
  if (own && own.length <= 160) out.add(own);
  for (const d of Array.from(el.querySelectorAll('h1, h2, h3, h4, h5, h6, strong, b, p, span, div, td, li'))) {
    if (d.children.length && !/^(H[1-6]|STRONG|B)$/.test(d.tagName)) continue;
    const t = textOf(d);
    if (t && t.length <= 160) out.add(t);
  }
  return [...out];
}

/** The page's own heading names the job: it is the job's own page (whatever other jobs it lists besides). */
function headingIsJob(doc: Document, title: string): boolean {
  const heads = [...Array.from(doc.querySelectorAll('h1')), doc.querySelector('[data-automation-id="jobPostingHeader"]'), ...Array.from(doc.querySelectorAll('h2')).slice(0, 3)]
    .filter((h): h is Element => !!h && !h.closest('a, button, [role="button"], [role="link"]'))
    .map((h) => textOf(h));
  heads.push(doc.title || '');
  return heads.some((h) => !!h && titleMatch(title, h) >= 0.9);
}

/** A row of the list opened in place (its title is a button that shows the row): the row's own Apply button. */
function openedRow(doc: Document, hit: ListHit): ListHit {
  if (hit.el.getAttribute('aria-expanded') !== 'true') return hit;
  const id = hit.el.getAttribute('aria-controls');
  const region = (id ? doc.getElementById(id) : null) ?? hit.el.parentElement?.parentElement ?? null;
  const apply = region ? findButton(doc, APPLY_RE, { not: NOT_APPLY_RE, within: region }) : null;
  return apply ? { ...hit, el: apply, label: `${labelOfButton(apply) || 'Apply'} (${hit.label})` } : hit;
}

/**
 * The page is a list of the company's open jobs (the apply link went to its careers page / job board) and not this
 * job's own page: the entry with the job's title (never the first row's "Apply": that is another job). Null = not
 * such a list. A list without the job: `hit` null, unless the page says the job is closed (that is said instead) or
 * has one Apply button (a job page whose heading was not recognized: its Apply, as before).
 */
/** An address that can only be ONE job: a job / requisition path ending in its own number or id. */
const ONE_JOB_URL_RE =
  /\/(jobs?|job-details|jobdetails|requisitions?|positions?|openings?|careers?|vacanc(y|ies))\/(details?\/|view\/|apply\/)?(\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}[\w-]*|[A-Za-z0-9]{6,}_?[A-Za-z0-9-]*\d{3,})\/?($|\?|\/apply)/i;

export function scanJobList(doc: Document, title: string, text = pageText(doc)): JobListScan | null {
  if (!titleWords(title).length || headingIsJob(doc, title)) return null;
  const here = (doc.location?.href ?? '').split('#')[0];
  // the address of ONE job's own page (…/Recruiting/Jobs/Details/4745683, /job/17702, /careers/50): never a list,
  // whatever stands on it. Paylocity's job page has an "All Jobs" link and an Apply button at the top and at the
  // foot of the description, and was read as a list without this job (three jobs lost to it, 2026-12-30)
  if (ONE_JOB_URL_RE.test(here)) return null;
  const hits: ListHit[] = [];
  const entryKeys = new Set<string>();
  for (const el of deepQueryAll(doc, 'a[href], button, [role="button"], [role="link"], [data-automation-id="jobTitle"]')) {
    if (isOwnUi(el) || !isVisible(el) || inSiteChrome(el)) continue;
    const raw = el.getAttribute('href') ?? '';
    let href = '';
    if (raw && !/^(#|javascript:|mailto:|tel:)/i.test(raw)) {
      try {
        href = new URL(raw, doc.location?.href).href.split('#')[0]!;
      } catch {
        href = '';
      }
    }
    if (href && href === here) continue; // this very page
    if (href && JOB_HREF_RE.test(href)) entryKeys.add(href);
    else if (el.getAttribute('data-automation-id') === 'jobTitle') entryKeys.add(href || `workday-${entryKeys.size}`);
    let score = 0;
    let named = '';
    for (const t of entryTexts(el)) {
      const m = titleMatch(title, t);
      if (m > score) [score, named] = [m, t];
    }
    if (score >= 0.9) hits.push({ el, label: named.slice(0, 100), score, href });
  }
  const applies = clickables(doc).filter((e) => !inSiteChrome(e) && labelMatches(e, APPLY_RE, NOT_APPLY_RE)).length;
  const entries = entryKeys.size;
  if (!(entries >= 2 || applies >= 2 || LIST_WORDS_RE.test(text.slice(0, 5000)))) return null;
  if (hits.length) {
    const top = Math.max(...hits.map((h) => h.score));
    // the best entries; one inside another (a heading button in its card link) is the same entry: the outer one
    const best = hits.filter((h) => h.score === top).filter((h, _i, all) => !all.some((o) => o !== h && o.el.contains(h.el)));
    const same = new Set(best.map((h) => h.href || h.label)).size - 1;
    return { hit: openedRow(doc, best[0]!), same, entries };
  }
  // no entries at all: this is one job's own page, however many Apply buttons it has and whatever its words say.
  // Paylocity's job page (recruiting.paylocity.com/Recruiting/Jobs/Details/4745683, 2026-12-30) has an "All Jobs"
  // link and an Apply button at the top AND at the foot of the description — read as a list of jobs without this
  // one, so three jobs ended in "…is not among them (closed, or on another page of the list)".
  if (applies === 1 || entries < 2) return null;
  if (TEXT_CLOSED.test(text.slice(0, 5000))) return null;
  return { hit: null, same: 0, entries };
}

// ---------------------------------------------------------------- what is this page?

/**
 * `title`: the job Auto bid applies for. Given, a list of the company's open jobs is recognized (kind job_list: its
 * entry is opened, never another row's Apply).
 */
export function classifyPage(doc: Document, opts: { title?: string } = {}): PageInfo {
  const text = pageText(doc);
  const title = (doc.title || textOf(doc.querySelector('h1')) || '').slice(0, 120);
  const pw = passwordInputs(doc);
  const formFields = readFormSync(doc).filter((r) => {
    const t = r.el as HTMLInputElement;
    if (t.type === 'password') return false;
    if (/search|keyword/i.test(`${r.field.label} ${t.name ?? ''} ${t.placeholder ?? ''}`)) return false;
    return !r.el.closest('header, nav, footer');
  });
  const fields = formFields.length;
  // a consent page whose list must be answered before it even draws its "I Accept" counts as one to clear too
  const info: PageInfo = { kind: 'unknown', fields, passwords: pw.length, title, cookieBanner: !!cookieButton(doc, fields) || !!consentGate(doc, fields) || !!saveDialog(doc, fields) };
  const step = wdStep(doc);
  if (step !== undefined) info.step = step;
  const err = accountError(text);
  if (err) info.accountError = err;

  // an unsolved CAPTCHA box on screen (a solved one is no stop: a captcha helper or you did it)
  const box = visibleCaptcha(doc) && captchaSolved(doc) !== true;
  // a page that IS the check: its box with no form around it, or its words on screen (only hidden words, as on
  // jobdiva, are no check)
  if (fields < 3 && ((box && !pw.length) || (text.length < 3000 && TEXT_CAPTCHA.test(text) && captchaWordsShown(doc)))) {
    return { ...info, kind: 'captcha', ...(cloudflarePage(doc, text) ? { cloudflare: true } : {}) };
  }
  // a sign-in / sign-up / any other page with its own box: read as that page, the box noted (the runner waits for it,
  // and calls you when it is Cloudflare's)
  if (box) {
    info.captchaBox = true;
    if (cloudflareBox(doc)) info.cloudflare = true;
  }
  if (fields < 2 && !pw.length && (TEXT_SUBMITTED.test(text) || TEXT_ALREADY.test(text)) && !findButton(doc, APPLY_RE, { not: NOT_APPLY_RE })) return { ...info, kind: 'submitted' };
  // Workday (Clio): "Congratulations! Your application has successfully been submitted." in a box that offers an
  // account (email, password, verify password): sent; the optional account is not made
  if (postSubmitAccount(doc, text, fields, pw.length)) return { ...info, kind: 'submitted' };
  // Greenhouse's confirmation address, whatever its words ("Yay! …")
  if (fields < 1 && !pw.length && /greenhouse\.io\/.*\bconfirmation\b/i.test(doc.location.href)) return { ...info, kind: 'submitted' };

  const code = codeInputs(doc);
  if (code.length && pw.length === 0 && fields <= code.length + 2) {
    const send = findButton(doc, SEND_CODE_RE);
    const max = code[0]!.maxLength;
    const codeLength = code.length > 1 ? code.length : max > 3 && max <= 12 ? max : undefined;
    return { ...info, kind: 'verify_code', needsSend: !!send, label: send ? labelOfButton(send) : undefined, ...(codeLength ? { codeLength } : {}) };
  }
  if (pw.length >= 2 && fields <= 6) return { ...info, kind: 'signup' };
  // ONE password box on a "Create your account" / "Sign up" page (UKG's sign-in service, 2026-12-07): a sign-up
  // page (it was read as a sign-in page, and its "The user already exists." never led to "Log in")
  // (or one that refuses the email as taken, in its error line: no sign-in page says that)
  if (pw.length === 1 && fields <= 4 && (newAccountPage(doc, pw[0]!) || (err === 'exists' && TEXT_EXISTS.test(pageErrors(doc))))) return { ...info, kind: 'signup' };
  if (pw.length === 1 && fields <= 4) return { ...info, kind: 'signin' };
  // email-first sign-in (email, Continue, then the password box)
  if (!pw.length && fields <= 2 && emailInput(doc) && /sign ?in|log ?in|create (an )?account|welcome back/i.test(text.slice(0, 4000)) && !findButton(doc, APPLY_RE, { not: NOT_APPLY_RE }))
    return { ...info, kind: 'signin' };
  if (fields < 3 && TEXT_EMAIL_SENT.test(text)) return { ...info, kind: 'email_sent' };

  // sign-in choices without boxes yet (Google / Apple / … / "Sign in with email"): the email way
  if (!pw.length && fields <= 1) {
    const way = emailWay(doc) ?? applyWay(doc);
    if (way) return { ...info, kind: 'choose_login', label: labelOfButton(way) || 'Sign in with email' };
  }
  // the site asks WHERE to send the verification code ("Email" / "Text message"): the e-mail way, then "Send code"
  if (!code.length && !pw.length && fields <= 4 && findButton(doc, SEND_CODE_RE) && codeWayChoice(doc)) {
    const send = findButton(doc, SEND_CODE_RE)!;
    return { ...info, kind: 'verify_code', needsSend: true, label: labelOfButton(send) };
  }
  const manual = findButton(doc, MANUAL_RE, { auto: ['applyManually'] });
  const auto =
    findButton(doc, AUTOFILL_RESUME_RE, { auto: AUTOFILL_RESUME_IDS }) ??
    (!pw.length && fields <= 1 ? findButton(doc, PROFILE_WAY_RE) : null) ??
    (!pw.length && fields <= 1 ? resumeChoice(doc) : null);
  if (manual || auto) return { ...info, kind: 'choose_method', label: (auto ? labelOfButton(auto) || 'Autofill with Resume' : labelOfButton(manual!)) || 'Apply Manually' };
  // Workday: the steps bar is drawn but the step itself is not yet (an empty "My Information" / "Create Account"):
  // still loading, never "no form" (a reload would start the application over at step 1)
  if (fields === 0 && workdayBlankStep(doc)) return { ...info, loading: true };
  // Workday's sign-in / create-account box is still loading (three dots, no boxes yet: Blue Cross RI, Quantiphi
  // 2026-12-07 "Could not find the application form on this page ("Sign In")"): waited for, then reloaded
  if (fields === 0 && !pw.length && workdayAuthLoading(doc)) return { ...info, loading: true };
  // Workday's loading page is up (it is saving the last step / drawing the next; the OLD step's fields may still
  // show): waited for, never filled (those would be the last step's questions)
  if (doc.querySelector('[data-automation-id="applyFlowLoadingPage"]') && doc.querySelector('[data-automation-id="progressBar"]')) return { ...info, loading: true };
  // a list of the company's open jobs (the apply link went to its careers page / job board): the job's entry is
  // opened. An application form (its resume upload, a password) is never taken for it; a list with filter boxes is
  // one only when it shows the job
  if (opts.title && !pw.length && !doc.querySelector('input[type="file"]')) {
    const list = scanJobList(doc, opts.title, text);
    if (list && (list.hit || fields < 3)) {
      return { ...info, kind: 'job_list', listCount: list.entries, ...(list.hit ? { label: list.hit.label, ...(list.same ? { listSame: list.same } : {}) } : { listMiss: true }) };
    }
  }
  // the account is still being created (the site asks for the name / phone before the application): filled like a
  // form, but it is the account step and its button is "Create account" (see accountStepPage)
  if (fields >= 1 && accountStepPage(doc)) return { ...info, kind: 'form', accountStep: true };
  if (fields >= 3) return { ...info, kind: 'form' };
  const apply = findButton(doc, APPLY_RE, { not: NOT_APPLY_RE, auto: ['adventureButton', 'applyButton'] });
  if (apply) return { ...info, kind: 'job', label: labelOfButton(apply) || 'Apply' };
  if (fields >= 1 && doc.querySelector('input[type="file"]')) return { ...info, kind: 'form' };
  // a SHORT step of an application flow: one or two boxes and a Next / Continue button, no Apply button and no
  // password box. Oracle Cloud's first apply page is exactly that — "Email Address *" + "I agree with the terms
  // and conditions *" + CANCEL / NEXT — and three fields were wanted for a form, so the whole job stopped with
  // "no form fields and no Apply button" (IHG and SAIC, 2026-12-30). The many fields come on the next step.
  // (a step with NO questions at all is one too: Dayforce's "Questionnaire 4 of 5 — EEO" is a page of text with
  // Cancel / Previous / Next, and it stopped the job with "no form fields and no Apply button". Nothing is filled
  // there, the step is simply taken on. With no questions it must not be a job page: no Apply button on it)
  if (!pw.length && applyFlowStep(doc) && (fields >= 1 || !findButton(doc, APPLY_RE, { not: NOT_APPLY_RE, auto: ['adventureButton', 'applyButton'] }))) {
    return { ...info, kind: 'form' };
  }
  if (fields < 2 && TEXT_CLOSED.test(text.slice(0, 5000))) return { ...info, closed: true };
  const blocked = fields < 2 ? blockedBox(doc) : '';
  if (blocked) return { ...info, blocked };
  if (stillLoading(doc)) return { ...info, loading: true };
  return { ...info, shown: shownOnPage(doc) };
}

/** The button that finishes creating the account ("Create account", "Register", "Finish signing up"). */
export const ACCOUNT_DONE_RE =
  /^(create (an |my |your )?(account|profile|login)|finish (creating )?(your |my )?(account|profile|sign ?up|registration)|complete (your |my )?(account|profile|registration|sign ?up)|set up (your |my )?(account|profile)|sign ?up|register)\s*[»›→]?$/i;

/** Words of a page that is still CREATING the account (never of an application form). */
const ACCOUNT_STEP_TEXT =
  /set up (your|my|the) (account|profile)|(create|creating) (your|my|an|a) (account|profile)|almost there|finish (creating|setting up)|complete (your|my) (account|profile|registration)|before (you|we) (can )?(continue|go on)|to set up your account/i;

/** A page's address says it is the account's own page, not the application's. */
const ACCOUNT_STEP_URL = /\/(register|registration|signup|sign-up|createaccount|create-account|authcode|account\/new)\b/i;

/**
 * Is this page the LAST step of creating the account — the site asks for the person's name / phone before it
 * lets them at the application? (UKG, 2026-12-30: after the emailed code, `AuthCode/Register` shows "Almost
 * there! Please provide your name to set up your account" with First name / Last name / Phone number, a consent
 * tick box and "Create account". Three boxes made it the application form: "Application form found: filling every
 * page…", and then "Step 1: no "Next" or "Submit" button found" — "Create account" is never a Next button on a
 * form — so the job stopped although the account was one click away.)
 *
 * It needs the account button (greyed out until the tick box is ticked, so disabled ones count too), account
 * wording or a register address, few boxes, no upload and no application question of any kind.
 */
export function accountStepPage(doc: Document): boolean {
  if (doc.querySelector('input[type="file"]')) return false;
  const buttons = deepQueryAll(doc, CLICKABLE_SEL).filter((e) => !isOwnUi(e) && isVisible(e));
  if (!buttons.some((e) => labelMatches(e, ACCOUNT_DONE_RE))) return false;
  // a Next / Submit of the application itself: then it is the form, whatever else is on the page
  if (buttons.some((e) => labelMatches(e, SUBMIT_RE)) || buttons.some((e) => labelMatches(e, /^(next|continue|save (and|&) continue)\b/i))) return false;
  const fields = readFormSync(doc);
  if (!fields.length || fields.length > 8) return false;
  // only account boxes: a name, an email, a phone, a password, a tick box (no "Why do you want to work here?")
  const askedForJob = fields.some((r) => !ACCOUNT_FIELD_RE.test(r.field.label) && r.field.kind !== 'checkbox');
  if (askedForJob) return false;
  const text = pageText(doc).slice(0, 4000);
  return ACCOUNT_STEP_TEXT.test(text) || ACCOUNT_STEP_URL.test(doc.location.href ?? '');
}

/** Boxes an account page asks for (anything else is the application's own question). */
const ACCOUNT_FIELD_RE =
  /first ?name|last ?name|given name|family name|surname|full name|middle|preferred name|e-?mail|phone|mobile|telephone|password|user ?name|confirm|zip|postal/i;

/** The button that takes a short application step on ("NEXT", "Continue", "Save and Continue", "Get started"). */
const STEP_NEXT_RE = /^(next|next step|next:.*|continue|continue to .*|save (and|&) continue|proceed|start|get started|begin|agree and continue|submit)\s*[»›→]?$/i;

/**
 * Is this page a step of an application flow (and not a page that happens to hold a box or two)? It has a
 * Next / Continue button, and its address or its own words say "application" / "apply".
 */
function applyFlowStep(doc: Document): boolean {
  if (!findButton(doc, STEP_NEXT_RE, { not: NOT_APPLY_RE })) return false;
  const url = (doc.location.href ?? '').toLowerCase();
  if (/\/apply(\b|\/|\?)|\/application(s)?(\b|\/|\?)|apply-?flow|candidateexperience|\/job-?application\b/.test(url)) return true;
  return /\b(job )?application form\b|\bapply(ing)? (for|to) (this|the) (job|position|role)\b|\byour application\b/i.test(pageText(doc).slice(0, 4000));
}

/** The buttons and headings of a page with no form and no Apply button: for the job's line (see PageInfo.shown). */
function shownOnPage(doc: Document): { buttons: string[]; headings: string[]; fields?: string[] } {
  const buttons: string[] = [];
  for (const e of clickables(doc)) {
    const t = labelOfButton(e);
    if (t && t.length <= 60 && !buttons.includes(t)) buttons.push(t);
    if (buttons.length >= 8) break;
  }
  const headings: string[] = [];
  for (const h of Array.from(doc.querySelectorAll('h1, h2, [role="heading"]'))) {
    const t = textOf(h).replace(/\s+/g, ' ').trim();
    if (t && t.length <= 80 && !headings.includes(t)) headings.push(t);
    if (headings.length >= 3) break;
  }
  // the boxes that WERE read (a page with one or two of them is no "no form fields": say which)
  const fields = readFormSync(doc).map((r) => r.field.label.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 5);
  return { buttons, headings, ...(fields.length ? { fields } : {}) };
}

/**
 * The site refuses an application from this person, in place of the form or after Submit: Ashby's warning box "We
 * couldn't submit your application. No need to apply to every role, we have got you covered…" (Assured,
 * 2026-12-04 / 05: one application per person, the company matches it to its other roles). Its words, or ''.
 */
export function blockedBox(doc: Document): string {
  const box =
    doc.querySelector('.ashby-application-form-blocked-application-container') ??
    Array.from(doc.querySelectorAll('[role="alert"], [data-highlight="warning"]')).find((b) => TEXT_BLOCKED.test(textOf(b)));
  if (!box || !isVisible(box) || isOwnUi(box)) return '';
  return textOf(box).replace(/\s+/g, ' ').trim().slice(0, 240);
}

const TEXT_BLOCKED =
  /we (couldn'?t|could not|can'?t|cannot) (submit|accept) your application|no need to apply (to|for) (every|each|all|multiple|more) (roles?|positions?|jobs?)|(only|just) (accept|allow|consider|take) one application|you('ve| have) (already )?applied (to|for) (another|a different|other|one of our) (roles?|positions?|jobs?|openings?)/i;

/** A way into the application other than signing in ("Apply without an Account", "Create one now."). */
const APPLY_WAY_RE = /^apply without an account$|^(create|register) (an |a new )?account\b|^create one( now)?\.?$|^continue as (a )?guest\b/i;
const SIGNIN_ONLY_RE = /^(sign ?in|log ?in|login)( to (your|my) account)?\.?$/i;

/**
 * Dayforce's first apply page: "Already Have an Account?" with "Sign In", "Create one now." and "Apply without an
 * Account" — no boxes at all, so it ended as 'Could not find the application form on this page ("Apply | Dayforce
 * Jobs"): no form fields and no Apply button' (2026-12-30). The application is made WITH an account (the site
 * remembers it and asks for the e-mailed code), so "Sign In" is the way taken; is it refused, the runner makes the
 * account from the page's own "Create one now." link.
 */
export function applyWay(doc: Document): Element | null {
  const list = clickables(doc).filter((e) => !inPageBar(e) && !shareButton(e));
  const signin = list.find((e) => SIGNIN_ONLY_RE.test(labelOfButton(e)));
  if (!signin) return null;
  if (!list.some((e) => e !== signin && APPLY_WAY_RE.test(labelOfButton(e)))) return null;
  return findButton(doc, APPLY_RE, { not: NOT_APPLY_RE, auto: ['adventureButton', 'applyButton'] }) ? null : signin;
}

/** The site's own policies, which some sites make you OPEN before the account can be made (see openPolicyLinks). */
const POLICY_LINK_RE =
  /^(the )?(candidate |applicant |website )?(privacy (policy|notice|statement|agreement)|terms (of (use|service)|and conditions)|terms|cookie (policy|notice)|data (privacy|protection) (policy|notice)|legal notice)\.?$/i;

/**
 * Open the site's policy links and close what they open. Dayforce keeps its "Create Account" button grey until
 * BOTH policy links have been opened, so nothing else on that page helps. The links open a tab of their own, which
 * is not wanted: the click is sent with its default action stopped, so only the page's own handler sees it — and
 * the dialog such a handler draws is closed again. Returns what was opened.
 */
export async function openPolicyLinks(doc: Document): Promise<string[]> {
  const opened: string[] = [];
  for (const el of clickables(doc)) {
    if (inPageBar(el)) continue;
    const label = labelOfButton(el).trim();
    if (!POLICY_LINK_RE.test(label)) continue;
    const stop = (ev: Event) => ev.preventDefault();
    el.addEventListener('click', stop, true);
    try {
      humanClick(el);
      await sleep(400);
    } finally {
      el.removeEventListener('click', stop, true);
    }
    await closeDialog(doc);
    opened.push(label);
    if (opened.length >= 4) break;
  }
  return opened;
}

/** Close the dialog a policy link opened (its Close / × button, else Escape). */
async function closeDialog(doc: Document): Promise<void> {
  const dialog = deepQueryAll(doc, '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal.show, .modal.in').find((e) => isVisible(e) && !isOwnUi(e));
  if (!dialog) return;
  const b = clickables(doc).find((e) => dialog.contains(e) && /^(close|close window|dismiss|ok(ay)?|got it|done|×|✕|✖|x)$/i.test(labelOfButton(e).trim()));
  if (b) humanClick(b);
  else doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(300);
}

/** Where the verification code is sent, when the site asks ("Email" / "Text message"). */
const CODE_WAY_RE = /^(e-?mail|e-?mail address|e-?mail me|send (it )?(to (my )?)?e-?mail|by e-?mail|verify by e-?mail)\b/i;
const OTHER_CODE_WAY_RE = /text message|\bsms\b|phone call|voice call|mobile (number|phone)|authenticator/i;

/**
 * The e-mail choice on a page that asks WHERE to send the verification code (Dayforce's account check offers the
 * e-mail and a text message): the e-mail is the only one Auto bid can read, so it is chosen before "Send code".
 */
export function codeWayChoice(doc: Document): { el: Element; label: string } | null {
  const opts: { el: Element; label: string }[] = [];
  for (const el of deepQueryAll(doc, 'input[type="radio"], [role="radio"], button, a[href], [role="button"], option')) {
    if (isOwnUi(el) || (el.tagName !== 'OPTION' && !isVisible(el))) continue;
    const input = el as HTMLInputElement;
    const label = (input.labels?.[0] ? textOf(input.labels[0]) : labelOfButton(el) || textOf(el)).replace(/\s+/g, ' ').trim();
    if (label && label.length <= 60) opts.push({ el, label });
  }
  const email = opts.find((o) => CODE_WAY_RE.test(o.label));
  if (!email) return null;
  return opts.some((o) => o.el !== email.el && OTHER_CODE_WAY_RE.test(o.label)) ? email : null;
}

/**
 * A dialog in front of the application with nothing but tick boxes and a "Save" button (Dayforce draws one right
 * after the sign-in). Its boxes are ticked and Save is pressed like a cookie banner — the application form is
 * behind it.
 */
export function saveDialog(doc: Document, fields: number): Element | null {
  if (fields < 1 || fields > 3 || passwordInputs(doc).length || doc.querySelector('input[type="file"]')) return null;
  if (readFormSync(doc).some((r) => r.field.kind !== 'checkbox')) return null;
  const dialog = deepQueryAll(doc, '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal.show, .modal.in').find((e) => isVisible(e) && !isOwnUi(e));
  if (!dialog) return null;
  return clickables(doc).find((e) => dialog.contains(e) && /^(save|save (and )?(close|continue)|agree and save)\.?$/i.test(labelOfButton(e).trim())) ?? null;
}

/**
 * The "… with email" button among other sign-in ways, when the page offers another way too. A job page's "share
 * this job" buttons (Email, LinkedIn, X) are no sign-in ways, and a page with an Apply button is a job page: EA and
 * IBM (2026-12-07) were read as sign-in choices, "Email" (share by email) was clicked again and again ("Stuck on the
 * choose login page").
 */
function emailWay(doc: Document): Element | null {
  for (const id of EMAIL_WAY_IDS) {
    const el = deepQueryAll(doc, `[data-automation-id="${id}"]`).find((e) => isVisible(e));
    if (el) return el;
  }
  const list = clickables(doc).filter((e) => !inPageBar(e) && !shareButton(e));
  const email = list.find((e) => {
    const t = labelOfButton(e);
    return t.length <= 50 && EMAIL_WAY_RE.test(t);
  });
  if (!email) return null;
  if (!list.some((e) => e !== email && OTHER_WAY_RE.test(labelOfButton(e)))) return null;
  return findButton(doc, APPLY_RE, { not: NOT_APPLY_RE, auto: ['adventureButton', 'applyButton'] }) ? null : email;
}

/** A "share this job" button (by email, on LinkedIn / X / Facebook): never a way to sign in. */
function shareButton(e: Element): boolean {
  const href = e.getAttribute('href') ?? '';
  if (/^mailto:/i.test(href) || /\/(share|sharer|sharearticle|intent\/(tweet|post))\b|[?&]share(url)?=/i.test(href)) return true;
  const words = `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''} ${e.id} ${e.getAttribute('class') ?? ''} ${e.getAttribute('data-tracking') ?? ''}`;
  return /share/i.test(words) || !!e.parentElement?.closest('[class*="share" i], [id*="share" i]');
}

/**
 * A sign-up page with one password box: its box is for a NEW password (autocomplete "new-password") and the page
 * says so ("Sign up", "Create your account", "Register"), or its address does (/signup, /register).
 */
function newAccountPage(doc: Document, pw: HTMLInputElement): boolean {
  const auto = (pw.getAttribute('autocomplete') ?? '').trim().toLowerCase();
  if (auto === 'new-password') return true;
  if (auto === 'current-password') return false; // the site says itself: a password it already has
  // No such word on the box (UKG's sign-up page, 2026-12-29): the page's own title, or its address, says what it is.
  const heads = Array.from(doc.querySelectorAll('h1, h2, h3, legend, [role="heading"]'))
    .filter((h) => !isOwnUi(h) && isVisible(h) && !inPageBar(h))
    .map((h) => textOf(h))
    .join(' | ');
  if (/\b(sign ?up|create (your |an |a |new )*account|register|registration|join (now|us))\b/i.test(`${heads} | ${doc.title}`)) return true;
  return /\/(sign-?up|register|registration|create-?account)(\/|$)/i.test(doc.location.pathname);
}

/**
 * Workday's sign-in / create-account box is drawn but still empty: its three loading dots, no box, button or title
 * yet (the snapshot: `signInContent` holding only empty divs).
 */
export function workdayAuthLoading(doc: Document): boolean {
  const box = doc.querySelector('[data-automation-id="signInContent"]');
  if (!box || !isVisible(box)) return false;
  if (box.querySelector('input:not([type="hidden"]), button, [role="button"], a[href], h1, h2, h3, form, [data-automation-id="errorMessage"]')) return false;
  return textOf(box).length === 0;
}

/** Workday's step (0 = the first) from its steps bar; undefined = no steps bar. */
export function wdStep(doc: Document): number | undefined {
  const bar = doc.querySelector('[data-automation-id="progressBar"]');
  if (!bar) return undefined;
  const steps = Array.from(bar.querySelectorAll('[data-automation-id^="progressBar"][data-automation-id$="Step"]'));
  const i = steps.findIndex((s) => s.getAttribute('data-automation-id') === 'progressBarActiveStep');
  return i >= 0 ? i : undefined;
}

/** A Workday application page whose step has not been drawn yet: steps bar, but no question, sign-in box or upload. */
export function workdayBlankStep(doc: Document): boolean {
  const page = doc.querySelector('[data-automation-id="applyFlowPage"]');
  if (!page || !doc.querySelector('[data-automation-id="progressBar"]')) return false;
  const shown = Array.from(page.querySelectorAll('input:not([type="hidden"]), textarea, select, button[aria-haspopup], [data-automation-id^="formField"], [role="radiogroup"], [data-automation-id*="signIn" i], [data-automation-id*="createAccount" i], [data-automation-id="applyManually"], [data-automation-id="autofillWithResume"]')).filter(
    (e) => isVisible(e) && !e.closest('[data-automation-id="progressBar"], [data-automation-id="pageFooter"], header, footer')
  );
  return shown.length === 0;
}

/**
 * Workday is still saving the last step or drawing the next one: its loading page is up, or its footer
 * "Save and Continue" / "Next" is greyed out (snapshots 2026-12-07 Flowserve and Las Vegas Sands: the steps bar
 * already said "My Experience" while the old "My Information" fields were still shown and the button was disabled).
 * A greyed-out "Submit" on the review page is not counted (that is no loading).
 */
export function workdayBusy(doc: Document): boolean {
  if (doc.querySelector('[data-automation-id="applyFlowLoadingPage"]')) return true;
  const btns = Array.from(doc.querySelectorAll('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]')).filter(
    (b) => !isOwnUi(b) && !SUBMIT_RE.test(textOf(b)) && !/^apply\b/i.test(textOf(b))
  );
  return btns.length > 0 && btns.every((b) => (b as HTMLButtonElement).disabled || b.getAttribute('aria-disabled') === 'true');
}

/** Text a person sees (not <noscript> "enable JavaScript", scripts or styles). */
function shownText(doc: Document): string {
  if (!doc.body) return '';
  const out: string[] = [];
  const walk = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest('script, style, noscript, template') || isOwnUi(p)) continue;
    out.push(n.nodeValue ?? '');
    if (out.length > 400) break;
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

const SPINNER_SEL =
  '[role="progressbar"], [aria-busy="true"], [class*="spinner" i], [class*="loader" i], [class*="loading" i], [class*="skeleton" i], [data-testid*="loading" i], [data-testid*="spinner" i], [id*="loading" i], [id*="spinner" i]';

/** Unknown page that is still being drawn: (almost) no text, or a spinner / "Loading…" on a page with little text. */
export function stillLoading(doc: Document): boolean {
  if (doc.readyState === 'loading') return true;
  const text = shownText(doc);
  if (text.length < 80) return true;
  if (text.length > 1500) return false;
  if (TEXT_LOADING.test(text)) return true;
  return deepQueryAll(doc, SPINNER_SEL).some((e) => !isOwnUi(e) && isVisible(e) && textOf(e).length < 40);
}

// ---------------------------------------------------------------- actions

function agreeBoxes(doc: Document): HTMLInputElement[] {
  return visibleInputs(doc, 'input[type="checkbox"]').filter((c) => {
    if (c.checked) return false;
    const label = `${(c.labels?.[0] && textOf(c.labels[0])) || ''} ${c.getAttribute('aria-label') ?? ''} ${c.getAttribute('data-automation-id') ?? ''} ${textOf(c.parentElement)}`;
    return /agree|accept|terms|privacy|consent|acknowledge|createAccountCheckbox|policy/i.test(label) && !/newsletter|marketing|promotion|sms|text messages/i.test(label);
  });
}

export async function pageAct(doc: Document, a: PageAction, trusted?: Trusted): Promise<ActResult> {
  switch (a.act) {
    case 'cookies': {
      let fields = readFormSync(doc).length;
      // a consent page that first asks where the applicant lives (Jobvite's "Data Consent"): the list is answered,
      // then the "I Accept" it draws is pressed in the same step
      const gate = consentGate(doc, fields);
      let chose = '';
      if (gate) {
        const pick = consentChoice(gate);
        if (pick) {
          chose = textOf(pick) || pick.value;
          gate.value = pick.value;
          gate.selectedIndex = Array.from(gate.options).indexOf(pick);
          gate.dispatchEvent(new Event('input', { bubbles: true }));
          gate.dispatchEvent(new Event('change', { bubbles: true }));
          // the page draws its consent text and its button now
          for (let i = 0; i < 20 && !findButton(doc, AGREE_ONLY_RE, { not: NOT_APPLY_RE }); i++) await sleep(250);
          fields = readFormSync(doc).length;
        }
      }
      // a dialog with nothing but tick boxes and a "Save" button (Dayforce, right after the sign-in)
      const save = cookieButton(doc, fields) ? null : saveDialog(doc, fields);
      const b = cookieButton(doc, fields) ?? save;
      if (!b) return chose ? { done: true, label: `chose "${chose}"` } : { done: false };
      // a consent page ("I have read and accept…"): its tick box first, or its button does nothing
      const boxes = noticePage(doc, fields) || save ? consentBoxes(doc) : [];
      for (const box of boxes.slice(0, 4)) {
        await click(box, trusted);
        if (!box.checked) {
          box.checked = true;
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      await click(b, trusted);
      const first = [chose ? `"${chose}" chosen first` : '', boxes.length ? `${boxes.length} tick box(es) ticked first` : ''].filter(Boolean).join(', ');
      return { done: true, label: `${labelOfButton(b)}${first ? ` (${first})` : ''}` };
    }
    case 'open-job': {
      const s = scanJobList(doc, a.title);
      if (!s?.hit) return { done: false, error: `"${a.title}" is not in the list of jobs on this page.` };
      await click(s.hit.el, trusted);
      return { done: true, label: s.hit.label };
    }
    case 'apply': {
      const b = findButton(doc, APPLY_RE, { not: NOT_APPLY_RE, auto: ['adventureButton', 'applyButton'] });
      if (!b) return { done: false, error: 'No Apply button on this page.' };
      // a link that would open a new window: open it here is not needed, the background follows new tabs
      await click(b, trusted);
      return { done: true, label: labelOfButton(b) || 'Apply' };
    }
    case 'manual': {
      // Workday: "Autofill with Resume" first (the resume is uploaded on its own step); jobdiva: "Start with my
      // resume"; else "Apply Manually"
      const auto = findButton(doc, AUTOFILL_RESUME_RE, { auto: AUTOFILL_RESUME_IDS }) ?? findButton(doc, PROFILE_WAY_RE) ?? resumeChoice(doc);
      const b = auto ?? findButton(doc, MANUAL_RE, { auto: ['applyManually'] });
      if (!b) return { done: false, error: 'No "Autofill with Resume" / "Start with my resume" / "Apply Manually" button.' };
      await click(b, trusted);
      return { done: true, label: labelOfButton(b) || (auto ? 'Autofill with Resume' : 'Apply Manually') };
    }
    case 'email-way': {
      const b = emailWay(doc) ?? applyWay(doc);
      if (!b) return { done: false, error: 'No "Sign in with email" button.' };
      await click(b, trusted);
      return { done: true, label: labelOfButton(b) || 'Sign in with email' };
    }
    case 'to-signup': {
      const b = findButton(doc, SIGNUP_LINK_RE, { auto: ['createAccountLink'] });
      if (!b) return { done: false, error: 'No "Create account" link.' };
      await click(b, trusted);
      return { done: true, label: labelOfButton(b) };
    }
    case 'to-signin': {
      const b = findButton(doc, SIGNIN_LINK_RE, { auto: ['signInLink'] });
      if (!b) return { done: false, error: 'No "Sign in" link.' };
      await click(b, trusted);
      return { done: true, label: labelOfButton(b) };
    }
    case 'signup': {
      const { emails, user, passwords: pw } = accountBoxes(doc);
      if (pw.length < 1) return { done: false, error: 'No password box on the sign-up page.' };
      const name = userNameFor(a.email);
      // the rules the page prints (Taleo): a password that breaks one is refused with no sign of which rule it was
      const bad = passwordProblem(pageText(doc), a.password, user ? name : '');
      if (bad) {
        const rule = passwordRuleText(doc);
        return {
          done: false,
          error: `This site does not take the job-site password: ${bad}. Set another job-site password on the dashboard profile page.${rule ? ` The site says: "${rule}"` : ''}`
        };
      }
      // every email box (a site asks for it twice: "Email Address", "Re-enter Email Address")
      for (const e of emails) if (!(await typeInto(e, a.email, trusted))) return { done: false, error: 'Could not type the email.' };
      if (user && !(await typeInto(user, name, trusted))) return { done: false, error: 'Could not type the user name.' };
      for (const p of pw) if (!(await typeInto(p, a.password, trusted))) return { done: false, error: 'Could not type the password.' };
      for (const c of agreeBoxes(doc)) {
        humanClick(c.labels?.[0] ?? c);
        await sleep(100);
        if (!c.checked && trusted) await trusted.click(c);
      }
      const find = () => accountButton(doc, SIGNUP_BTN_RE, ['createAccountSubmitButton'], /google|linkedin|facebook|apple|microsoft|indeed/i, pw[pw.length - 1] ?? emails[emails.length - 1] ?? user);
      let b = find();
      // the button is grey until the site's policy links have been OPENED (Dayforce asks for both of its own)
      let opened: string[] = [];
      if (!b || (b as HTMLButtonElement).disabled || b.getAttribute('aria-disabled') === 'true') {
        opened = await openPolicyLinks(doc);
        if (opened.length) {
          await sleep(600);
          b = find() ?? b;
        }
      }
      if (!b) return { done: false, error: 'No "Create account" button.' };
      const label = `${buttonName(b, 'Create Account')}${opened.length ? ` (after opening ${opened.join(' and ')})` : ''}`;
      if (!(await pressUntil(b, formReacted(doc), trusted))) {
        return { done: false, error: `Pressed "${label}" (also with real clicks), but the site did not react: no message, the form is still there.` };
      }
      return { done: true, label };
    }
    case 'signin': {
      const email = emailInput(doc);
      const pw = passwordInputs(doc)[0];
      if (email && !(await typeInto(email, a.email, trusted))) return { done: false, error: 'Could not type the email.' };
      if (pw && !(await typeInto(pw, a.password, trusted))) return { done: false, error: 'Could not type the password.' };
      const b = accountButton(doc, SIGNIN_BTN_RE, ['signInSubmitButton'], /google|linkedin|facebook|apple|microsoft|indeed|create|sign up|register/i, pw ?? email);
      if (!b) {
        (pw ?? email)?.focus();
        if (pw ?? email) pressKey((pw ?? email)!, 'Enter');
        return { done: !!(pw ?? email), label: 'Enter' };
      }
      // (the same as Create Account: until the sign-in form reacts; the runner reads the page after it either way)
      await pressUntil(b, formReacted(doc), trusted);
      return { done: true, label: buttonName(b, 'Sign In') };
    }
    case 'send-code': {
      const b = findButton(doc, SEND_CODE_RE);
      if (!b) return { done: false };
      // the site asks where to send it: the e-mail way (a text message cannot be read here)
      const way = codeWayChoice(doc);
      if (way) {
        await click(way.el, trusted);
        const box = way.el as HTMLInputElement;
        if (box instanceof HTMLInputElement && !box.checked) {
          box.checked = true;
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.dispatchEvent(new Event('change', { bubbles: true }));
        }
        await sleep(400);
      }
      await click(b, trusted);
      return { done: true, label: `${labelOfButton(b)}${way ? ` (the code to the e-mail: "${way.label}" chosen first)` : ''}` };
    }
    case 'code': {
      const boxes = codeInputs(doc);
      if (!boxes.length) return { done: false, error: 'No code box on the page.' };
      if (boxes.length === 1) {
        // a box for ONE character (or fewer than the code has) never gets the whole code
        const max = boxes[0]!.maxLength;
        if (max > 0 && max < a.code.length) return { done: false, error: `the code box takes ${max} character(s), the code has ${a.code.length}` };
        if (!(await typeInto(boxes[0]!, a.code, trusted))) return { done: false, error: 'Could not type the code.' };
      } else {
        const chars = a.code.split('');
        // some widgets upper-case what is typed: the letters count, not their case
        const shown = () => boxes.map((b) => b.value).join('').toLowerCase();
        const want = a.code.slice(0, boxes.length).toLowerCase();
        for (const [i, b] of boxes.entries()) {
          if (!chars[i]) break;
          b.focus();
          setNativeValue(b, chars[i]!);
          if (b.value !== chars[i] && trusted?.keys) await trusted.keys(b, chars[i]!);
          await sleep(60);
        }
        // a code widget that keeps its own state (moves focus, re-draws the boxes): the boxes must show the code,
        // else it is typed once more with real key presses from the first box
        await sleep(250);
        if (shown() !== want && trusted?.keys) {
          for (const b of boxes) setNativeValue(b, '');
          await click(boxes[0]!, trusted);
          await trusted.keys(boxes[0]!, a.code.slice(0, boxes.length));
          await sleep(300);
        }
        if (shown() !== want) return { done: false, error: `the code boxes show "${shown()}" instead of the code` };
      }
      // many code pages submit by themselves once the code is complete
      await sleep(800);
      let b = findButton(doc, CODE_BTN_RE);
      // the code box sits on the application form (Greenhouse): its "Submit application" sends form + code
      if (!b && a.submit) b = findSubmitButton(doc)?.el ?? null;
      if (b) await click(b, trusted);
      return { done: true, label: b ? labelOfButton(b) : 'code typed' };
    }
    case 'resend': {
      const b = findButton(doc, RESEND_RE);
      if (!b) return { done: false };
      await click(b, trusted);
      return { done: true, label: labelOfButton(b) };
    }
  }
}

// ---------------------------------------------------------------- lists left open over the page

/** The page behind an open list is hidden (Workday puts aria-hidden="true" on the whole page while a list is open). */
function pageCovered(doc: Document): boolean {
  return Array.from(doc.querySelectorAll('[aria-hidden="true"]')).some((e) =>
    e.querySelector('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"], button[type="submit"], form')
  );
}

/** Dropdown / search lists open on the page (never the picked pills of a Workday prompt). */
export function openLists(doc: Document): Element[] {
  return Array.from(doc.querySelectorAll('[data-automation-id="activeListContainer"], [role="listbox"]')).filter(
    (l) => !isOwnUi(l) && isVisible(l) && !l.closest('[data-automation-id="selectedItemList"]') && !l.querySelector('[data-automation-id="selectedItemList"]')
  );
}

/**
 * A list left open over the page (Workday "Field of Study", "Type to Add Skills" search results): while it is open,
 * Workday hides the whole page behind it (aria-hidden), so "Save and Continue" counted as not there ("Step 3: no
 * Next or Submit button found"). Closed like a person does: Escape, a real Escape, then a real click beside the form.
 * True = nothing covers the page now.
 */
export async function closeStrayLists(doc: Document, trusted?: Trusted): Promise<boolean> {
  // Workday's full-screen pickers (a narrow window: Field of Study, Skills) cover the whole page and close only on
  // their "Done" (two were left open, 2026-12-07: "no Next"): the top one first
  const dialogs = openPromptDialogs(doc);
  for (const d of dialogs.reverse()) await closePromptDialog(d, trusted);
  if (openPromptDialogs(doc).length) return false;
  if (!pageCovered(doc) || !openLists(doc).length) return true;
  const closed = () => !pageCovered(doc) || !openLists(doc).length;
  const owner = () => {
    const a = doc.activeElement;
    if (a && a !== doc.body && a.matches('input, [role="combobox"], button')) return a;
    return doc.querySelector('[data-uxi-widget-type="selectinput"][aria-expanded="true"], [aria-expanded="true"][aria-haspopup]') ?? doc.body;
  };
  for (const l of openLists(doc)) pressKey(l, 'Escape');
  pressKey(owner(), 'Escape');
  if (await waitFor(closed, 800, 100)) return true;
  if (trusted?.keys) {
    const o = owner();
    if (o !== doc.body) await trusted.keys(o, '\u001b');
    if (await waitFor(closed, 800, 100)) return true;
  }
  // a click beside the form (its title / the step bar): Workday closes its lists on a click outside them
  const spot = doc.querySelector('[data-automation-id="applyFlowPage"] h2, [data-automation-id="progressBar"], main h1, main h2, h1, h2');
  if (spot) {
    humanClick(spot);
    if (await waitFor(closed, 800, 100)) return true;
    if (trusted) await trusted.click(spot);
  }
  return !!(await waitFor(closed, 1200, 100));
}

/** Wait until the page settles after an action (URL change, new fields, or nothing for a while). */
export async function settle(doc: Document, ms = 6000): Promise<void> {
  const before = `${doc.location.href}|${textOf(doc.body).length}`;
  await waitFor(() => `${doc.location.href}|${textOf(doc.body).length}` !== before, ms, 300);
  await sleep(1200);
}

// ---------------------------------------------------------------- uploads still running

/** A class / id word of an upload box ("file-upload", "resume_dropzone"), never "profile" or a page's step bar. */
const UPLOAD_WORD_RE = /^(.*[-_])?(upload|uploader|resume|r[eé]sum[eé]|cv|attach|attachment|file|files|document|dropzone)([-_].*)?$/i;
const uploadish = (el: Element) =>
  // (Workable's classes are random "styles--3c7V7": its upload box says what it is in data-role="dropzone")
  [...(el.getAttribute('class') ?? '').split(/\s+/), el.id, el.getAttribute('data-role') ?? '', el.getAttribute('data-ui') ?? ''].some((w) => !!w && UPLOAD_WORD_RE.test(w));

/**
 * A file is still uploading on this page: a progress bar / spinner at an upload box (a file box within 3 levels, or
 * an upload class), or its short "Uploading… / Processing… / 40%" line. Submit or Next now would send the form
 * without it (or the site refuses: "Resume is required"). A bar at 100% is done.
 */
export function uploadsBusy(doc: Document): boolean {
  const atUpload = (el: Element) => {
    let box: Element | null = el;
    for (let i = 0; box && i < 4; i++, box = box.parentElement) {
      // a small box around a file input (not a whole page or form that happens to hold one)
      if (uploadish(box) || (i <= 2 && box.querySelector('input[type="file"]') && box.querySelectorAll('input, select, textarea, button').length <= 4)) return true;
    }
    return false;
  };
  const done = (m: Element) => {
    const now = Number(m.getAttribute('aria-valuenow') ?? (m instanceof HTMLProgressElement ? m.value : NaN));
    const max = Number(m.getAttribute('aria-valuemax') ?? (m instanceof HTMLProgressElement ? m.max : 100));
    return Number.isFinite(now) && now >= (Number.isFinite(max) ? max : 100);
  };
  // the site's own "cancel uploading Resume.pdf" button (Workable): only there while the file uploads
  for (const b of Array.from(doc.querySelectorAll('[aria-label], [title], [data-action="abort"]'))) {
    const t = `${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''}`;
    if ((/\b(cancel|abort|stop)\b.{0,12}\buploading\b/i.test(t) || (b.getAttribute('data-action') === 'abort' && atUpload(b))) && isVisible(b)) return true;
  }
  for (const m of Array.from(doc.querySelectorAll('[role="progressbar"], progress, [class*="progress" i], [class*="spinner" i], [aria-busy="true"], [data-automation-id="file-loading-dots"]'))) {
    if (isVisible(m) && !done(m) && (m.getAttribute('data-automation-id') === 'file-loading-dots' || atUpload(m))) return true;
  }
  for (const m of Array.from(doc.querySelectorAll('[class], [aria-live]'))) {
    if (!uploadish(m) && !m.hasAttribute('aria-live')) continue;
    const t = textOf(m);
    if (t.length < 120 && isVisible(m) && /\b(uploading|processing|parsing|scanning)\b|\b\d{1,2}\s?%/i.test(t) && (uploadish(m) || atUpload(m))) return true;
  }
  return false;
}

// ---------------------------------------------------------------- the application's Submit (Auto bid "Submit by itself")

/** The final button of an application form. */
export const SUBMIT_RE = /\b(submit|send (my )?application|finish|complete (my )?application)\b|^apply( now| for this (job|position|role))?$|^send$/i;
/** Never the application's Submit: other sign-ins, uploads, drafts, search, newsletters, code buttons. */
const NOT_SUBMIT_RE =
  /linked ?in|google|indeed|apple|facebook|microsoft|sign ?in|log ?in|create (an )?account|register|upload|autofill|cancel|cookie|accept|reject|close|dismiss|search|draft|save for later|subscribe|newsletter|alert|refer|feedback|withdraw|\bskip\b|\bcode\b|survey/i;
/** Text that says the site emailed a code. */
const TEXT_CODE =
  /(code|passcode).{0,100}\b(sent|emailed|e-mailed)\b|\b(sent|emailed)\b.{0,100}(code|passcode)|enter (the |your )?(\d+[- ]character |\d+[- ]digit )?(security |verification |one[- ]time )?(code|passcode)|security code|verification code/i;
/** What a site says about a code it does not take. */
const BAD_CODE = /\b(invalid|incorrect|wrong|expired|not valid|not correct|isn't correct|is not correct|does not match|doesn't match|didn't match|did not match|no longer valid|try again)\b/i;
/** Addresses of confirmation pages. */
const CONFIRM_URL = /confirmation|\/thanks?\b|thank-?you|application-?(submitted|complete)|\/success\b|submitted|already-?(received|submitted|applied)/i;

function usableButton(el: Element): boolean {
  return !isOwnUi(el) && isVisible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true';
}

/**
 * Every element that could be the application's Submit: real buttons (also inside open shadow roots) and a design
 * system's own button tag when its real <button> cannot be reached — SmartRecruiters draws its Submit as
 * `<oc-button data-test="footer-submit"><spl-button>…<button> in a shadow root…<span>Submit</span></spl-button></oc-button>`
 * (2026-12-30: "this is submit button. I think extension didn't recognize submit button"). A tag whose inner
 * button IS reachable is left out, so the real button is the one that gets pressed.
 */
export function pressCandidates(doc: Document, sel = 'button, [role="button"], input[type="submit"], a[class*="btn" i], a[class*="button" i]'): Element[] {
  const real = deepQueryAll(doc, sel);
  const inner = 'button, a[href], [role="button"], input[type="submit"]';
  const hosts = deepQueryAll(doc, '*').filter(
    (el) => CUSTOM_BUTTON_TAG.test(el.tagName) && !deepQueryAll(el, inner).length && !(el.shadowRoot && deepQueryAll(el.shadowRoot, inner).length)
  );
  // the innermost tag (SmartRecruiters wraps <spl-button>, the real component, in its own <oc-button>)
  return [...real, ...hosts.filter((e) => !hosts.some((o) => o !== e && e.contains(o)))];
}

/** A Submit button that is there but greyed out (disabled / aria-disabled): the site is not ready yet. */
function greyedSubmit(doc: Document): boolean {
  return pressCandidates(doc).some((e) => {
    if (isOwnUi(e) || !isVisible(e)) return false;
    if (!(e as HTMLButtonElement).disabled && e.getAttribute('aria-disabled') !== 'true') return false;
    const t = labelOfButton(e);
    return !!t && t.length <= 40 && SUBMIT_RE.test(t) && !NOT_SUBMIT_RE.test(t);
  });
}

/** The application's final Submit button on this page (null = none). */
export function findSubmitButton(doc: Document): { el: Element; label: string } | null {
  // Workday: the footer button says "Submit" on the review page
  const wd = Array.from(doc.querySelectorAll('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]')).find(usableButton);
  if (wd) {
    const t = labelOfButton(wd);
    return SUBMIT_RE.test(t) && !NOT_SUBMIT_RE.test(t) ? { el: wd, label: t || 'Submit' } : null;
  }
  let best: { el: Element; label: string; score: number } | null = null;
  for (const c of pressCandidates(doc).filter(usableButton)) {
    const t = labelOfButton(c);
    if (!t || t.length > 40 || !SUBMIT_RE.test(t) || NOT_SUBMIT_RE.test(t)) continue;
    const where = inPage(c);
    if (where.closest('nav, header, [role="navigation"], [role="menubar"]')) continue;
    let score = 1;
    if (/^(submit|send)( my| your)?( job)?( application| app)?$/i.test(t)) score += 4;
    if ((c as HTMLButtonElement).type === 'submit') score += 3;
    if (where.closest('form')) score += 2;
    if (/primary|\bcta\b|btn-success|main-action|submit/i.test(`${c.getAttribute('class') ?? ''} ${where.getAttribute('class') ?? ''}`)) score += 1;
    if (/^apply\b/i.test(t)) score -= 1;
    if (!best || score > best.score) best = { el: c, label: t, score };
  }
  return best ? { el: best.el, label: best.label } : null;
}

/** The error messages the site shows (a "submitted" toast does not count). */
/**
 * The thank-you message with an OFFER to make an account under it (Workday after Submit: "Creating an account enables
 * you to see your application status…" + email / password / verify password): the application is sent.
 */
function postSubmitAccount(doc: Document, text: string, fields: number, passwords: number): boolean {
  if (!passwords || fields > 3 || !TEXT_SUBMITTED.test(text)) return false;
  if (!/(creat(e|ing) (an |your )?account|set (up )?(a |your )?password)/i.test(text)) return false;
  return !findSubmitButton(doc) && !findButton(doc, APPLY_RE, { not: NOT_APPLY_RE });
}

/**
 * Notes that sit in alert boxes but are no errors: Workday's upload note "X.pdf successfully uploaded" (role="alert";
 * it ended two Clio jobs as "Submit did not go through" 1 s after Submit, and Greystar's "problem on step 6"),
 * "… loading", "Saved".
 */
const STATUS_NOTE_RE = /successfully (uploaded|saved|added|attached|removed|deleted|updated)|(uploaded|saved|attached) successfully|upload(ed)? (complete|successful)|\bloading\b|^\s*(saved|uploaded|done)\.?\s*$/i;
const REAL_ERROR_RE = /error|invalid|fail|could not|couldn'?t|unable|not (be )?(uploaded|saved)|required|too (large|big)|wrong/i;
export function isStatusNote(text: string): boolean {
  return STATUS_NOTE_RE.test(text) && !REAL_ERROR_RE.test(text);
}

export function pageErrors(doc: Document): string {
  return deepQueryAll(
    doc,
    '[role="alert"], [aria-live="assertive"], [data-automation-id*="error" i], [class*="error-message" i], [class*="errorMessage" i], [class*="field-error" i], [class*="error-text" i], [class*="helper-text--error" i], .invalid-feedback'
  )
    // (Next.js reads each page's title aloud for screen readers in a hidden role="alert" box: Rippling's
    // "Apply - Senior Software Engineer" was taken for the site's error, 2026-12-07. It never is one.)
    .filter((e) => !isOwnUi(e) && isVisible(e) && !e.closest('next-route-announcer, #__next-route-announcer__'))
    .map((e) => textOf(e))
    .filter((t) => t && t.length < 300 && !TEXT_SUBMITTED.test(t) && !isStatusNote(t))
    .filter((t, i, all) => all.indexOf(t) === i)
    .slice(0, 3)
    .join(' | ');
}

/**
 * Press the application's Submit button ONCE. A real click (debugger) when "Real clicks" is on and the button is
 * really the element at that spot; else a script click. Never clicked twice: the background checks what happened.
 */
export async function submitForm(doc: Document, trusted?: Trusted): Promise<{ clicked: boolean; label?: string; error?: string }> {
  await closeStrayLists(doc, trusted); // (a list left open hides the page and its Submit button)
  let b = findSubmitButton(doc);
  // greyed out for a moment (the site is still checking the form or finishing an upload): waited for, instead of
  // "No Submit button on this page"
  if (!b && greyedSubmit(doc)) {
    b = await waitFor(() => findSubmitButton(doc), 10_000, 500);
  }
  if (!b) return { clicked: false, error: greyedSubmit(doc) ? 'The Submit button stayed greyed out (the site is waiting for something).' : 'No Submit button on this page.' };
  const el = clickTarget(b.el);
  // a box still being typed in / an open suggestion list (Ashby Location) takes the first click: closed first
  const active = doc.activeElement as HTMLElement | null;
  if (active && active !== doc.body && active.matches?.('input, textarea, [role="combobox"], [contenteditable="true"]')) {
    active.blur();
    active.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await sleep(250);
  }
  (el as HTMLElement).scrollIntoView?.({ block: 'center' });
  await sleep(400);
  /** Is the button really under its own middle, or is something lying over it? (a real click goes by the spot) */
  const free = () => {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    // no size to look at (a page with no layout): nothing is known to be over it, so the real click is used
    if (!r || r.width <= 0 || !doc.elementFromPoint) return true;
    const at = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!at) return false;
    // a button drawn inside a custom element (<spl-button>) is reported as that element: its own host, not
    // something lying over it
    for (let h: Element | null = el; h; h = shadowHostOf(h)) if (at === h) return true;
    return at === el || el.contains(at) || at.contains(el) || b.el.contains(at);
  };
  // ONE click and "clicked ✓" was all this used to be, so a press the page simply ignored looked like a sent
  // application and the job ended with "Pressed Submit, but the site did not show a thank-you message"
  // (Greenhouse and others, reported 2026-12-30: "when extension click submit button but there is no effect, but
  // when I click manually the application submitted"). Now it is pressed until the PAGE REACTS — each way is
  // tried only while nothing at all has happened, so an application is never sent twice.
  const reacted = submitReacted(doc, b.el);
  const ways: Array<() => unknown> = [];
  if (trusted) ways.push(async () => (free() ? trusted.click(el) : humanClick(el)));
  ways.push(() => humanClick(el));
  if (el !== b.el) ways.push(() => humanClick(b.el));
  // the custom element the button is drawn inside (SmartRecruiters' <oc-button><spl-button>): some design systems
  // listen for the click on their own tag, not on the <button> in their shadow root
  for (let h = shadowHostOf(b.el); h; h = shadowHostOf(h)) {
    const host = h;
    ways.push(() => humanClick(host));
  }
  // a real Enter on the focused button (a script key press never clicks a button; a real one does)
  if (trusted?.keys) {
    ways.push(async () => {
      (b.el as HTMLElement).focus?.({ preventScroll: true });
      await trusted.keys!(b.el, '\r');
    });
  }
  // the form's own submit, with the button as the submitter (its validation and its submit event, as a press does)
  ways.push(() => {
    const btn = b.el instanceof HTMLButtonElement ? b.el : (el.closest('form')?.querySelector('button[type="submit"]') ?? null);
    const form = (btn ?? b.el).closest('form');
    if (form && btn instanceof HTMLButtonElement && btn.type === 'submit') form.requestSubmit(btn);
    else form?.requestSubmit();
  });
  for (const [i, way] of ways.entries()) {
    try {
      await way();
    } catch {
      /* the next way */
    }
    // the first press gets the longest look (a site that sends in the background shows nothing at once)
    if (await waitFor(() => reacted(), i === 0 ? 3500 : 2500, 200)) return { clicked: true, label: b.label };
  }
  return {
    clicked: false,
    label: b.label,
    error: `Pressed "${b.label}" every way there is (a click, a real click, a real Enter, the form's own submit) and the page did not react at all.`
  };
}

/**
 * Did the page react to the Submit press? Anything counts: another address, the button gone, busy or renamed
 * ("Submitting…"), a message that was not there, the page redrawn. Nothing at all = the press did not land, and
 * the next way is tried.
 */
function submitReacted(doc: Document, btn: Element): () => boolean {
  // the form really being sent counts at once, even when the page shows nothing of it yet
  let sent = false;
  doc.addEventListener('submit', () => (sent = true), { capture: true, once: true });
  const state = (el: Element) =>
    `${(el as HTMLButtonElement).disabled ? 1 : 0}|${el.getAttribute('aria-disabled') ?? ''}|${el.getAttribute('aria-busy') ?? ''}|${labelOfButton(el)}`;
  const url = doc.location.href;
  const size = doc.body?.innerHTML.length ?? 0;
  const errs = pageErrors(doc);
  const text = pageText(doc).slice(0, 4000);
  // the button AND the custom element it is drawn inside (a design system shows its "sending" on its own tag)
  const watched: Element[] = [btn];
  for (let h = shadowHostOf(btn); h; h = shadowHostOf(h)) watched.push(h);
  const was = watched.map(state).join(String.fromCharCode(10));
  return () => {
    if (sent) return true;
    if (doc.location.href !== url) return true;
    if (!btn.isConnected || watched.map(state).join(String.fromCharCode(10)) !== was) return true;
    if (pageErrors(doc) !== errs) return true;
    if (Math.abs((doc.body?.innerHTML.length ?? 0) - size) > 200) return true;
    const now = pageText(doc).slice(0, 4000);
    return now !== text && Math.abs(now.length - text.length) > 40;
  };
}

export interface SubmitState {
  /**
   * confirmed = the site says the application was sent; code = it asks for the code it emailed; email = it asks to
   * click a link in an email; account = it wants a password made to complete the application; captcha = a human
   * check; errors = it shows problems; form = the Submit button is still
   * there (busy, or nothing happened); other = something else.
   */
  kind: 'confirmed' | 'code' | 'account' | 'email' | 'captcha' | 'errors' | 'form' | 'other';
  /** The site's words (thank-you sentence, error text, code request). */
  text?: string;
  /** Characters of the code (boxes / max length), when the page tells. */
  codeLength?: number;
  /** (code) The site says the code that was typed is wrong / expired. */
  refused?: boolean;
  /** (errors) The questions the site marks as missing / wrong (their labels). */
  fields?: string[];
  submitThere: boolean;
  /** A CAPTCHA widget is on the page (solved or not): Submit is pressed only once then. */
  captcha?: boolean;
  /** That CAPTCHA is Cloudflare's box: a click on it may be all it needs (you are called for it). */
  cloudflare?: boolean;
  /** (confirmed) The site says the application was in already: received before (an earlier Submit of this posting). */
  already?: boolean;
  /** (errors) The site refuses an application from this person (one per person: Ashby's "We couldn't submit…"). */
  blocked?: boolean;
  /** A blank page, only a spinner, or the Submit button busy ("Submitting…"): the site is still sending / loading. */
  loading?: boolean;
}

/**
 * Thank-you words of a company's own choosing, read only on a page with no form and no Submit left ("Thank you for
 * your interest in …", "we will be in touch", "Our team is reviewing applications").
 */
const SOFT_THANKS =
  /\bthank(s| you)\b[^.!?]{0,120}\b(interest|applying|application|submission|submitting)\b|\bwe('ll| will) be in touch\b|\b(our team|we)( is| are| will be)? review(ing)? (your |the |all )?(application|submission)s?\b/i;

/** The success box a site draws after Submit (Ashby: role=status, data-highlight=positive, "Success"): its words. */
function successBox(doc: Document): string {
  const box =
    doc.querySelector('.ashby-application-form-success-container') ??
    Array.from(doc.querySelectorAll('[role="status"][data-highlight="positive"], [role="status"][class*="success" i]')).find((b) =>
      /^(success|submitted|thank you|application (submitted|received|sent))\b/i.test(textOf(b.querySelector('h1, h2, h3') ?? b).trim())
    );
  if (!box || !isVisible(box)) return '';
  return textOf(box).replace(/\s+/g, ' ').trim().slice(0, 200) || 'Success';
}

/** "You must create a new password below to complete your application", "Your application is not complete". */
const TEXT_PASSWORD_TO_COMPLETE =
  /\b(create|set|choose|enter) (a |an |your )?(new )?(password|account)\b[^.!]{0,80}\b(complete|finish|submit) (your |the |this )?application\b|\byour application is not (yet )?complete\b/i;

/** After Submit was pressed: what does the page say now? */
export function submitState(doc: Document): SubmitState {
  const text = pageText(doc);
  const submit = findSubmitButton(doc);
  const captcha = visibleCaptcha(doc);
  const base = { submitThere: !!submit, ...(captcha ? { captcha } : {}), ...(captcha && cloudflareBox(doc) ? { cloudflare: true } : {}) };
  const around = (i: number, len: number) => text.slice(Math.max(0, i - 40), i + len + 100).trim();
  // a CAPTCHA already solved (its box ticked: by you or a captcha helper) is no stop: the page is read as usual
  if (captcha && captchaSolved(doc) !== true) {
    const said = pageErrors(doc);
    return { ...base, kind: 'captcha', ...(said ? { text: said } : {}) };
  }
  // Workday after a guest Submit: "Congratulations! One more step! Your application is not complete! You must create a
  // new password below to complete your application." with Password / Verify Password (Pitney Bowes, 2026-12-07: read
  // as "the form is still there"). The account it asks for completes the application.
  const ask = TEXT_PASSWORD_TO_COMPLETE.exec(text);
  if (ask && passwordInputs(doc).length) return { ...base, kind: 'account', text: around(ask.index, ask[0].length) };
  const errs = pageErrors(doc);
  // the site refuses an application from this person (Ashby's "We couldn't submit your application"): no retry helps
  const blocked = blockedBox(doc);
  if (blocked) return { ...base, kind: 'errors', blocked: true, text: blocked };
  const thanks = TEXT_SUBMITTED.exec(text);
  if (thanks && !errs && (!submit || CONFIRM_URL.test(doc.location.href) || readFormSync(doc).length < 2)) return { ...base, kind: 'confirmed', text: around(thanks.index, thanks[0].length) };
  // the site says this application is in already (Lever's "already-received" page; or its message on the form after
  // Submit): it was received before, so it counts as applied
  const already = TEXT_ALREADY.exec(text);
  if (already && (!submit || CONFIRM_URL.test(doc.location.href) || readFormSync(doc).length < 2 || TEXT_ALREADY.test(errs))) {
    return { ...base, kind: 'confirmed', already: true, text: around(already.index, already[0].length) };
  }
  // a confirmation address (Greenhouse ".../job_app/confirmation?…": "Yay! … Check your inbox for next steps") with no
  // form and no Submit left: sent, whatever words the company chose (its "check your inbox" is not a link to click)
  if (!submit && !errs && CONFIRM_URL.test(doc.location.href) && readFormSync(doc).length < 2 && !codeInputs(doc).length) {
    return { ...base, kind: 'confirmed', text: (doc.querySelector('h1, h2')?.textContent ?? text).replace(/\s+/g, ' ').trim().slice(0, 160) };
  }
  // the success box the site draws in place of the form (Ashby's "Success" box, whatever words the company chose:
  // Crosswalk Health, 2026-12-07, "Thank you for your interest … Our team is reviewing applications and will be in
  // touch"), or such words on a page with no form and no Submit left
  if (!submit && !errs && !codeInputs(doc).length) {
    const box = successBox(doc);
    if (box) return { ...base, kind: 'confirmed', text: box };
    const soft = SOFT_THANKS.exec(text);
    if (soft && readFormSync(doc).length < 2 && !TEXT_EMAIL_SENT.test(text)) return { ...base, kind: 'confirmed', text: around(soft.index, soft[0].length) };
  }
  const code = codeInputs(doc);
  const asks = TEXT_CODE.exec(text);
  // the site refused the code that was typed ("Incorrect security code", "The code is invalid or expired", or the
  // code boxes marked wrong): at once, not after a wait, and never taken for a form error (no new Submit then)
  const refused = !!code.length && !!errs && ((/\b(code|passcode)\b/i.test(errs) && BAD_CODE.test(errs)) || code.some((c) => c.getAttribute('aria-invalid') === 'true'));
  if (code.length && asks && (refused || (code.some((c) => !c.value.trim()) && !errs))) {
    const max = code[0]!.maxLength;
    const codeLength = code.length > 1 ? code.length : max > 3 && max <= 12 ? max : undefined;
    return refused ? { ...base, kind: 'code', codeLength, refused, text: errs } : { ...base, kind: 'code', codeLength, text: around(asks.index, asks[0].length) };
  }
  // the site marks questions (aria-invalid, an error line in the question's box) even without a message on top
  const flagged = submit ? [...new Set(readFormSync(doc).filter((r) => r.field.invalid).map((r) => r.field.label.replace(/\s*\*\s*$/, '').slice(0, 60)))].slice(0, 5) : [];
  if (errs || flagged.length) {
    const named = flagged.length ? `The site marks ${flagged.map((l) => `"${l}"`).join(', ')} as missing or wrong${errs ? ` (it says: ${errs})` : ''}.` : errs;
    return { ...base, kind: 'errors', text: named, ...(flagged.length ? { fields: flagged } : {}) };
  }
  if (!submit && TEXT_EMAIL_SENT.test(text) && readFormSync(doc).length < 3) return { ...base, kind: 'email', text: text.slice(0, 160) };
  // a blank page or a spinner with no Submit left, or the Submit button busy ("Submitting…", a spinner on it): the site
  // is still sending / loading its answer
  return { ...base, kind: submit ? 'form' : 'other', ...((!submit && stillLoading(doc)) || submitBusy(doc) ? { loading: true } : {}) };
}

/**
 * The Submit button shows the site is sending: "Submitting…" (Workable behind the slow proxy, 2026-12-06: still so
 * after 90 s), or a switched-off Submit with a spinner on it (Rippling's "Apply" with its "Loading..." circle).
 */
export function submitBusy(doc: Document): boolean {
  return deepQueryAll(doc, 'button, [role="button"], input[type="submit"]').some((c) => {
    if (isOwnUi(c) || !isVisible(c)) return false;
    const t = labelOfButton(c);
    if (t.length <= 40 && /^(submitting|sending|processing|please wait|loading|applying|saving)\b/i.test(t)) return true;
    const off = (c as HTMLButtonElement).disabled || c.getAttribute('aria-disabled') === 'true' || c.getAttribute('aria-busy') === 'true';
    if (!off || (t && !SUBMIT_RE.test(t))) return false;
    return !!c.querySelector('[data-testid*="spinner" i], [class*="spinner" i], [class*="loading" i], [aria-label^="loading" i], [role="progressbar"], [aria-busy="true"]');
  });
}
