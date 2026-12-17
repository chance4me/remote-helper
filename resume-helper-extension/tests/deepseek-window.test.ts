/** V5-95 a saved DeepSeek tab counts only while it is a DeepSeek page (Chrome numbers tabs anew at every start). */
import { describe, expect, it } from 'vitest';
import { isDeepSeekTab } from '../src/runner/window';

const tab = (url: string, pendingUrl?: string) => ({ url, pendingUrl }) as chrome.tabs.Tab;

describe('V5-95 the DeepSeek windows', () => {
  it('a DeepSeek page (also while it loads, or its sign-in page) counts; a job tab or Outlook with that number does not', () => {
    expect(isDeepSeekTab(tab('https://chat.deepseek.com/a/chat/s/9b4e'))).toBe(true);
    expect(isDeepSeekTab(tab('', 'https://chat.deepseek.com/'))).toBe(true);
    expect(isDeepSeekTab(tab('https://chat.deepseek.com/sign_in'))).toBe(true);
    expect(isDeepSeekTab(tab('https://job-boards.greenhouse.io/embed/job_app?for=earnin'))).toBe(false);
    expect(isDeepSeekTab(tab('https://outlook.live.com/mail/0/'))).toBe(false);
    expect(isDeepSeekTab(null)).toBe(false);
  });
});
