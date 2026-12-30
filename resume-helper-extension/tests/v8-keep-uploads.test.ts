// @vitest-environment happy-dom
/**
 * V8-34 — the site DROPS a file it took (Dayforce, jobs.dayforcehcm.com/.../apply/manualApplication, 2026-12-30:
 * the resume went in, and a while later "Resume Upload — Attachment: * — [Import Resume]" stood empty again with
 * "'Resume' is required." under it; the user: "the extension imported resume but after a while resume field
 * become empty. whenever try to go next or submit please check the resume uploading status and if failed reupload
 * resume").
 *
 * Right before Next and right before Submit, every file this run attached is looked for on the page again. One
 * the page no longer shows is attached once more, on a box read again — once per box, so a site that keeps
 * throwing the file away does not turn into an endless round of uploads.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelField } from '../src/autofill/protocol';

const on = { addListener: () => undefined };
vi.stubGlobal('chrome', {
  storage: { session: { get: async () => ({}), set: async () => undefined }, local: { get: async () => ({}), set: async () => undefined }, onChanged: on },
  tabs: { onUpdated: on, onRemoved: on, onCreated: on, query: async () => [] },
  runtime: { onMessage: on, getURL: (p: string) => p, id: 'test' },
  webNavigation: { onCommitted: on, onCompleted: on, onHistoryStateUpdated: on },
  alarms: { onAlarm: on },
  debugger: { onDetach: on, onEvent: on },
});
const { AutofillService } = await import('../src/autofill/service');

type Inside = {
  links: Map<number, unknown>;
  states: Map<number, { tabId: number; fields: PanelField[]; log: unknown[] }>;
  toFrame: (tabId: number, frameId: number, msg: { type: string; text?: string }) => Promise<unknown>;
  scan: (tabId: number, opts?: unknown) => Promise<PanelField[]>;
  autoAttach: (tabId: number, link: unknown, files: PanelField[], st: unknown, signal: AbortSignal, done: Set<string>) => Promise<string | null>;
  waitUploads: (tabId: number, ms?: number) => Promise<boolean>;
  recheckUploads: (tabId: number, st: unknown, ms?: number) => Promise<void>;
  bidKeepUploads(tabId: number): Promise<boolean>;
};

const box = (more: Partial<PanelField> = {}): PanelField =>
  ({ id: '0:f9', localId: 'f9', frameId: 0, sig: 'resume-box', kind: 'file', label: 'Attachment:', required: true, current: '', ...more }) as PanelField;

/** A service whose page says whether it still shows the file, and which records every attach. */
function service(opts: { shows: boolean; fresh?: PanelField[] }) {
  const svc = new AutofillService({ kick: () => undefined } as never);
  const inside = svc as unknown as Inside;
  const attached: PanelField[][] = [];
  inside.links.set(7, { jobId: 'j', profileId: 'p', company: 'Golden 1' });
  inside.states.set(7, {
    tabId: 7,
    log: [],
    fields: [
      box({ current: '', fill: { id: 'f9', status: 'filled', value: 'Brian Carl Rogers Resume.pdf' }, attached: { kind: 'resume', fileName: 'Brian Carl Rogers Resume.pdf' } } as Partial<PanelField>),
    ],
  });
  inside.toFrame = async (_t, _f, msg) => (msg.type === 'af-frame-shows' ? { shown: opts.shows } : {});
  inside.scan = async () => opts.fresh ?? [box({ localId: 'f12' })];
  inside.autoAttach = async (_t, _l, files) => {
    attached.push(files);
    return null;
  };
  inside.waitUploads = async () => false;
  inside.recheckUploads = async () => undefined;
  return { inside, attached };
}

beforeEach(() => vi.useRealTimers());

describe('V8-34 a file the site has dropped goes in again', () => {
  it('attaches it again when the page no longer shows it, on the box read again', async () => {
    const { inside, attached } = service({ shows: false, fresh: [box({ localId: 'f12', sig: 'resume-box-2', label: 'Attachment:' })] });
    expect(await inside.bidKeepUploads(7)).toBe(true);
    expect(attached).toHaveLength(1);
    expect(attached[0]![0]).toMatchObject({ localId: 'f12', sig: 'resume-box-2', required: true });
  });

  it('does nothing while the page still shows the file', async () => {
    const { inside, attached } = service({ shows: true });
    expect(await inside.bidKeepUploads(7)).toBe(false);
    expect(attached).toHaveLength(0);
  });

  it('puts a box back only once, so a site that keeps dropping it is no endless upload', async () => {
    const { inside, attached } = service({ shows: false });
    expect(await inside.bidKeepUploads(7)).toBe(true);
    expect(await inside.bidKeepUploads(7)).toBe(false);
    expect(attached).toHaveLength(1);
  });

  it('leaves it alone when the box read again does hold a file', async () => {
    const { inside, attached } = service({ shows: false, fresh: [box({ localId: 'f12', current: 'Brian Carl Rogers Resume.pdf' })] });
    expect(await inside.bidKeepUploads(7)).toBe(false);
    expect(attached).toHaveLength(0);
  });

  it('says nothing to do for a tab with no job linked', async () => {
    const svc = new AutofillService({ kick: () => undefined } as never) as unknown as Inside;
    expect(await svc.bidKeepUploads(99)).toBe(false);
  });
});
