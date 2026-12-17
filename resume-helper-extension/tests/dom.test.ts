// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptFileLoading": true}}
/**
 * DeepSeek DOM functions against a fake DeepSeek page.
 * The fake page follows the structure the old extension worked with (textarea#chat-input,
 * div[role=button] send/stop with svg icons, .ds-markdown answers). Real snapshots (Runner tab →
 * "Save DeepSeek snapshot") should be added here as fixtures when DeepSeek changes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as dom from '../src/deepseek/dom';

const SEND_ICON = '<svg viewBox="0 0 16 16"><path d="M8 2 L8 14 M3 7 L8 2 L13 7"></path></svg>';
const STOP_ICON = '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8"></rect></svg>';

function page(opts: { answers?: string[]; generating?: boolean; thinkingOn?: boolean; extra?: string; userMessage?: string } = {}) {
  const answers = (opts.answers ?? [])
    .map((a) => `<div class="msg assistant"><div class="ds-markdown">${a}</div></div>`)
    .join('');
  document.body.innerHTML = `
    <div id="root">
      <div class="chat">
        ${opts.userMessage ? `<div class="msg user"><div class="user-text">${opts.userMessage}</div></div>` : ''}
        ${answers}
      </div>
      <div class="composer">
        <textarea id="chat-input" placeholder="Message DeepSeek"></textarea>
        <div class="toolbar">
          <div role="button" class="ds-toggle-button${opts.thinkingOn ? ' ds-toggle-button--selected' : ''}" id="think">DeepThink (R1)</div>
          <div role="button" class="ds-toggle-button" id="search">Search</div>
          <div role="button" id="send" aria-disabled="false">${opts.generating ? STOP_ICON : SEND_ICON}</div>
        </div>
      </div>
      ${opts.extra ?? ''}
    </div>`;
  const think = document.getElementById('think')!;
  think.addEventListener('click', () => think.classList.toggle('ds-toggle-button--selected'));
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('inspect', () => {
  it('idle chat page', () => {
    page({ thinkingOn: true });
    const s = dom.inspect(document, 0);
    expect(s.inputFound).toBe(true);
    expect(s.sendFound).toBe(true);
    expect(s.generating).toBe(false);
    expect(s.assistantCount).toBe(0);
    expect(s.loggedOut).toBe(false);
    expect(s.modes).toEqual({ thinking: true, search: false });
  });

  it('square icon = generating', () => {
    page({ generating: true, answers: ['partial'] });
    const s = dom.inspect(document, 0);
    expect(s.generating).toBe(true);
    expect(s.lastLength).toBe('partial'.length);
  });

  it('aria-label "Stop" = generating', () => {
    page({ extra: '<div role="button" aria-label="Stop generating">x</div>' });
    expect(dom.inspect(document, 0).generating).toBe(true);
  });

  it('server busy toast, usage limit and network error', () => {
    page({ extra: '<div class="ds-toast">The server is busy. Please try again later.</div>' });
    expect(dom.inspect(document, 0).busy).toBe(true);
    page({ extra: '<div role="alert">You have reached the daily limit</div>' });
    expect(dom.inspect(document, 0).limit).toBe(true);
    page({ extra: '<div class="notification">Network error, please retry</div>' });
    expect(dom.inspect(document, 0).networkError).toBe(true);
  });

  it('prompt text that mentions "try again later" does not count as busy', () => {
    page({ userMessage: 'If it fails, please try again later. Return JSON.' });
    expect(dom.inspect(document, 0).busy).toBe(false);
  });

  it('short refusal answer = refusal; a JSON answer is never a refusal', () => {
    page({ answers: ["Sorry, that's beyond my current scope. Let's talk about something else."] });
    expect(dom.inspect(document, 0).refusal).toBe(true);
    page({ answers: ['<pre><code>{"resume": {}}</code></pre>'] });
    expect(dom.inspect(document, 0).refusal).toBe(false);
  });

  it('login page (password field, no chat box) = logged out', () => {
    document.body.innerHTML = '<form><input type="email"><input type="password"><button>Log in</button></form>';
    const s = dom.inspect(document, 0);
    expect(s.loggedOut).toBe(true);
    expect(s.inputFound).toBe(false);
  });

  it('captcha iframe = captcha', () => {
    page({ extra: '<iframe src="https://challenges.cloudflare.com/turnstile/abc"></iframe>' });
    expect(dom.inspect(document, 0).captcha).toBe(true);
  });

  it('continue button is found', () => {
    page({ answers: ['part'], extra: '<div role="button">Continue generating</div>' });
    expect(dom.inspect(document, 0).continueVisible).toBe(true);
  });

  it('hidden elements are ignored', () => {
    page({ extra: '<div class="ds-toast" style="display:none">The server is busy</div>' });
    expect(dom.inspect(document, 0).busy).toBe(false);
  });
});

describe('actions', () => {
  it('T8-02/03 fillInput sets the exact text (30,000 chars, special characters) and fires input events', () => {
    page();
    const ta = document.getElementById('chat-input') as HTMLTextAreaElement;
    let inputs = 0;
    ta.addEventListener('input', () => inputs++);
    const text = `${'x'.repeat(30_000)}\n"quotes" \\back\\slash {{ }} 😀 中文\r\nend`;
    const r = dom.fillInput(document, text);
    expect(r.ok).toBe(true);
    expect(ta.value).toBe(text.replace(/\r\n/g, '\n'));
    expect(inputs).toBeGreaterThan(0);
  });

  it('fillInput without a chat box', () => {
    document.body.innerHTML = '<div>nothing</div>';
    expect(dom.fillInput(document, 'x')).toMatchObject({ ok: false, reason: 'INPUT_NOT_FOUND' });
  });

  it('clickSend clicks the send button; disabled button is not clicked', () => {
    page();
    let clicks = 0;
    document.getElementById('send')!.addEventListener('click', () => clicks++);
    expect(dom.clickSend(document).clicked).toBe(true);
    expect(clicks).toBe(1);
    document.getElementById('send')!.setAttribute('aria-disabled', 'true');
    expect(dom.clickSend(document)).toMatchObject({ clicked: false });
    expect(clicks).toBe(1);
  });

  it('stop button found only while generating', () => {
    page({ generating: true });
    expect(dom.clickStop(document)).toBe(true);
    page({ generating: false });
    expect(dom.clickStop(document)).toBe(false);
  });

  it('T8-12 setModes turns DeepThink off and leaves Search off', () => {
    page({ thinkingOn: true });
    const r = dom.setModes(document, { thinking: false, search: false });
    expect(r.changed).toEqual(['thinking']);
    expect(dom.readModes(document)).toEqual({ thinking: false, search: false });
    const again = dom.setModes(document, { thinking: false, search: false });
    expect(again.changed).toEqual([]);
  });

  it('unknown toggle state is reported, not clicked', () => {
    document.body.innerHTML = '<textarea id="chat-input"></textarea><div role="button" id="t">DeepThink</div>';
    let clicks = 0;
    document.getElementById('t')!.addEventListener('click', () => clicks++);
    const r = dom.setModes(document, { thinking: false, search: false });
    expect(r.unknown).toEqual(['thinking']);
    expect(clicks).toBe(0);
  });
});

describe('readAnswer', () => {
  it('T8-23/24 reads only answers after the baseline, never the user prompt, never reasoning', () => {
    page({
      userMessage: 'PROMPT with example {"resume": {"contact": {"name": "EXAMPLE"}}}',
      answers: [
        'old answer from an earlier turn',
        '<div class="ds-think-content">thinking about {"resume": "draft"}</div><p>Here you go:</p><pre><code>{"resume": {"contact": {"name": "Real"}}}</code></pre>'
      ]
    });
    const r = dom.readAnswer(document, 1);
    expect(r.text).toContain('"Real"');
    expect(r.text).not.toContain('EXAMPLE');
    expect(r.text).not.toContain('old answer');
    expect(r.text).not.toContain('draft');
    expect(r.codeBlocks).toEqual(['{"resume": {"contact": {"name": "Real"}}}']);
  });

  it('baseline 0 with continue: all parts of this run are joined', () => {
    page({ answers: ['part one', 'part two'] });
    expect(dom.readAnswer(document, 0).text).toBe('part one\n\npart two');
  });

  it('hash changes when the text changes', () => {
    expect(dom.hashText('abc')).not.toBe(dom.hashText('abd'));
    expect(dom.hashText('abc')).toBe(dom.hashText('abc'));
  });
});

describe('snapshot', () => {
  it('removes scripts', () => {
    page({ extra: '<script>window.secret = 1</script>' });
    const html = dom.snapshot(document);
    expect(html).toContain('chat-input');
    expect(html).not.toContain('window.secret');
  });
});

describe('reused chat: the new answer is found even when old answers re-render or vanish', () => {
  const add = (html: string) => {
    const d = document.createElement('div');
    d.className = 'msg assistant';
    d.innerHTML = `<div class="ds-markdown">${html}</div>`;
    document.querySelector('.chat')!.appendChild(d);
  };
  it('old answer unmounted (long chat) -> by position the new answer is missed; with a mark it is read', () => {
    page({ answers: ['{"ready": true}', '{"q1":"o1"}'] });
    const baseline = dom.markAnswers(document);
    document.querySelector('.msg.assistant')!.remove(); // DeepSeek dropped the oldest message from the DOM
    add('{"q1":"o5","q2":["o2"]}');
    expect(dom.readAnswer(document, baseline).text).toBe('{"q1":"o5","q2":["o2"]}');
    expect(dom.inspect(document, baseline).lastLength).toBeGreaterThan(0);
    dom.clearMark();
    expect(dom.readAnswer(document, baseline).text).toBe(''); // the old bug: "empty answer"
  });
  it('old answers re-rendered as new elements are not taken as the new answer', () => {
    page({ answers: ['old one', 'old two'] });
    const baseline = dom.markAnswers(document);
    document.querySelector('.chat')!.innerHTML = '';
    add('old one');
    add('old two');
    expect(dom.readAnswer(document, baseline).text).toBe(''); // re-rendered old answers are old
    add('old two'); // the same text once more IS new (e.g. the same JSON again)
    expect(dom.readAnswer(document, baseline).text).toBe('old two');
    document.querySelector('.chat')!.lastElementChild!.remove();
    add('{"q1":"o3"}');
    expect(dom.readAnswer(document, baseline).text).toBe('{"q1":"o3"}');
    expect(dom.readAnswer(document, -1).text).toBe('{"q1":"o3"}');
    dom.clearMark();
  });
});
