/**
 * HYBRID AUTOFILL: click into a field -> a tooltip under it.
 *  - contact field (first name, email…): the profile value + Insert + Copy
 *  - question: the question text + Generate (answer memory / DeepSeek apply chat) -> editable answer -> Insert
 * Every inserted answer is saved to the answer memory.
 */
import { CHECKBOX_OPTIONS, TEXT_KINDS, nationalPhone, pickText, profileValue, type FieldAnswer } from 'resume-helper-shared';
import { OWN_UI_ATTR, isOwnUi } from './dom-util';
import { fillField, type Trusted } from './filler';
import type { FieldRef } from './reader';

export interface TooltipDeps {
  /** The field this element belongs to (reads the page if needed). */
  refFor: (el: Element) => Promise<FieldRef | null>;
  profile: () => Promise<{ name: string; email: string; fields: Record<string, string> } | null>;
  generate: (ref: FieldRef) => Promise<FieldAnswer>;
  learn: (ref: FieldRef, answer: string) => void;
  trusted?: Trusted;
}

const MEANING_LABELS: Record<string, string> = {
  firstName: 'FIRST NAME',
  lastName: 'LAST NAME',
  middleName: 'MIDDLE NAME',
  preferredName: 'PREFERRED NAME',
  name: 'FULL NAME',
  email: 'EMAIL',
  phone: 'PHONE',
  linkedin: 'LINKEDIN',
  github: 'GITHUB',
  website: 'WEBSITE',
  address1: 'ADDRESS',
  address2: 'ADDRESS 2',
  city: 'CITY',
  state: 'STATE',
  postalCode: 'ZIP CODE',
  country: 'COUNTRY'
};

const CSS = `
:host { all: initial; }
.tip { position: fixed; z-index: 2147483647; width: 360px; background: rgba(17, 26, 46, 0.58); color: #f1f5f9; text-shadow: 0 1px 2px rgba(0,0,0,.6); border: 1px solid rgba(148, 163, 184, 0.45); border-radius: 12px; padding: 10px; font: 13px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; box-shadow: 0 6px 18px rgba(0,0,0,.25); display: flex; flex-direction: column; gap: 8px; transition: background .15s; }
.tip:hover { background: rgba(17, 26, 46, 0.86); }
.top { display: flex; gap: 6px; align-items: center; }
.grow { flex: 1; }
button { font: inherit; cursor: pointer; border: 1px solid #475569; background: rgba(30, 41, 59, 0.75); color: #e5e7eb; border-radius: 7px; padding: 4px 10px; display: inline-flex; gap: 5px; align-items: center; }
button:hover:not(:disabled) { background: #273449; }
button:disabled { opacity: .5; cursor: default; }
button.go { background: #0f766e; border-color: #0f766e; color: #fff; font-weight: 600; }
.x { background: transparent; border: 0; color: #94a3b8; font-size: 16px; padding: 0 4px; }
.chip { background: #312e81; color: #c7d2fe; border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 700; letter-spacing: .3px; }
.req { color: #f87171; font-size: 11px; font-weight: 600; }
.lbl { color: #94a3b8; font-size: 11px; font-weight: 700; letter-spacing: .4px; }
textarea, input, select { font: inherit; color: #f1f5f9; background: rgba(30, 41, 59, 0.55); border: 1px solid rgba(148, 163, 184, 0.4); border-radius: 8px; padding: 8px; width: 100%; box-sizing: border-box; }
textarea { min-height: 64px; resize: vertical; }
.msg { color: #94a3b8; font-size: 12px; }
.msg.err { color: #fca5a5; }
.src { color: #5eead4; font-size: 11px; }
`;

export class Tooltip {
  private host: HTMLElement;
  private root: ShadowRoot;
  private tip: HTMLDivElement | null = null;
  private current: FieldRef | null = null;
  private enabled = true;

  constructor(
    private doc: Document,
    private deps: TooltipDeps
  ) {
    this.host = doc.createElement('div');
    this.host.setAttribute(OWN_UI_ATTR, '');
    this.root = this.host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    this.root.appendChild(style);
    (doc.body ?? doc.documentElement).appendChild(this.host);
    doc.addEventListener('focusin', this.onFocus, true);
    doc.addEventListener('mousedown', this.onDocDown, true);
    doc.addEventListener('keydown', this.onKey, true);
    doc.defaultView?.addEventListener('scroll', () => this.place(), true);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) this.close();
  }

  close() {
    this.tip?.remove();
    this.tip = null;
    this.current = null;
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.tip) this.close();
  };

  private onDocDown = (e: MouseEvent) => {
    const t = e.target as Element;
    if (!this.tip || isOwnUi(t)) return;
    if (this.current && (this.current.container.contains(t) || this.current.el.contains(t))) return;
    this.close();
  };

  private onFocus = (e: FocusEvent) => {
    if (!this.enabled) return;
    const t = e.target as Element;
    if (!t || isOwnUi(t) || t === this.doc.body) return;
    void this.deps.refFor(t).then((ref) => {
      if (!ref || ref.kind === 'file') return;
      if (this.current === ref && this.tip) return;
      void this.open(ref);
    });
  };

  private place() {
    if (!this.tip || !this.current) return;
    const r = (this.current.kind === 'native_text' || this.current.kind === 'contenteditable' ? this.current.el : this.current.container).getBoundingClientRect();
    const h = this.tip.offsetHeight || 160;
    const below = r.bottom + 6 + h < innerHeight;
    this.tip.style.left = `${Math.min(Math.max(8, r.left), innerWidth - 376)}px`;
    this.tip.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - h - 6)}px`;
  }

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
    const e = this.doc.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  private async open(ref: FieldRef) {
    this.close();
    this.current = ref;
    const f = ref.field;
    const tip = this.el('div', 'tip');
    this.tip = tip;
    this.root.appendChild(tip);

    const top = this.el('div', 'top');
    const chipText = f.meaning ? (MEANING_LABELS[f.meaning] ?? f.meaning.toUpperCase()) : TEXT_KINDS.has(f.kind) ? 'OPEN QUESTION' : f.kind === 'checkbox' ? 'CHECKBOX' : 'CHOICE';
    const body = this.el('div');
    body.style.cssText = 'display:flex;flex-direction:column;gap:8px';
    const msg = this.el('div', 'msg');
    const x = this.el('button', 'x', '×');
    x.title = 'Close (Esc)';
    x.onclick = () => this.close();

    const profile = f.meaning ? await this.deps.profile().catch(() => null) : null;
    let value = profile && f.meaning ? profileValue(f.meaning, profile) : '';
    if (value && f.meaning === 'phone' && f.hasCountryCode) value = nationalPhone(value);

    if (f.meaning && value) {
      const insert = this.el('button', 'go', '⇥ Insert');
      const copy = this.el('button', '', '⧉ Copy');
      const box = this.el('input');
      box.value = value;
      insert.onclick = () => void this.insert(ref, { id: f.id, status: 'ok', text: box.value, source: 'profile' }, msg);
      copy.onclick = () => void navigator.clipboard.writeText(box.value).then(() => (msg.textContent = 'Copied.'));
      top.append(insert, copy);
      body.append(box);
    } else {
      const gen = this.el('button', 'go', '✦ Generate');
      const q = this.el('textarea');
      q.value = f.label;
      q.style.minHeight = '48px';
      body.append(this.el('div', 'lbl', 'QUESTION'), q);
      gen.onclick = async () => {
        gen.disabled = true;
        msg.className = 'msg';
        msg.textContent = 'Asking… (answer memory, then the DeepSeek apply chat)';
        try {
          const asked: FieldRef = { ...ref, field: { ...f, label: q.value.trim() || f.label } };
          const ans = await this.deps.generate(asked);
          msg.textContent = '';
          this.showAnswer(ref, ans, body, msg);
        } catch (e) {
          msg.className = 'msg err';
          msg.textContent = e instanceof Error ? e.message : String(e);
        } finally {
          gen.disabled = false;
        }
      };
      top.append(gen);
    }
    top.append(this.el('div', 'grow'), this.el('span', 'chip', chipText));
    if (f.required) top.append(this.el('span', 'req', 'Required'));
    top.append(x);
    tip.append(top, body, msg);
    this.place();
  }

  private showAnswer(ref: FieldRef, ans: FieldAnswer, body: HTMLElement, msg: HTMLElement) {
    body.querySelector('.answer')?.remove();
    const box = this.el('div', 'answer');
    box.style.cssText = 'display:flex;flex-direction:column;gap:6px';
    const f = ref.field;
    if (ans.status !== 'ok') {
      msg.className = 'msg err';
      msg.textContent = `${ans.reason} Type your answer below.`;
    }
    const src = ans.status === 'ok' ? { profile: 'from the profile', resume: 'from the resume for this job', memory: 'from your saved answers', ai: 'from DeepSeek', human: '' }[ans.source] : '';
    box.append(this.el('div', 'lbl', 'ANSWER'), ...(src ? [this.el('span', 'src', src)] : []));
    const insert = this.el('button', 'go', '⇥ Insert');
    if (TEXT_KINDS.has(f.kind) || (f.kind === 'search_choice' && !f.options?.length)) {
      const t = this.el('textarea');
      t.value = ans.status === 'ok' ? (ans.text ?? pickText(f, ans.pick)) : '';
      box.append(t);
      insert.onclick = () => void this.insert(ref, { id: f.id, status: 'ok', text: t.value, source: 'human' }, msg);
    } else {
      const options = f.kind === 'checkbox' ? CHECKBOX_OPTIONS : (f.options ?? []);
      const sel = this.el('select');
      sel.multiple = f.kind === 'multi_choice';
      const picked = new Set(ans.status === 'ok' ? (ans.pick ?? []) : []);
      for (const o of options) {
        const opt = this.el('option', '', o.t);
        opt.value = o.k;
        opt.selected = picked.has(o.k);
        sel.appendChild(opt);
      }
      if (!picked.size && !sel.multiple) sel.selectedIndex = -1;
      box.append(sel);
      insert.onclick = () => {
        const pick = Array.from(sel.selectedOptions).map((o) => o.value);
        if (!pick.length) return;
        void this.insert(ref, { id: f.id, status: 'ok', pick, source: 'human' }, msg);
      };
    }
    box.append(insert);
    body.append(box);
    this.place();
  }

  private async insert(ref: FieldRef, ans: FieldAnswer & { status: 'ok' }, msg: HTMLElement) {
    msg.className = 'msg';
    msg.textContent = 'Filling…';
    const r = await fillField(ref, { id: ref.field.id, text: ans.text, pick: ans.pick }, this.deps.trusted);
    if (r.status === 'filled' || r.status === 'check') {
      const answerText = ans.text ?? pickText(ref.field, ans.pick);
      if (ans.source !== 'profile' && ans.source !== 'resume' && answerText) this.deps.learn(ref, answerText);
      msg.textContent = r.status === 'filled' ? 'Inserted ✓ — you can still edit the field.' : `Inserted — please check it. ${r.reason ?? ''}`;
      if (r.status === 'filled') setTimeout(() => this.current === ref && this.close(), 900);
    } else {
      msg.className = 'msg err';
      msg.textContent = `Could not fill: ${r.reason ?? r.status}`;
    }
  }

  destroy() {
    this.doc.removeEventListener('focusin', this.onFocus, true);
    this.doc.removeEventListener('mousedown', this.onDocDown, true);
    this.doc.removeEventListener('keydown', this.onKey, true);
    this.host.remove();
  }
}
