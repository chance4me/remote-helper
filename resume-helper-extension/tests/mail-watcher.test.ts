/**
 * V5-86 the mail watcher with a fake Outlook tab: emails are remembered one by one (not per conversation), an
 * email for a job set aside is never swallowed by another job's priming, each email goes to the job it fits, and
 * no code / link is used twice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Item = { key: string; stamp: string; from: string; subject: string; preview: string; body: string; links?: Array<{ href: string; text: string }> };

let inbox: Item[] = [];
let junk: Item[] = [];
let folder: 'inbox' | 'junk' = 'inbox';
let store: Record<string, unknown> = {};
let fullLoads = 0;
let onMsg: ((msg: { type?: string }, sender: { tab?: { id: number } }) => void) | null = null;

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
    update: async (_id: number, p: { url?: string }) => {
      if (p?.url) {
        fullLoads++;
        folder = /junkemail/.test(p.url) ? 'junk' : 'inbox';
      }
      return {};
    },
    sendMessage: async (_id: number, msg: { type: string; key?: string; stamp?: string; folder?: 'inbox' | 'junk' }) => {
      switch (msg.type) {
        case 'mail-ping':
          return { ok: true };
        case 'mail-folder':
          folder = msg.folder!;
          return { ok: true, shown: true };
        case 'mail-list':
          return { ok: true, login: false, items: (folder === 'inbox' ? inbox : junk).map(({ body: _b, links: _l, ...m }) => m) };
        case 'mail-open': {
          const m = [...inbox, ...junk].find((x) => x.key === msg.key && (!msg.stamp || x.stamp === msg.stamp));
          return { ok: true, mail: m ? { ...m, text: m.body, links: m.links ?? [] } : null };
        }
      }
      return null;
    }
  }
});

const { MailWatcher } = await import('../src/bid/mail-watcher');

const gh = (stamp: string, code: string): Item => ({
  key: 'c1',
  stamp,
  from: 'no-reply@us.greenhouse-mail.io Greenhouse',
  subject: 'Security code for your application to EarnIn',
  preview: 'Copy and paste this code into the security code field on your application',
  body: `Hi Brian,\nCopy and paste this code into the security code field on your application:\n${code}\nAfter you enter the code, resubmit your application.`
});
const workday: Item = {
  key: 'w1',
  stamp: 'sw',
  from: 'noreply@myworkday.com Acme Careers',
  subject: 'Verify your candidate account',
  preview: 'Please verify your account to continue your application',
  body: 'Please verify your account.',
  links: [{ href: 'https://acme.wd5.myworkdayjobs.com/en-US/careers/activate?token=1', text: 'Verify Account' }]
};
const watcher = () => new MailWatcher({ windowId: async () => undefined, email: () => 'brian@outlook.com', log: () => undefined });

beforeEach(() => {
  inbox = [];
  junk = [];
  folder = 'inbox';
  fullLoads = 0;
  store = { bidMailSeen2: { seen: [], consumed: [], used: [] } };
});

describe('V5-86 Outlook emails for waiting jobs', () => {
  it('a new code in a conversation already there; an email for a job set aside survives another job priming; each goes to its job; used once', async () => {
    inbox = [gh('Mon 11/24/2026 9:02 AM#a', 'AbCd1234')]; // an old Greenhouse code (another day, same subject)
    const w = watcher();
    await w.prime();
    // job A (Workday, set aside) gets its email between two checks; then job B primes before its Submit
    inbox.unshift(workday);
    const A = { jobId: 'A', host: 'acme.wd5.myworkdayjobs.com', company: 'Acme', kind: 'link' as const, since: Date.now() - 120_000 };
    await w.prime([A]);
    // B's Submit: Greenhouse sends a new code that joins the SAME conversation (c1): a new stamp
    inbox = [gh('Mon 11/24/2026 12:44 PM#b', 'Zx9Qw7Lm'), workday];
    const B = { jobId: 'B', host: 'job-boards.greenhouse.io', company: 'EarnIn', kind: 'code' as const, since: Date.now() - 30_000, codeLength: 8 };
    const hits = await w.check([B, A], 'B');
    expect(hits.find((h) => h.jobId === 'B')?.code).toBe('Zx9Qw7Lm');
    expect(hits.find((h) => h.jobId === 'A')?.link).toContain('activate?token=1');
    // never again, for anyone
    expect(await w.check([{ ...B, jobId: 'C' }], 'C')).toEqual([]);
    // folders are switched inside the page after the first load (not loaded again for every look)
    expect(fullLoads).toBe(1);
  });

  it('the old code of that conversation is never used for a new job', async () => {
    inbox = [gh('Mon 11/24/2026 9:02 AM#a', 'AbCd1234')];
    const w = watcher();
    await w.prime();
    const B = { jobId: 'B', host: 'job-boards.greenhouse.io', company: 'EarnIn', kind: 'code' as const, since: Date.now() - 30_000, codeLength: 8 };
    expect(await w.check([B], 'B')).toEqual([]);
  });

  it('first start after the update (no memory of the new kind): the mailbox is read once to learn what is there', async () => {
    store = {};
    inbox = [gh('Mon 11/24/2026 9:02 AM#a', 'AbCd1234')];
    const w = watcher();
    const B = { jobId: 'B', host: 'job-boards.greenhouse.io', company: 'EarnIn', kind: 'code' as const, since: Date.now() - 30_000, codeLength: 8 };
    expect(await w.check([B], 'B')).toEqual([]);
    inbox.unshift(gh('Mon 11/24/2026 12:44 PM#b', 'Zx9Qw7Lm'));
    expect((await w.check([B], 'B'))[0]?.code).toBe('Zx9Qw7Lm');
  });
});

describe('V5-120 "Verify your account before you sign in": the verification email already in the mailbox (Associated Bank)', () => {
  const bank: Item = {
    key: 'ab1',
    stamp: 'sab',
    from: 'associatedbank@myworkday.com',
    subject: 'Verify your candidate account',
    preview: 'Click this link to confirm your email address and complete setup for your candidate account',
    body: 'Click this link to confirm your email address and complete setup for your candidate account:\nhttps://associatedbank.wd1.myworkdayjobs.com/external_careers/activate/abc123/?redirect=%2Fen-US%2Fexternal_careers%2Fjob%2FUS-WI-Remote\nThe link will expire after hours.'
  };
  const J = { jobId: 'J', host: 'associatedbank.wd1.myworkdayjobs.com', company: 'Associated Bank', kind: 'link' as const, since: Date.now() };
  const other = { ...workday, key: 'o1', stamp: 'so', from: 'other@myworkday.com', subject: 'Verify your candidate account', preview: 'Other Co' };

  it('an email that came before (already seen, even its link used once) is found and its link given; a new-email wait ignores it', async () => {
    inbox = [bank];
    const w = watcher();
    await w.prime();
    expect(await w.check([J], 'J')).toEqual([]); // not a NEW email
    const hit = await w.findRecent(J);
    expect(hit?.link).toContain('associatedbank.wd1.myworkdayjobs.com/external_careers/activate/abc123');
    // asked again (the account still not verified): the same email is used once more
    expect((await w.findRecent(J))?.link).toBe(hit?.link);
  });

  it('only an email that fits this job (company / site); none → null', async () => {
    inbox = [other];
    const w = watcher();
    await w.prime();
    expect(await w.findRecent({ ...J, company: 'Associated Bank' })).toBeNull();
  });
});

describe('V5-93 a new email is used at once', () => {
  it('Outlook saying "the list changed" wakes a job waiting in place (no fixed wait)', async () => {
    const w = watcher();
    await w.prime();
    const heard: number[] = [];
    w.onChange(() => heard.push(1));
    const t = Date.now();
    const waiting = w.waitChange(5000);
    onMsg!({ type: 'mail-changed' }, { tab: { id: 7 } });
    await waiting;
    expect(Date.now() - t).toBeLessThan(500);
    expect(heard).toEqual([1]);
    // without a signal it gives up after its time
    const t2 = Date.now();
    await w.waitChange(150);
    expect(Date.now() - t2).toBeGreaterThanOrEqual(140);
  });
});

describe('V5-104 Submit does not wait for a slow Outlook reading', () => {
  it('a code that arrives after Submit was pressed, while the mailbox is still being read, stays new', async () => {
    inbox = [gh('Mon 11/24/2026 9:02 AM#a', 'AbCd1234')];
    const w = watcher();
    await w.prime();
    // the next job's reading started before its Submit; Submit is pressed and the code arrives before the reading ends
    const pressed = Date.now();
    inbox = [{ ...gh('Mon 11/24/2026 12:44 PM#b', 'Zx9Qw7Lm'), at: pressed + 1000 } as Item, gh('Mon 11/24/2026 9:02 AM#a', 'AbCd1234')];
    await w.prime([], () => pressed);
    const B = { jobId: 'B', host: 'job-boards.greenhouse.io', company: 'EarnIn', kind: 'code' as const, since: pressed - 30_000, codeLength: 8 };
    expect((await w.check([B], 'B'))[0]?.code).toBe('Zx9Qw7Lm');
  });

  it('without a Submit press, what the reading finds is old (as before)', async () => {
    const w = watcher();
    await w.prime();
    inbox = [gh('Mon 11/24/2026 12:44 PM#b', 'Zx9Qw7Lm')];
    await w.prime([], () => undefined);
    const B = { jobId: 'B', host: 'job-boards.greenhouse.io', company: 'EarnIn', kind: 'code' as const, since: Date.now() - 30_000, codeLength: 8 };
    expect(await w.check([B], 'B')).toEqual([]);
  });
});
