/**
 * Everything the driver knows about the DeepSeek page lives here.
 * When DeepSeek changes its page, fix it here (use Runner tab -> "Save DeepSeek snapshot"
 * to save the real page HTML to the server, then update these lists).
 */
export const DS_URL = 'https://chat.deepseek.com/';
export const DS_HOST_RE = /^chat\.deepseek\.com$/i;

export const SELECTORS = {
  input: [
    'textarea#chat-input',
    'textarea[placeholder*="DeepSeek"]',
    'textarea[placeholder*="essage"]',
    'textarea[placeholder*="sk "]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea'
  ],
  sendButton: [
    'div[role="button"][aria-label="Send"]',
    'button[aria-label="Send"]',
    '[role="button"][aria-label*="end message"]',
    'button[data-testid*="send"]',
    'button[type="submit"]'
  ],
  stopButton: [
    'div[role="button"][aria-label*="Stop"]',
    'button[aria-label*="Stop"]',
    '[role="button"][aria-label*="stop"]',
    '[data-testid*="stop"]'
  ],
  /** Rendered answers of the assistant (user messages are not rendered as markdown). */
  assistantMessage: ['.ds-markdown', '[class*="ds-markdown"]', '.markdown-body'],
  /** "DeepThink" reasoning blocks: never read as the answer. */
  thinkContainer: ['[class*="ds-think"]', '[class*="think-content"]', '[class*="thinking-content"]', '[class*="ds-thinking"]'],
  /** Toasts / alerts where "server busy", limits and network errors appear. */
  notices: ['[role="alert"]', '[class*="toast"]', '[class*="notification"]', '[class*="message-box"]', '[class*="ds-notice"]'],
  captcha: [
    'iframe[src*="captcha"]',
    'iframe[src*="challenges.cloudflare.com"]',
    'iframe[src*="turnstile"]',
    '#cf-challenge-running',
    '[class*="captcha"]'
  ],
  clickable: ['div[role="button"]', 'button', '[role="switch"]', '[role="checkbox"]']
} as const;

export const TEXT = {
  loginPath: /sign_in|signin|login|sign-up|signup/i,
  loginWords: /^(log in|login|sign in|sign up|登录|注册)$/i,
  captchaWords: /verify you are human|are you a robot|人机验证|安全验证|security check/i,
  continueButton: /^(continue|continue generating|继续生成|继续)$/i,
  thinkingToggle: /^(deep\s*think(\s*\(r1\))?|深度思考(\s*\(r1\))?|thinking)$/i,
  searchToggle: /^((web\s*)?search|联网搜索|智能搜索)$/i,
  busy: /server is busy|server busy|服务器繁忙|系统繁忙|too many requests|please try again later|稍后再试/i,
  limit: /reached (the|your) (daily |message |usage )?limit|usage limit|limit reached|额度已用完|次数已达上限/i,
  network: /network error|connection (error|lost|failed)|网络错误|网络异常|请检查网络/i,
  refusal: /beyond my current scope|i can'?t (help|assist) with|i'?m (sorry|unable)[^.]{0,40}(can'?t|cannot|unable)|无法回答|我无法提供|超出了我的能力/i
} as const;

export interface Timings {
  /** How often the background checks the page. */
  tickMs: number;
  /** Wait for the chat box after page load. */
  pageReadyMs: number;
  /** Wait for the user to log in / solve a check. */
  loginWaitMs: number;
  /** After clicking Send, how long until the message must show as sent. */
  sendConfirmMs: number;
  /** After sending, how long until DeepSeek must start answering. */
  noStartMs: number;
  /** Answer is done when it stopped changing this long (and the stop button is gone). */
  stableMs: number;
  /** Answer is also done when unchanged this long, even if the stop button looks stuck. */
  stuckDoneMs: number;
  maxContinues: number;
}

export const DEFAULT_TIMINGS: Timings = {
  tickMs: 1000,
  pageReadyMs: 25_000,
  loginWaitMs: 10 * 60_000,
  sendConfirmMs: 10_000,
  noStartMs: 60_000,
  stableMs: 2_500,
  stuckDoneMs: 30_000,
  maxContinues: 3
};

export const BUSY_RETRIES = 3;
export const BUSY_WAIT_MS = 30_000;
