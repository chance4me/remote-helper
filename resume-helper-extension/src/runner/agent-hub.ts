/**
 * Background side of the DeepSeek page connection.
 * The content script opens a Port; if the page closes or reloads, the Port disconnects at once,
 * so a closed tab is detected in about a second instead of waiting for a timeout.
 */
import { AppError, type ErrorCode } from 'resume-helper-shared';
import { DS_HOST_RE } from '../deepseek/config';
import type { ModeResult, PageState } from '../deepseek/dom';
import { AGENT_PORT, type Agent, type AgentCommand, type AgentResponse } from '../deepseek/protocol';

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Conn {
  port: chrome.runtime.Port;
  pending: Map<number, Pending>;
  url: string;
}

export class AgentHub {
  private conns = new Map<number, Conn>();
  private waiters = new Map<number, Array<() => void>>();
  private seq = 0;

  constructor() {
    chrome.runtime.onConnect.addListener((port) => {
      if (port.name !== AGENT_PORT) return;
      const tabId = port.sender?.tab?.id;
      if (tabId === undefined) return;
      const conn: Conn = { port, pending: new Map(), url: port.sender?.tab?.url ?? '' };
      port.onMessage.addListener((msg: AgentResponse | { type: 'hello'; url: string }) => {
        if ('type' in msg && msg.type === 'hello') {
          conn.url = msg.url;
          this.conns.set(tabId, conn);
          const list = this.waiters.get(tabId) ?? [];
          this.waiters.delete(tabId);
          for (const w of list) w();
          return;
        }
        const res = msg as AgentResponse;
        const p = conn.pending.get(res.id);
        if (!p) return;
        conn.pending.delete(res.id);
        clearTimeout(p.timer);
        if (res.ok) p.resolve(res.result);
        else p.reject(new AppError('UNKNOWN', `DeepSeek page error: ${res.error}`));
      });
      port.onDisconnect.addListener(() => {
        if (this.conns.get(tabId) === conn) this.conns.delete(tabId);
        void this.classify(tabId).then((code) => {
          for (const p of conn.pending.values()) {
            clearTimeout(p.timer);
            p.reject(new AppError(code));
          }
          conn.pending.clear();
        });
      });
    });
  }

  /** Why did the page connection go away? */
  async classify(tabId: number): Promise<ErrorCode> {
    try {
      const tab = await chrome.tabs.get(tabId);
      const url = tab.pendingUrl || tab.url || '';
      const host = url ? new URL(url).hostname : '';
      return DS_HOST_RE.test(host) ? 'PAGE_RELOADED' : 'NAVIGATED';
    } catch {
      return 'TAB_CLOSED';
    }
  }

  has(tabId: number): boolean {
    return this.conns.has(tabId);
  }

  /** Call before reloading the tab, so we wait for the NEW page. */
  forget(tabId: number): void {
    this.conns.delete(tabId);
  }

  waitFor(tabId: number, timeoutMs: number): Promise<void> {
    if (this.conns.has(tabId)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const list = (this.waiters.get(tabId) ?? []).filter((w) => w !== done);
        this.waiters.set(tabId, list);
        reject(new AppError('AGENT_NOT_READY', 'The DeepSeek page did not load within 45 seconds.'));
      }, timeoutMs);
      this.waiters.set(tabId, [...(this.waiters.get(tabId) ?? []), done]);
    });
  }

  async call<T>(tabId: number, command: AgentCommand, timeoutMs = 10_000): Promise<T> {
    const conn = this.conns.get(tabId);
    if (!conn) throw new AppError(await this.classify(tabId));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new AppError('AGENT_NOT_RESPONDING'));
      }, timeoutMs);
      conn.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        conn.port.postMessage({ ...command, id });
      } catch {
        clearTimeout(timer);
        conn.pending.delete(id);
        void this.classify(tabId).then((code) => reject(new AppError(code)));
      }
    });
  }

  agentFor(tabId: number): Agent {
    return {
      inspect: (baseline) => this.call<PageState>(tabId, { cmd: 'inspect', baseline }),
      setModes: (want) => this.call<ModeResult>(tabId, { cmd: 'setModes', want }),
      fillInput: (text) => this.call(tabId, { cmd: 'fillInput', text }, 30_000),
      clickSend: () => this.call(tabId, { cmd: 'clickSend' }),
      pressEnter: () => this.call(tabId, { cmd: 'pressEnter' }),
      clickStop: () => this.call(tabId, { cmd: 'clickStop' }),
      clickContinue: () => this.call(tabId, { cmd: 'clickContinue' }),
      readAnswer: (baseline) => this.call(tabId, { cmd: 'readAnswer', baseline }, 20_000),
      mark: () => this.call<number>(tabId, { cmd: 'mark' })
    };
  }

  snapshot(tabId: number): Promise<string> {
    return this.call<string>(tabId, { cmd: 'snapshot' }, 30_000);
  }
}
