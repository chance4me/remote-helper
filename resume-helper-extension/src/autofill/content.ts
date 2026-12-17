/**
 * Autofill page script (runs in every frame of a job-site tab, injected only on demand).
 * Answers the background: read the form, fill answers, mark fields, train, attach the resume.
 */
import { detectPlatform, type FieldAnswer, type RecipeData } from 'resume-helper-shared';
import { center, deepQueryAll, humanClick, isOwnUi, isVisible, setNativeValue, sleep, textOf, typeText, waitFor } from './dom-util';
import { attachVerified, fillField, focusedOn, pageShowsFile, pickAnyLeaf, siteTook, type Choose, type FillAnswer, type FillResult, type Trusted } from './filler';
import { SUBMIT_RE, classifyPage, closeStrayLists, findSubmitButton, isStatusNote, pageAct, settle, submitForm, submitState, uploadsBusy, wdStep, workdayBlankStep, workdayBusy } from './page-kind';
import { PageUi, Trainer } from './page-ui';
import type { AutofillFrameMessage, AutofillPageMessage } from './protocol';
import { comboDisplay, harvestOptions, isPromptBox, openPromptDialogs, readForm, readFormSync, refForElement, type FieldRef, type ReadResult, type ScannedField } from './reader';
import { isSourceQuestion } from './rules';
import { Tooltip } from './tooltip';

declare global {
  interface Window {
    __rhAutofill?: boolean;
  }
}

async function send<T = any>(msg: AutofillPageMessage): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as ({ ok?: boolean; message?: string } & T) | undefined;
  if (!res) throw new Error('No answer from the extension.');
  if (res.ok === false) throw new Error(res.message || 'Extension error.');
  return res;
}

const trusted: Trusted = {
  async click(el) {
    (el as HTMLElement).scrollIntoView?.({ block: 'center' });
    await sleep(60);
    const { x, y } = center(el);
    return send<{ done: boolean }>({ type: 'af-trusted', op: 'click', x, y })
      .then((r) => r.done)
      .catch(() => false);
  },
  // real typing goes to the box that HAS the focus: never sent when that is not this box (a box the site took off the
  // page, or one that would not take the focus), or the keys land in another field
  async insertText(el, text) {
    (el as HTMLElement).focus();
    if (!focusedOn(el)) return false;
    return send<{ done: boolean }>({ type: 'af-trusted', op: 'insertText', text })
      .then((r) => r.done)
      .catch(() => false);
  },
  async keys(el, text) {
    (el as HTMLElement).focus();
    if (!focusedOn(el)) return false;
    return send<{ done: boolean }>({ type: 'af-trusted', op: 'keys', text })
      .then((r) => r.done)
      .catch(() => false);
  }
};

/**
 * The box an answer goes into: the one under its id while that is still the same field (`sig`) and on the page,
 * else the same field in this read (`sig`, then label), else in a fresh read (`reread`, no list opened), which is
 * then kept under this id. `used` = boxes already taken in this batch. undefined = the field is not on the page.
 */
export async function locateRef(a: FillAnswer, scan: ReadResult | null, used: Set<FieldRef>, reread: () => Promise<ReadResult>): Promise<FieldRef | undefined> {
  const byId = scan?.refs.get(a.id);
  if (byId && (!a.sig || byId.field.sig === a.sig) && byId.el.isConnected) return byId;
  const label = a.label ?? byId?.field.label;
  if (!label && !a.sig) return undefined;
  const find = (refs: Iterable<FieldRef>) => {
    const list = [...refs].filter((r) => !used.has(r) && r.el.isConnected);
    return (a.sig ? list.find((r) => r.field.sig === a.sig) : undefined) ?? (label ? list.find((r) => r.field.label === label && (!byId || r.kind === byId.kind)) : undefined);
  };
  const inScan = scan ? find(scan.refs.values()) : undefined;
  if (inScan) return inScan;
  const fresh = await reread();
  const hit = find(fresh.refs.values());
  if (!hit) return undefined;
  if (byId?.field.options?.length && !hit.field.options?.length) hit.field.options = byId.field.options;
  hit.field.id = a.id;
  scan?.refs.set(a.id, hit);
  return hit;
}

export function startAutofill(): void {
  if (window.__rhAutofill) {
    // injected again (the background restarted and forgot this frame): just say hello again
    void send({ type: 'af-hello', url: location.href, top: window === window.top }).catch(() => undefined);
    return;
  }
  window.__rhAutofill = true;

  const doc = document;
  let ui: PageUi | null = null;
  let scan: ReadResult | null = null;
  let recipes: RecipeData[] = [];
  let trainer: Trainer | null = null;
  let tooltip: Tooltip | null = null;
  const getUi = () => (ui ??= new PageUi(doc));

  /**
   * The field an answer is for. The ids (f7…) are given again on every read of the page, and sites draw parts of the
   * form again (Greenhouse redraws its Education block after another answer: "school0" becomes "school1"), so the id
   * alone can point at a different box or at one that is no longer on the page. Typing for real into a box that is
   * gone sends the keys to whatever box has the focus (the School answer typed into "Location (City)"). So: the id
   * when it is still the same field and on the page, else the same field (`sig`, then label) on a fresh read.
   */
  const refForAnswer = (a: FillAnswer, used: Set<FieldRef>) => locateRef(a, scan, used, () => readForm(doc, { recipes, harvest: false }));

  const doScan = async (harvest = true, skip?: string[]) => {
    scan = await readForm(doc, { recipes, harvest, skip: skip?.length ? new Set(skip) : undefined });
    return scan;
  };

  /** A list opened a deeper level we did not expect: DeepSeek picks one of its options (same rules as the form). */
  const choose: Choose = async (question, options) => {
    const field = { id: 'sub1', kind: 'single_choice', label: question, required: true, sig: '', options: options.map((t, i) => ({ k: `o${i + 1}`, t })) } as ScannedField;
    const r = await send<{ answer: FieldAnswer }>({ type: 'af-generate', field }).catch(() => null);
    const a = r?.answer;
    if (!a || a.status !== 'ok') return null;
    const key = a.pick?.[0];
    return (key && field.options!.find((o) => o.k === key)?.t) || a.text || null;
  };

  // ---------------------------------------------------------------- tooltip (hybrid)
  let profileCache: Promise<{ name: string; email: string; fields: Record<string, string> } | null> | null = null;
  const tooltipDeps = {
    async refFor(el: Element): Promise<FieldRef | null> {
      if (isOwnUi(el)) return null;
      let hit = scan ? refForElement(scan, el) : undefined;
      if (!hit) {
        // quick read without opening dropdowns (the tooltip must appear at once)
        const refs = readFormSync(doc);
        const map = new Map(refs.map((r, i) => [`t${i + 1}`, r]));
        refs.forEach((r, i) => (r.field.id = `t${i + 1}`));
        hit = refForElement({ fields: refs.map((r) => r.field), refs: map }, el);
      }
      return hit ?? null;
    },
    profile() {
      profileCache ??= send<{ profile: { name: string; email: string; fields: Record<string, string> } | null }>({ type: 'af-tooltip-data' })
        .then((r) => r.profile)
        .catch(() => null);
      return profileCache;
    },
    async generate(ref: FieldRef): Promise<FieldAnswer> {
      if (ref.kind === 'combobox' && !ref.field.options?.length) await harvestOptions([ref], { all: true });
      const r = await send<{ answer: FieldAnswer }>({ type: 'af-generate', field: ref.field });
      return r.answer;
    },
    learn(ref: FieldRef, answer: string) {
      void send({ type: 'af-learn', items: [{ question: ref.field.label, kind: ref.field.kind, answer }] }).catch(() => undefined);
    },
    trusted
  };

  // ---------------------------------------------------------------- messages from the background
  chrome.runtime.onMessage.addListener((msg: AutofillFrameMessage, _sender, sendResponse) => {
    if (!msg?.type?.startsWith('af-frame-')) return undefined;
    const reply = (p: Promise<unknown>) => {
      p.then(
        (v) => sendResponse({ ok: true, ...(v as object) }),
        (e) => sendResponse({ ok: false, message: e instanceof Error ? e.message : String(e) })
      );
      return true;
    };
    switch (msg.type) {
      case 'af-frame-scan':
        recipes = msg.recipes ?? [];
        return reply(doScan(msg.harvest !== false, msg.skip).then((s) => ({ fields: s.fields, url: location.href, top: window === window.top })));

      case 'af-frame-fill':
        return reply(
          (async () => {
            if (!scan) await doScan();
            const results: FillResult[] = [];
            const used = new Set<FieldRef>();
            for (const a of msg.answers) {
              const ref = await refForAnswer(a, used);
              if (ref) used.add(ref);
              if (!ref) {
                results.push({ id: a.id, status: 'failed', reason: 'Field is gone (page changed).' });
                continue;
              }
              const r = { ...(await fillField(ref, a, msg.trusted ? trusted : undefined, choose)), id: a.id };
              getUi().mark(ref, r.status);
              results.push(r);
              scan?.refs.set(a.id, ref); // (the second look below finds the box that was filled)
              await sleep(120);
            }
            // second look: some sites (Rippling) empty a box a moment later (their own state never got the value).
            // Type those again with real key presses.
            await sleep(900);
            for (const [i, a] of msg.answers.entries()) {
              const ref = scan!.refs.get(a.id);
              const res = results[i];
              if (!ref || !res || res.status !== 'filled' || ref.kind !== 'native_text' || !a.text) continue;
              const el = ref.el as HTMLInputElement | HTMLTextAreaElement;
              // still there, and the site's own state has it too (its value attribute caught up)
              if (!el.isConnected || (el.value.trim() && siteTook(el, el.getAttribute('value')))) continue;
              if (el.value.trim()) setNativeValue(el, '');
              el.focus();
              el.select?.();
              if (msg.trusted) await trusted.insertText(el, a.text);
              else typeText(el, a.text);
              el.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
              el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
              await sleep(600);
              results[i] = !el.value.trim()
                ? { ...res, status: 'failed', reason: 'The site cleared this field after it was filled: type it by hand.' }
                : siteTook(el, el.getAttribute('value'))
                  ? { ...res, value: el.value }
                  : { ...res, status: 'check', reason: 'The site may not have taken this value: check it (type it again if it disappears).', value: el.value };
              getUi().mark(ref, results[i]!.status);
            }
            return { results };
          })()
        );

      case 'af-frame-mark':
        for (const m of msg.marks) {
          const ref = scan?.refs.get(m.id);
          if (ref) getUi().mark(ref, m.status);
        }
        sendResponse({ ok: true });
        return false;

      case 'af-frame-clear':
        ui?.clearMarks();
        ui?.clearBadges();
        sendResponse({ ok: true });
        return false;

      case 'af-frame-focus': {
        const ref = scan?.refs.get(msg.id);
        if (ref) {
          (ref.container as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
          (ref.el as HTMLElement).focus?.({ preventScroll: true });
          const u = getUi();
          u.showBadges([ref]);
          setTimeout(() => u.clearBadges(), 2500);
        }
        sendResponse({ ok: !!ref });
        return false;
      }

      case 'af-frame-train':
        if (!msg.on) {
          trainer?.stop();
          trainer = null;
          sendResponse({ ok: true });
          return false;
        }
        recipes = msg.recipes ?? [];
        return reply(
          (async () => {
            await doScan(false);
            trainer?.stop();
            trainer = new Trainer(
              getUi(),
              doc,
              {
                refs: () => [...(scan?.refs.values() ?? [])],
                reread: async (draft) => {
                  scan = await readForm(doc, { recipes: [...recipes, draft], harvest: false });
                },
                save: async (draft, scope) => {
                  const r = await send<{ message: string; recipes: RecipeData[] }>({ type: 'af-recipe-save', url: location.href, data: draft, scope });
                  recipes = r.recipes;
                  await doScan(false);
                  return r.message;
                },
                exit: () => {
                  trainer?.stop();
                  trainer = null;
                }
              },
              detectPlatform(location.href)
            );
            return { fields: scan!.fields.length };
          })()
        );

      case 'af-frame-attach':
        return reply(
          (async () => {
            const inputs = Array.from(doc.querySelectorAll<HTMLInputElement>('input[type="file"]')).filter((i) => !isOwnUi(i));
            if (!inputs.length) return { attached: false };
            const ctxText = (i: HTMLInputElement) => `${i.name} ${i.id} ${i.getAttribute('aria-label') ?? ''} ${i.closest('div,section,fieldset')?.textContent ?? ''}`.toLowerCase();
            const score = (i: HTMLInputElement) => {
              const t = ctxText(i);
              const isCover = /cover/.test(t);
              const isResume = /resume|cv\b/.test(t);
              return msg.kind === 'cover' ? (isCover ? 3 : -5) : (isResume ? 2 : 0) - (isCover ? 3 : 0);
            };
            const ownText = (i: HTMLInputElement) =>
              `${i.name} ${i.id} ${i.getAttribute('aria-label') ?? ''} ${i.getAttribute('data-automation-id') ?? ''} ${(i.labels?.[0]?.textContent ?? '').slice(0, 80)} ${(i.closest('div,section,fieldset')?.textContent ?? '').slice(0, 160)}`
                .replace(/[_-]+/g, ' ')
                .toLowerCase();
            const wrongBox = (i: HTMLInputElement) => {
              const t = ownText(i);
              const cover = /\bcover\b|motivation(al)? letter|letter of (interest|intent|motivation)/.test(t);
              const resume = /\bresume\b|\bcv\b|curriculum/.test(t);
              return msg.kind === 'cover' ? resume && !cover : cover && !resume;
            };
            const file = () => new File([Uint8Array.from(atob(msg.base64), (c) => c.charCodeAt(0))], msg.fileName, { type: msg.mime });
            // the field the scan found (when the site re-rendered it: the best-matching file input instead)
            let target = msg.localId ? scan?.refs.get(msg.localId)?.el : undefined;
            if (target && !target.isConnected) target = undefined;
            // the ids (f7…) are given again on every read of the page: a box that says it is for the OTHER file
            // (the resume's id now pointing at "Cover Letter", or the other way) is not used, the best match is
            if (target instanceof HTMLInputElement && wrongBox(target)) target = undefined;
            if (target instanceof HTMLInputElement && target.type === 'file') return attachVerified(target, file());
            const input = inputs.sort((a, b) => score(b) - score(a))[0];
            if (input && score(input) >= 0) {
              const r = await attachVerified(input, file());
              // the site's own error: said as it is (the page needs a reload); a slow upload that is still going
              // ("pending") is waited for, not called a failure (Greenhouse behind the slow proxy, 2026-12-07)
              if (r.attached || r.error || r.pending) return r;
            }
            // no cover-letter upload: a "Cover letter" text box gets the text instead
            if (msg.kind === 'cover' && msg.text) {
              const s = scan ?? (await doScan(false));
              const ref = [...s.refs.values()].find((r) => (r.kind === 'native_text' || r.kind === 'contenteditable') && /cover letter/i.test(r.field.label));
              if (ref) {
                const r = await fillField(ref, { id: ref.field.id, text: msg.text });
                getUi().mark(ref, r.status);
                return { attached: false, filledText: r.status === 'filled' || r.status === 'check' };
              }
            }
            return { attached: false };
          })()
        );

      case 'af-frame-next':
        return reply(nextStep(doc));

      case 'af-frame-options':
        // "type to search" boxes where typing found nothing: opened again WITHOUT typing; a plain list (its options
        // were not read the first time) gets them now, so DeepSeek can pick one
        return reply(
          (async () => {
            if (!scan) await doScan(false);
            const fields: Array<{ id: string; kind: string; options: Array<{ k: string; t: string }> }> = [];
            for (const id of msg.ids) {
              const ref = scan!.refs.get(id);
              if (!ref || ref.kind !== 'combobox') continue;
              const kind = ref.field.kind;
              ref.field.kind = 'single_choice';
              ref.field.options = undefined;
              await harvestOptions([ref], { all: true });
              const after = ref.field as ScannedField; // (set by harvestOptions)
              if (after.options?.length && after.kind !== 'search_choice') fields.push({ id, kind: after.kind, options: after.options });
              else after.kind = kind;
            }
            return { fields };
          })()
        );

      case 'af-frame-shows':
        sendResponse({ ok: true, shown: pageShowsFile(doc, msg.text) });
        return false;

      case 'af-frame-source-pick':
        return reply(
          (async () => {
            // a fresh read of the page (no dropdown opened): the required source lists that show nothing yet
            const s = await doScan(false);
            const picked: Array<{ label: string; value: string }> = [];
            for (const ref of s.refs.values()) {
              if (ref.kind !== 'combobox' || !ref.field.required || !isSourceQuestion(ref.field.label) || comboDisplay(ref.el).trim()) continue;
              if (ref.el instanceof HTMLInputElement && ref.el.value.trim() && !isPromptBox(ref.el)) continue;
              const ok = await pickAnyLeaf(ref, '', msg.trusted ? trusted : undefined, choose);
              getUi().mark(ref, ok ? 'filled' : 'failed');
              if (ok) picked.push({ label: ref.field.label, value: comboDisplay(ref.el).slice(0, 120) });
            }
            return { picked };
          })()
        );

      case 'af-frame-collect':
        return reply(
          (async () => {
            const s = await readForm(doc, { recipes, harvest: false });
            return { fields: s.fields.map((f) => ({ label: f.label, kind: f.kind, current: f.current ?? '', sig: f.sig })) };
          })()
        );

      case 'af-frame-rect': {
        // top frame: where is the iframe with this URL? (for real clicks inside iframes)
        const frames = Array.from(doc.querySelectorAll('iframe'));
        const hit = frames.find((f) => f.src && (f.src === msg.url || msg.url.startsWith(f.src.split('#')[0]!))) ?? (frames.length === 1 ? frames[0] : undefined);
        const r = hit?.getBoundingClientRect();
        sendResponse({ ok: !!r, x: r?.left ?? 0, y: r?.top ?? 0 });
        return false;
      }

      case 'af-frame-html':
        sendResponse({ ok: true, html: snapshotHtml(doc), url: location.href, fields: scan?.fields ?? [] });
        return false;

      case 'af-frame-page':
        // a Workday full-screen picker left open hides the whole step (its form read as "no form": Quantiphi,
        // 2026-12-07): closed with its "Done" before the page is looked at
        if (openPromptDialogs(doc).length) {
          return reply(
            (async () => {
              await closeStrayLists(doc, trusted);
              return { info: classifyPage(doc, { title: msg.title }), url: location.href, top: window === window.top };
            })()
          );
        }
        sendResponse({ ok: true, info: classifyPage(doc, { title: msg.title }), url: location.href, top: window === window.top });
        return false;

      case 'af-frame-act':
        return reply(
          (async () => {
            const r = await pageAct(doc, msg.action, trusted);
            scan = null; // the page changes: read it again next time
            if (r.done) await settle(doc);
            return r;
          })()
        );

      case 'af-frame-submit':
        // Auto bid "Submit by itself": `dry` only says whether this frame has the Submit button
        if (msg.dry) {
          // (a list left open hides the page and its Submit button: closed first)
          return reply(
            (async () => {
              await closeStrayLists(doc, trusted);
              const b = findSubmitButton(doc);
              return { found: !!b, label: b?.label };
            })()
          );
        }
        return reply(
          (async () => {
            const r = await submitForm(doc, trusted);
            scan = null;
            return r;
          })()
        );

      case 'af-frame-uploads':
        sendResponse({ ok: true, busy: uploadsBusy(doc) });
        return false;

      case 'af-frame-submit-state':
        sendResponse({ ok: true, state: submitState(doc), url: location.href });
        return false;

      case 'af-frame-tooltip':
        if (msg.enabled) {
          tooltip ??= new Tooltip(doc, tooltipDeps);
          tooltip.setEnabled(true);
        } else tooltip?.setEnabled(false);
        sendResponse({ ok: true });
        return false;
    }
    return undefined;
  });

  void send({ type: 'af-hello', url: location.href, top: window === window.top }).catch(() => undefined);
}

/**
 * The page for a failure snapshot WITHOUT secrets: password boxes (React writes the typed password into the value
 * attribute: the job-site password was in Workday sign-up snapshots) show "••••••" instead.
 */
export function snapshotHtml(doc: Document): string {
  const clone = doc.documentElement.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('input[type="password"], input[autocomplete="new-password"], input[autocomplete="current-password"]').forEach((i) => {
    i.setAttribute('value', i.getAttribute('value') ? '••••••' : '');
  });
  return clone.outerHTML.slice(0, 7_500_000);
}

// ---------------------------------------------------------------- multi-step forms (Workday…)

/** Final buttons (SUBMIT_RE): never clicked by "Next"; only Auto bid's Submit step presses them (submitForm). */
/** Buttons that are not "next": other sign-ins, uploads, going back, dialogs, list editing, drafts. */
const NOT_NEXT_RE =
  /linked ?in|google|indeed|apple|facebook|microsoft|sign ?in|log ?in|create (an )?account|register|upload|autofill|r[eé]sum[eé]|\bback\b|previous|\bprev\b|cancel|cookie|accept|reject|close|dismiss|add (another|more|new)|\bremove\b|\bdelete\b|\bedit\b|search|save (as )?draft|save for later|\bskip\b|\bexit\b|withdraw/i;

/** How much a button text means "go to the next step" (0 = not a next button). */
export function nextScore(text: string): number {
  const x = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!x || x.length > 40 || NOT_NEXT_RE.test(x) || SUBMIT_RE.test(x)) return 0;
  if (/^(next|continue|proceed)\b/.test(x)) return 10;
  if (/^save (and|&) (continue|next|proceed)\b/.test(x)) return 10;
  if (/^(next step|next page|go to (the )?next|continue to)\b/.test(x)) return 9;
  if (/^review\b/.test(x)) return 6; // "Review" goes to the review page (never Submit)
  if (/^[→›»>]+$/.test(x)) return 5;
  return 0;
}

function buttonText(el: Element): string {
  return (textOf(el) || (el as HTMLInputElement).value || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
}

/**
 * The button that goes to the next step of a multi-step form, and whether the final Submit is on this page.
 * Every visible button is scored: its words (Next, Continue, Save and Continue, Review, arrows…), sitting
 * in a bottom / fixed bar, looking like the main button; site menus count against it. Workday's footer
 * button is used first (on its review page it says "Submit": never clicked).
 */
export function findNextButton(doc: Document): { el?: Element; label?: string; submit: boolean } {
  const usable = (el: Element) => !isOwnUi(el) && isVisible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true';
  const wd = Array.from(doc.querySelectorAll('[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]')).find(usable);
  if (wd) {
    const t = buttonText(wd) || 'Next';
    // on the review page the same Workday button is "Submit": never click it
    if (SUBMIT_RE.test(t) || /^apply\b/i.test(t)) return { submit: true };
    return { el: wd, label: t, submit: false };
  }
  const cands = deepQueryAll(doc, 'button, [role="button"], input[type="submit"], input[type="button"], a[href], a[class*="btn" i], a[class*="button" i]').filter(usable);
  let best: { el: Element; label: string; score: number } | null = null;
  let submit = false;
  for (const c of cands) {
    const t = buttonText(c);
    const inMenu = !!c.closest('nav, header, [role="navigation"], [role="menubar"]');
    if (t.length <= 40 && SUBMIT_RE.test(t) && !NOT_NEXT_RE.test(t) && !inMenu) submit = true;
    let score = nextScore(t);
    if (!score) continue;
    if (c.closest('footer, [class*="footer" i], [data-automation-id*="footer" i], [class*="bottom" i], [class*="actions" i], [class*="navigation" i], [class*="stepper" i]')) score += 2;
    if (/primary|\bcta\b|btn-success|main-action|submit/i.test(c.getAttribute('class') ?? '') || (c as HTMLButtonElement).type === 'submit') score += 2;
    if (inMenu) score -= 6;
    if (c.tagName === 'A' && !/btn|button/i.test(c.getAttribute('class') ?? '')) score -= 2; // a plain text link
    if (score >= 5 && (!best || score > best.score)) best = { el: c, label: t, score };
  }
  return best ? { el: best.el, label: best.label, submit } : { submit };
}

/**
 * A Submit / Next button that is on the page but switched off (disabled / aria-disabled): the site waits for
 * something (Workable keeps "Submit application" greyed out while the resume uploads and its hidden check runs).
 * Its words, '' = none.
 */
export function greyedButton(doc: Document): string {
  for (const c of deepQueryAll(doc, 'button, [role="button"], input[type="submit"], input[type="button"]')) {
    if (isOwnUi(c) || !isVisible(c)) continue;
    if (!(c as HTMLButtonElement).disabled && c.getAttribute('aria-disabled') !== 'true') continue;
    if (c.closest('nav, header, [role="navigation"], [role="menubar"]')) continue;
    const t = buttonText(c);
    if (t.length <= 40 && ((SUBMIT_RE.test(t) && !NOT_NEXT_RE.test(t)) || nextScore(t) >= 5)) return t;
  }
  return '';
}

function errorText(doc: Document): string {
  return Array.from(doc.querySelectorAll('[role="alert"], [data-automation-id*="error" i], [class*="error-message" i], [class*="errorMessage" i], [class*="field-error" i]'))
    .filter((e) => !isOwnUi(e) && isVisible(e))
    .map((e) => textOf(e))
    .filter((t) => t && t.length < 300 && !isStatusNote(t)) // ("X.pdf successfully uploaded" is no problem)
    .slice(0, 3)
    .join(' | ');
}

function fieldsSignature(doc: Document): string {
  return readFormSync(doc)
    .map((r) => r.field.label)
    .join('|');
}

/** Click "Next" / "Continue" (never Submit) and wait until the next step shows, or the site shows errors. */
/** How long Workday may keep its "Save and Continue" greyed out (saving / drawing a step) before we give up. */
export const WD_BUSY_WAIT_MS = 90_000;

export async function nextStep(
  doc: Document,
  busyWaitMs = WD_BUSY_WAIT_MS
): Promise<{ clicked: boolean; label?: string; submit: boolean; moved?: boolean; errors?: string; busy?: boolean; greyed?: string }> {
  // Workday greys out "Save and Continue" while it saves the last step or draws this one: wait, never "no button"
  if (workdayBusy(doc)) await waitFor(() => !workdayBusy(doc), busyWaitMs, 500);
  // a list left open (Workday "Field of Study", "Type to Add Skills") hides the whole page and its buttons: closed
  await closeStrayLists(doc, trusted);
  let found = findNextButton(doc);
  // a Submit / Next that is there but greyed out (Workable while the resume uploads): waited for, never "no button"
  if (!found.el && !found.submit && (greyedButton(doc) || uploadsBusy(doc))) {
    await waitFor(() => {
      const f = findNextButton(doc);
      return f.el || f.submit ? f : null;
    }, busyWaitMs, 500);
    found = findNextButton(doc);
  }
  if (!found.el) {
    const greyed = found.submit ? '' : greyedButton(doc);
    return { clicked: false, submit: found.submit, busy: workdayBusy(doc) || !!greyed, greyed: greyed || undefined };
  }
  const before = { url: location.href, sig: fieldsSignature(doc), errors: errorText(doc), step: wdStep(doc) };
  humanClick(found.el);
  const outcome = await waitFor(
    () => {
      if (location.href !== before.url) return 'moved';
      const errs = errorText(doc);
      if (errs && errs !== before.errors) return 'errors';
      const step = wdStep(doc);
      if (step !== undefined && before.step !== undefined && step !== before.step) return 'moved';
      const sig = fieldsSignature(doc);
      if (sig !== before.sig && sig.length) return 'moved';
      return null;
    },
    15_000,
    400
  );
  // Workday moves its steps bar first and draws the new step later (the old fields stay meanwhile): the next
  // step is read only once its loading is over, so its questions (not the last step's) are answered
  if (outcome === 'moved' && before.step !== undefined) await waitFor(() => !workdayBusy(doc) && !workdayBlankStep(doc), busyWaitMs, 500);
  await sleep(1200); // let the new step finish rendering
  if (outcome === 'errors') return { clicked: true, label: found.label, submit: false, errors: errorText(doc) };
  return { clicked: true, label: found.label, submit: false, moved: outcome === 'moved' };
}
