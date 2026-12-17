// @vitest-environment happy-dom
/**
 * V5-129: the emailed code after Submit was typed late. The pinned Outlook tab is hidden, and Chrome runs a hidden
 * tab's chained short timers only once a minute: every wait of the Outlook reader (switch folder, list, open the
 * email) took up to a minute. Now its pauses are ended by the background; a code the list already shows in full is
 * taken without opening the email.
 */
import { describe, expect, it, vi } from 'vitest';

type Item = { key: string; stamp: string; from: string; subject: string; preview: string; body: string };
let inbox: Item[] = [];
let opened = 0;
let onMsg: ((msg: { type?: string; ms?: number }, sender: { tab?: { id: number } }, reply: (r: unknown) => void) => unknown) | null = null;
const store: Record<string, unknown> = { bidMailSeen2: { seen: [], consumed: [], used: [] } };

vi.stubGlobal('chrome', {
  runtime: { onMessage: { addListener: (fn: typeof onMsg) => void (onMsg = fn) } },
  storage: {
    local: {
      get: async (k: string | string[]) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in store).map((x) => [x, store[x]])),
      set: async (o: Record<string, unknown>) => void Object.assign(store, o)
    }
  },
  tabs: {
    onRemoved: { addListener: () => undefined },
    get: async (id: number) => ({ id, url: 'https://outlook.live.com/mail/0/', status: 'complete' }),
    query: async () => [{ id: 7, url: 'https://outlook.live.com/mail/0/' }],
    create: async () => ({ id: 7 }),
    update: async () => ({}),
    sendMessage: async (_id: number, msg: { type: string; key?: string }) => {
      if (msg.type === 'mail-ping') return { ok: true };
      if (msg.type === 'mail-folder') return { ok: true, shown: true };
      if (msg.type === 'mail-list') return { ok: true, login: false, items: inbox.map(({ body: _b, ...m }) => m) };
      if (msg.type === 'mail-open') {
        opened++;
        const m = inbox.find((x) => x.key === msg.key);
        return { ok: true, mail: m ? { ...m, text: m.body, links: [] } : null };
      }
      return null;
    }
  }
});

const { MailWatcher, codeInPreview } = await import('../src/bid/mail-watcher');
const watcher = () => new MailWatcher({ windowId: async () => undefined, email: () => 'brian@outlook.com', log: () => undefined });
const B = { jobId: 'B', host: 'job-boards.greenhouse.io', company: 'EarnIn', kind: 'code' as const, since: Date.now() - 30_000 };

describe('V5-129 the emailed code is read fast', () => {
  it('a code the Outlook list shows in full is taken without opening the email; a cut one is not', () => {
    const m = (preview: string) => ({ subject: 'Security code for your application to EarnIn', preview });
    expect(codeInPreview(m('Copy and paste this code into the security code field on your application: Zx9Qw7Lm After you enter the code, resubmit.'), 8)).toBe('Zx9Qw7Lm');
    expect(codeInPreview(m('Your verification code is 482913. It expires in 10 minutes.'))).toBe('482913');
    // the list cut its preview inside the code: never taken from there
    expect(codeInPreview(m('Your verification code is 4829'))).toBeNull();
    expect(codeInPreview(m('Copy and paste this code into the security code field on your application: Zx9Q'), 8)).toBeNull();
    // no code in the first words: the email is opened
    expect(codeInPreview(m('Copy and paste this code into the security code field on your application'), 8)).toBeNull();
  });

  it('the watcher: a code from the list at once (no email opened); a code only in the body: the email is opened', async () => {
    inbox = [];
    const w = watcher();
    await w.prime();
    inbox = [{ key: 'c1', stamp: 's1', from: 'no-reply@us.greenhouse-mail.io', subject: 'Security code for your application to EarnIn', preview: 'Copy and paste this code into the security code field on your application: Zx9Qw7Lm After you enter the code', body: '' }];
    opened = 0;
    expect((await w.check([{ ...B, codeLength: 8 }], 'B'))[0]?.code).toBe('Zx9Qw7Lm');
    expect(opened).toBe(0);
    inbox = [{ key: 'c2', stamp: 's2', from: 'no-reply@us.greenhouse-mail.io', subject: 'Security code for your application to EarnIn', preview: 'Copy and paste this code into the security code field', body: 'Copy and paste this code into the security code field on your application:\nQw7LmZx9\nAfter you enter the code, resubmit.' }];
    expect((await w.check([{ ...B, jobId: 'C', codeLength: 8 }], 'C'))[0]?.code).toBe('Qw7LmZx9');
    expect(opened).toBe(1);
  });

  it('V5-132 while a job waits for its email, Outlook is put on screen next to the job\'s tab (a hidden tab is not drawn)', async () => {
    const tabs = (globalThis as unknown as { chrome: { tabs: Record<string, unknown> } }).chrome.tabs;
    const saved = { get: tabs.get, move: tabs.move, update: tabs.update };
    const calls: string[] = [];
    tabs.get = async (id: number) => (id === 7 ? { id: 7, windowId: 2, url: 'https://outlook.live.com/mail/0/', status: 'complete' } : { id, windowId: 1 });
    tabs.move = async (id: number, p: { windowId: number }) => (calls.push(`move ${id} to window ${p.windowId}`), {});
    tabs.update = async (id: number, p: { active?: boolean }) => (calls.push(`show ${id} ${p.active}`), {});
    try {
      const w = watcher();
      await w.prime(); // (finds its Outlook tab 7)
      calls.length = 0;
      await w.bringToFront(42);
      expect(calls).toEqual(['move 7 to window 1', 'show 7 true']);
    } finally {
      Object.assign(tabs, saved);
    }
  });

  it('the background ends the hidden Outlook tab\'s pauses on time', async () => {
    watcher();
    const t0 = Date.now();
    const r = await new Promise((resolve) => onMsg!({ type: 'mail-tick', ms: 150 }, { tab: { id: 7 } }, resolve));
    expect(r).toEqual({ ok: true });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
  });

  it('the Outlook page asks the background for its pauses while hidden, its own timer when shown or when there is no answer', async () => {
    const { sleep } = await import('../src/bid/outlook-page');
    const sent: unknown[] = [];
    const rt = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome.runtime;
    rt.id = 'ext';
    rt.sendMessage = async (msg: unknown) => (sent.push(msg), { ok: true });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await sleep(50);
    expect(sent).toEqual([{ type: 'mail-tick', ms: 50 }]);
    // the background did not answer: the page's own timer
    rt.sendMessage = async () => {
      throw new Error('Receiving end does not exist');
    };
    const t0 = Date.now();
    await sleep(60);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    sent.length = 0;
    rt.sendMessage = async (msg: unknown) => (sent.push(msg), { ok: true });
    await sleep(10);
    expect(sent).toEqual([]);
  });
});
