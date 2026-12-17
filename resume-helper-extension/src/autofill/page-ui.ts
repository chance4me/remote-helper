/**
 * Page UI drawn by the extension on the job site: numbered badges ("what the reader sees"),
 * status outlines after filling, and Train mode. Everything lives in one shadow root so the
 * site's CSS can't break it and the reader skips it.
 */
import type { FieldKind, RecipeData } from 'resume-helper-shared';
import { OWN_UI_ATTR, isOwnUi } from './dom-util';
import type { FieldRef } from './reader';
import { sigString } from './signature';

const CSS = `
:host { all: initial; }
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; font: 12px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
.badge { position: fixed; pointer-events: none; background: #1d4ed8; color: #fff; border-radius: 10px; padding: 1px 7px; font-weight: 700; white-space: nowrap; max-width: 320px; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 1px 4px rgba(0,0,0,.3); }
.badge.train { pointer-events: auto; cursor: pointer; background: #7c3aed; }
.badge.ignored { background: #6b7280; text-decoration: line-through; }
.badge small { font-weight: 400; opacity: .85; margin-left: 4px; }
.bar { position: fixed; top: 10px; left: 50%; transform: translateX(-50%); pointer-events: auto; background: #111827; color: #fff; border-radius: 10px; padding: 8px 10px; display: flex; gap: 6px; align-items: center; box-shadow: 0 4px 16px rgba(0,0,0,.35); }
.bar b { margin-right: 4px; }
button { font: inherit; cursor: pointer; border: 1px solid #d1d5db; background: #fff; color: #111827; border-radius: 6px; padding: 3px 8px; }
button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
button.danger { color: #b91c1c; }
.pop { position: fixed; pointer-events: auto; background: #fff; color: #111827; border: 1px solid #d1d5db; border-radius: 10px; padding: 10px; width: 300px; box-shadow: 0 6px 20px rgba(0,0,0,.25); display: flex; flex-direction: column; gap: 6px; }
.pop input, .pop select { font: inherit; border: 1px solid #d1d5db; border-radius: 6px; padding: 4px 6px; }
.row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.hint { color: #4b5563; }
.hover { position: fixed; pointer-events: none; outline: 2px dashed #7c3aed; background: rgba(124,58,237,.08); }
`;

const KINDS: FieldKind[] = ['text', 'textarea', 'email', 'tel', 'number', 'url', 'date', 'single_choice', 'multi_choice', 'checkbox', 'search_choice'];

export class PageUi {
  private host: HTMLElement;
  private root: ShadowRoot;
  private layer: HTMLDivElement;
  private badges: Array<{ el: HTMLElement; target: Element }> = [];
  private outlines = new Map<Element, string>();
  private raf = 0;

  constructor(private doc: Document) {
    this.host = doc.createElement('div');
    this.host.setAttribute(OWN_UI_ATTR, '');
    this.root = this.host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    this.layer = doc.createElement('div');
    this.layer.className = 'layer';
    this.root.append(style, this.layer);
    (doc.body ?? doc.documentElement).appendChild(this.host);
    const reflow = () => {
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(() => this.position());
    };
    doc.defaultView?.addEventListener('scroll', reflow, true);
    doc.defaultView?.addEventListener('resize', reflow);
  }

  get shadow(): ShadowRoot {
    return this.root;
  }

  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
    const e = this.doc.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  private position() {
    for (const b of this.badges) {
      const r = b.target.getBoundingClientRect();
      b.el.style.left = `${Math.max(2, r.left)}px`;
      b.el.style.top = `${Math.max(2, r.top - 18)}px`;
      b.el.style.display = r.bottom < 0 || r.top > innerHeight ? 'none' : '';
    }
  }

  clearBadges() {
    this.badges.forEach((b) => b.el.remove());
    this.badges = [];
  }

  /** Numbered badge on every field the reader found. */
  showBadges(refs: FieldRef[], opts: { train?: boolean; ignored?: Set<FieldRef>; onClick?: (ref: FieldRef, n: number) => void } = {}) {
    this.clearBadges();
    refs.forEach((ref, i) => {
      const b = this.el('div', `badge${opts.train ? ' train' : ''}${opts.ignored?.has(ref) ? ' ignored' : ''}`);
      b.textContent = `${i + 1} ${ref.field.label.slice(0, 50)}`;
      const k = this.el('small', '', `${ref.field.kind}${ref.field.options?.length ? ` · ${ref.field.options.length} options` : ''}${ref.field.required ? ' · required' : ''}`);
      b.appendChild(k);
      if (opts.onClick) b.addEventListener('click', () => opts.onClick!(ref, i + 1));
      this.layer.appendChild(b);
      this.badges.push({ el: b, target: ref.container });
    });
    this.position();
  }

  /** Colored outline per field: green filled, orange check, red needs you. */
  mark(ref: FieldRef, status: 'filled' | 'check' | 'failed' | 'skipped' | 'none') {
    const color = status === 'filled' ? '#16a34a' : status === 'check' ? '#f59e0b' : status === 'skipped' ? '' : '#dc2626';
    const target = ref.container as HTMLElement;
    if (!this.outlines.has(target)) this.outlines.set(target, target.style.outline);
    target.style.outline = color ? `2px solid ${color}` : this.outlines.get(target) ?? '';
    target.style.outlineOffset = '2px';
  }

  clearMarks() {
    for (const [el, old] of this.outlines) (el as HTMLElement).style.outline = old;
    this.outlines.clear();
  }

  bar(): HTMLDivElement {
    this.root.querySelector('.bar')?.remove();
    const b = this.el('div', 'bar');
    this.layer.appendChild(b);
    return b;
  }

  pop(x: number, y: number): HTMLDivElement {
    this.root.querySelectorAll('.pop').forEach((p) => p.remove());
    const p = this.el('div', 'pop');
    p.style.left = `${Math.min(Math.max(8, x), innerWidth - 316)}px`;
    p.style.top = `${Math.min(Math.max(8, y), innerHeight - 220)}px`;
    this.layer.appendChild(p);
    return p;
  }

  closePops() {
    this.root.querySelectorAll('.pop, .bar, .hover').forEach((p) => p.remove());
  }

  destroy() {
    this.clearBadges();
    this.clearMarks();
    this.host.remove();
  }
}

// ---------------------------------------------------------------- Train mode

export interface TrainCallbacks {
  /** Fields as read right now (badges are drawn on them). */
  refs: () => FieldRef[];
  /** Save the draft for "host" (this site) or "platform" (all sites of Workday, Greenhouse…). */
  save: (draft: RecipeData, scope: 'host' | 'platform') => Promise<string>;
  /** Read the page again with the draft applied (to show the result). */
  reread: (draft: RecipeData) => Promise<void>;
  exit: () => void;
}

/**
 * Train mode: click a badge to fix a label/kind or ignore it, "Add missed field" to pick an element,
 * "Record dropdown" to show how a strange dropdown opens. Changes go into a draft recipe; Save sends it.
 */
export class Trainer {
  draft: RecipeData = { add: [], fix: [], ignore: [], macros: [] };
  private picking: null | ((el: Element) => void) = null;
  private hoverBox: HTMLDivElement | null = null;

  constructor(
    private ui: PageUi,
    private doc: Document,
    private cb: TrainCallbacks,
    private platformName: string | null
  ) {
    doc.addEventListener('mousemove', this.onMove, true);
    doc.addEventListener('click', this.onClick, true);
    this.redraw();
  }

  stop() {
    this.doc.removeEventListener('mousemove', this.onMove, true);
    this.doc.removeEventListener('click', this.onClick, true);
    this.ui.closePops();
    this.ui.clearBadges();
  }

  private status(text: string) {
    const bar = this.ui.bar();
    const b = this.ui.el('b', '', 'Train mode');
    const t = this.ui.el('span', 'hint', text);
    const add = this.ui.el('button', '', 'Add missed field');
    add.onclick = () => this.pick('Click the field the reader missed…', (el) => this.askLabel(el, 'add'));
    const save = this.ui.el('button', 'primary', 'Save for this site');
    save.onclick = () => void this.doSave('host');
    const savePf = this.ui.el('button', '', this.platformName ? `Save for all ${this.platformName}` : 'Save for platform');
    savePf.disabled = !this.platformName;
    savePf.onclick = () => void this.doSave('platform');
    const exit = this.ui.el('button', 'danger', 'Exit');
    exit.onclick = () => this.cb.exit();
    bar.append(b, t, add, save, savePf, exit);
  }

  private async doSave(scope: 'host' | 'platform') {
    const n = this.draft.add.length + this.draft.fix.length + this.draft.ignore.length + this.draft.macros.length;
    if (!n) return this.status('Nothing to save yet.');
    try {
      const msg = await this.cb.save(this.draft, scope);
      this.draft = { add: [], fix: [], ignore: [], macros: [] };
      this.status(msg);
    } catch (e) {
      this.status(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private redraw(text = 'Click a number to fix it.') {
    this.ui.showBadges(this.cb.refs(), { train: true, onClick: (ref, n) => this.editRef(ref, n) });
    this.status(text);
  }

  private editRef(ref: FieldRef, n: number) {
    const r = ref.container.getBoundingClientRect();
    const p = this.ui.pop(r.left, r.bottom + 6);
    p.append(this.ui.el('b', '', `#${n} ${ref.field.kind}`));
    const label = this.ui.el('input');
    label.value = ref.field.label;
    const kind = this.ui.el('select');
    for (const k of KINDS) {
      const o = this.ui.el('option', '', k);
      o.value = k;
      o.selected = k === ref.field.kind;
      kind.appendChild(o);
    }
    const row = this.ui.el('div', 'row');
    const ok = this.ui.el('button', 'primary', 'Fix');
    ok.onclick = () => {
      const sig = sigString(ref.el);
      this.draft.fix = this.draft.fix.filter((f) => f.sig !== sig);
      this.draft.fix.push({ sig, label: label.value.trim() || undefined, kind: kind.value as FieldKind });
      void this.cb.reread(this.draft).then(() => this.redraw('Fixed (not saved yet).'));
    };
    const ign = this.ui.el('button', 'danger', 'Ignore');
    ign.onclick = () => {
      this.draft.ignore.push(sigString(ref.el));
      void this.cb.reread(this.draft).then(() => this.redraw('Ignored (not saved yet).'));
    };
    const rec = this.ui.el('button', '', 'Record dropdown');
    rec.title = 'Show once how this dropdown opens and what an option looks like';
    rec.onclick = () => this.recordMacro(ref);
    const cancel = this.ui.el('button', '', 'Cancel');
    cancel.onclick = () => p.remove();
    row.append(ok, ign, rec, cancel);
    p.append(this.ui.el('span', 'hint', 'Question text'), label, this.ui.el('span', 'hint', 'Kind'), kind, row);
  }

  private askLabel(el: Element, mode: 'add') {
    const r = el.getBoundingClientRect();
    const p = this.ui.pop(r.left, r.bottom + 6);
    const label = this.ui.el('input');
    label.placeholder = 'Question text, e.g. "Desired salary"';
    const kind = this.ui.el('select');
    for (const k of KINDS) {
      const o = this.ui.el('option', '', k);
      o.value = k;
      kind.appendChild(o);
    }
    const ok = this.ui.el('button', 'primary', 'Add field');
    ok.onclick = () => {
      if (!label.value.trim()) return;
      if (mode === 'add') this.draft.add.push({ sig: sigString(el), label: label.value.trim(), kind: kind.value as FieldKind });
      void this.cb.reread(this.draft).then(() => this.redraw('Added (not saved yet).'));
    };
    const cancel = this.ui.el('button', '', 'Cancel');
    cancel.onclick = () => p.remove();
    const row = this.ui.el('div', 'row');
    row.append(ok, cancel);
    p.append(this.ui.el('b', '', 'New field'), label, kind, row);
    label.focus();
  }

  private recordMacro(ref: FieldRef) {
    this.ui.closePops();
    const opens: string[] = [];
    this.pick(
      'Step 1/2: click what OPENS the list…',
      (opener) => {
        opens.push(sigString(opener));
        setTimeout(
          () =>
            this.pick(
              'Step 2/2: click ONE option in the list…',
              (option) => {
                this.draft.macros = this.draft.macros.filter((m) => m.sig !== sigString(ref.el));
                this.draft.macros.push({ sig: sigString(ref.el), open: opens, option: sigString(option) });
                void this.cb.reread(this.draft).then(() => this.redraw('Dropdown recorded (not saved yet).'));
              },
              true
            ),
          300
        );
      },
      true
    );
  }

  /** Next click on the page picks an element. passThrough = the click still reaches the page (opens lists). */
  private pick(text: string, done: (el: Element) => void, passThrough = false) {
    this.status(text);
    this.picking = (el) => {
      this.picking = null;
      this.hoverBox?.remove();
      this.hoverBox = null;
      done(el);
    };
    (this.picking as unknown as { pass: boolean }).pass = passThrough;
  }

  private onMove = (e: MouseEvent) => {
    if (!this.picking) return;
    const t = e.target as Element;
    if (!t || isOwnUi(t)) return;
    if (!this.hoverBox) {
      this.hoverBox = this.ui.el('div', 'hover');
      this.ui.shadow.querySelector('.layer')!.appendChild(this.hoverBox);
    }
    const r = t.getBoundingClientRect();
    Object.assign(this.hoverBox.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };

  private onClick = (e: MouseEvent) => {
    const t = e.target as Element;
    if (!this.picking || !t || isOwnUi(t)) return;
    const pass = (this.picking as unknown as { pass?: boolean }).pass;
    if (!pass) {
      e.preventDefault();
      e.stopPropagation();
    }
    this.picking(t);
  };
}
