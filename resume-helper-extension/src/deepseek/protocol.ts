import type { ModeResult, PageState } from './dom';

/** Commands the background sends to the DeepSeek page (over a long-lived Port). */
export type AgentCommand =
  | { cmd: 'inspect'; baseline: number }
  | { cmd: 'setModes'; want: { thinking: boolean; search: boolean } }
  | { cmd: 'fillInput'; text: string }
  | { cmd: 'clickSend' }
  | { cmd: 'pressEnter' }
  | { cmd: 'clickStop' }
  | { cmd: 'clickContinue' }
  | { cmd: 'readAnswer'; baseline: number }
  | { cmd: 'mark' }
  | { cmd: 'snapshot' };

export type AgentRequest = AgentCommand & { id: number };
export type AgentResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
export type AgentHello = { type: 'hello'; url: string };

export const AGENT_PORT = 'ds-agent';

/** What the state machine needs from the page. */
export interface Agent {
  inspect(baseline: number): Promise<PageState>;
  setModes(want: { thinking: boolean; search: boolean }): Promise<ModeResult>;
  fillInput(text: string): Promise<{ ok: boolean; length: number; reason?: string }>;
  clickSend(): Promise<{ clicked: boolean; reason?: string }>;
  pressEnter(): Promise<void>;
  clickStop(): Promise<boolean>;
  clickContinue(): Promise<boolean>;
  readAnswer(baseline: number): Promise<{ text: string; codeBlocks: string[] }>;
  /** Remember the answers on the page now; later reads return only newer ones. Returns their count. */
  mark?(): Promise<number>;
}
