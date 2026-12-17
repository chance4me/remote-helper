import { defineContentScript } from 'wxt/utils/define-content-script';
import * as dom from '../src/deepseek/dom';
import { AGENT_PORT, type AgentRequest } from '../src/deepseek/protocol';

/**
 * DeepSeek page agent. It does nothing on its own: the background sends a command,
 * the agent reads or changes the page and answers. No timers, no clipboard.
 */
export default defineContentScript({
  matches: ['https://chat.deepseek.com/*'],
  runAt: 'document_idle',
  main() {
    let port: chrome.runtime.Port | null = null;
    let retries = 0;

    const run = (msg: AgentRequest): unknown => {
      switch (msg.cmd) {
        case 'inspect':
          return dom.inspect(document, msg.baseline);
        case 'setModes':
          return dom.setModes(document, msg.want);
        case 'fillInput':
          return dom.fillInput(document, msg.text);
        case 'clickSend':
          return dom.clickSend(document);
        case 'pressEnter':
          dom.pressEnter(document);
          return null;
        case 'clickStop':
          return dom.clickStop(document);
        case 'clickContinue':
          return dom.clickContinue(document);
        case 'mark':
          return dom.markAnswers(document);
        case 'readAnswer':
          return dom.readAnswer(document, msg.baseline);
        case 'snapshot':
          return dom.snapshot(document);
        default:
          throw new Error(`Unknown command ${(msg as { cmd?: string }).cmd}`);
      }
    };

    const connect = () => {
      if (!chrome.runtime?.id) return; // extension was reloaded: this old script must stop
      try {
        port = chrome.runtime.connect({ name: AGENT_PORT });
      } catch {
        retry();
        return;
      }
      port.onMessage.addListener((msg: AgentRequest) => {
        try {
          port?.postMessage({ id: msg.id, ok: true, result: run(msg) });
        } catch (err) {
          port?.postMessage({ id: msg.id, ok: false, error: (err as Error)?.message ?? String(err) });
        }
      });
      port.onDisconnect.addListener(() => {
        port = null;
        retry(); // the background restarted: reconnect so it can find this page again
      });
      port.postMessage({ type: 'hello', url: location.href });
      retries = 0;
    };

    const retry = () => {
      if (!chrome.runtime?.id) return;
      retries += 1;
      setTimeout(connect, Math.min(5000, 300 * retries));
    };

    connect();
  }
});
