/**
 * NETWORK WATCH (Auto bid): which requests of a tab failed because the connection broke.
 *
 * The bidder's Chrome goes through a proxy / VPN that sometimes drops connections
 * (net::ERR_TUNNEL_CONNECTION_FAILED). Then a job site shows Chrome's "This site can't be reached" page, or it
 * loads but some of its own parts failed: Greenhouse's upload setup (its resume upload then fails with "Cannot read
 * properties of undefined (reading 'uploadFile')"), its location search, a page's stylesheet or script. A person
 * presses Reload; Auto bid does the same when this says the page is broken.
 *
 * Only reads what Chrome reports (webRequest, observe only): nothing is blocked or changed.
 */
import { baseDomain } from 'resume-helper-shared';

export interface NetFail {
  at: number;
  url: string;
  host: string;
  /** webRequest type: main_frame, sub_frame, script, stylesheet, xmlhttprequest… */
  type: string;
  /** "net::ERR_TUNNEL_CONNECTION_FAILED" */
  error: string;
  /** The origin of the page that asked for it. */
  initiator: string;
}

/** Errors of the connection itself (not "the page cancelled it" or "an ad blocker stopped it"). */
const NET_ERROR_RE =
  /^net::ERR_(TUNNEL_CONNECTION_FAILED|PROXY_[A-Z_]+|SOCKS_[A-Z_]+|CONNECTION_(RESET|CLOSED|REFUSED|FAILED|TIMED_OUT|ABORTED)|TIMED_OUT|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|EMPTY_RESPONSE|SSL_PROTOCOL_ERROR|HTTP2_[A-Z_]+|QUIC_PROTOCOL_ERROR|ADDRESS_UNREACHABLE|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH|SPDY_[A-Z_]+)$/;

/** Hosts whose failure never breaks an application form (analytics, ads, chat widgets, tracking). */
const HARMLESS_HOST_RE =
  /google-analytics|googletagmanager|doubleclick|googlesyndication|googleadservices|facebook|fbcdn|hotjar|segment\.(io|com)|sentry|datadog|newrelic|nr-data|intercom|hubspot|hs-scripts|hs-analytics|linkedin|licdn|bing\.com|clarity\.ms|fullstory|optimizely|mixpanel|amplitude|heap(analytics)?|quantserve|adroll|taboola|outbrain|twitter|tiktok|snapchat|reddit|pinterest|cookielaw|onetrust|cookiebot|trustarc|usercentrics|drift|zendesk|qualified|6sense|bizible|marketo|pardot|demandbase|clearbit|g2crowd|crazyegg|mouseflow|logrocket|smartlook|yandex|baidu/i;

/** ATS hosts that serve application forms inside a company page (their failure always counts). */
const ATS_HOST_RE = /greenhouse\.io|lever\.co|ashbyhq\.com|ashbyprd\.com|myworkdayjobs\.com|workday\.com|smartrecruiters\.com|icims\.com|jobvite\.com|bamboohr\.com|jazzhr\.com|applytojob\.com|workable\.com|breezy\.hr|recruitee\.com|rippling\.com|pinpointhq\.com|recruiterflow\.com|teamtailor\.com|successfactors|taleo\.net|oraclecloud\.com|paylocity\.com|ultipro\.com|dayforcehcm\.com|adp\.com/i;

/**
 * The "are you human" box (Cloudflare, hCaptcha, reCAPTCHA, DataDome…). Its frame drops out while the check runs
 * (ERR_EMPTY_RESPONSE on brunhild.challenges.cloudflare.com, UKG 2026-12-30) and the page was then reloaded as
 * "broken" — which empties the form that was just filled and starts the check over. It is waited for and clicked
 * instead, never reloaded.
 */
const CHALLENGE_HOST_RE = /challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|arkoselabs|funcaptcha|perimeterx|px-cloud|datadome|geetest/i;

export function isNetError(error: string): boolean {
  return NET_ERROR_RE.test(error);
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Does this failure break the page?
 * - `site`: a part of the site itself (same domain as the page, or an ATS): its frame, a script, a stylesheet,
 *   or one of its own data requests (Greenhouse's upload setup is one).
 * - `any`: also scripts / stylesheets / frames from other domains (a CDN), when the page was not recognized at all.
 */
export function breaksPage(f: Pick<NetFail, 'type' | 'host' | 'initiator' | 'error'>, pageHost: string, mode: 'site' | 'any'): boolean {
  if (!isNetError(f.error) || !f.host || HARMLESS_HOST_RE.test(f.host) || CHALLENGE_HOST_RE.test(f.host)) return false;
  if (!['sub_frame', 'script', 'stylesheet', 'xmlhttprequest'].includes(f.type)) return false;
  const from = hostOf(f.initiator) || pageHost;
  const own = baseDomain(f.host) === baseDomain(from) || baseDomain(f.host) === baseDomain(pageHost) || ATS_HOST_RE.test(f.host);
  if (own) return true;
  return mode === 'any' && f.type !== 'xmlhttprequest';
}

/** "ERR_TUNNEL_CONNECTION_FAILED: boards.greenhouse.io, cdn.x.com (+2)" */
export function describeFails(list: Array<Pick<NetFail, 'host' | 'error'>>): string {
  if (!list.length) return '';
  const errors = [...new Set(list.map((f) => f.error.replace(/^net::/, '')))];
  const hosts = [...new Set(list.map((f) => f.host))];
  return `${errors.slice(0, 2).join(', ')}: ${hosts.slice(0, 2).join(', ')}${hosts.length > 2 ? ` (+${hosts.length - 2})` : ''}`;
}

export class NetWatch {
  /** tab -> failures since its page last started loading */
  private fails = new Map<number, NetFail[]>();
  /** tab -> the error of its last page load (Chrome shows its error page) */
  private mainFail = new Map<number, NetFail>();

  constructor() {
    const api = chrome.webRequest;
    if (!api?.onErrorOccurred) return; // no "webRequest" permission (tests, old build)
    api.onBeforeRequest.addListener(
      (d) => {
        if (d.tabId < 0 || d.type !== 'main_frame') return undefined;
        // a new page in the tab: what failed before belongs to the old page
        this.fails.delete(d.tabId);
        this.mainFail.delete(d.tabId);
        return undefined;
      },
      { urls: ['<all_urls>'], types: ['main_frame'] }
    );
    api.onErrorOccurred.addListener(
      (d) => {
        if (d.tabId < 0 || /^chrome-extension:/i.test(d.initiator ?? '')) return;
        const f: NetFail = { at: Date.now(), url: d.url.slice(0, 300), host: hostOf(d.url), type: d.type, error: d.error, initiator: d.initiator ?? '' };
        if (d.type === 'main_frame') {
          if (isNetError(d.error)) this.mainFail.set(d.tabId, f);
          return;
        }
        const list = this.fails.get(d.tabId) ?? [];
        list.push(f);
        this.fails.set(d.tabId, list.slice(-60));
      },
      { urls: ['<all_urls>'] }
    );
    api.onCompleted.addListener(
      (d) => {
        if (d.tabId >= 0 && d.type === 'main_frame') this.mainFail.delete(d.tabId);
      },
      { urls: ['<all_urls>'], types: ['main_frame'] }
    );
    chrome.tabs.onRemoved.addListener((id) => {
      this.fails.delete(id);
      this.mainFail.delete(id);
    });
  }

  /** The page itself did not load ("ERR_TUNNEL_CONNECTION_FAILED"), or null. */
  mainError(tabId: number): string | null {
    return this.mainFail.get(tabId)?.error.replace(/^net::/, '') ?? null;
  }

  /** Parts of the page that failed to load and break it (see `breaksPage`). */
  broken(tabId: number, pageUrl: string, mode: 'site' | 'any'): NetFail[] {
    const host = hostOf(pageUrl);
    return (this.fails.get(tabId) ?? []).filter((f) => breaksPage(f, host, mode));
  }

  /** Forget a tab's failures (before reloading it). */
  clear(tabId: number): void {
    this.fails.delete(tabId);
    this.mainFail.delete(tabId);
  }
}

let shared: NetWatch | null = null;

/** The one watcher (made when the background starts, so it sees every request). */
export function netWatch(): NetWatch {
  shared ??= new NetWatch();
  return shared;
}

/**
 * Does the internet work at all (through the same proxy as the tabs)? Two neutral addresses are tried; nothing
 * about the bidder or the job is sent.
 */
export async function internetWorks(): Promise<boolean> {
  for (const url of ['https://www.gstatic.com/generate_204', 'https://www.cloudflare.com/cdn-cgi/trace']) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: ctl.signal });
      if (r.status < 500) return true;
    } catch {
      /* try the next one */
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

/** Chrome's own error page is showing in the tab's main frame (scripts cannot run there). */
export async function showsErrorPage(tabId: number): Promise<boolean> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => document.readyState });
    return false;
  } catch (e) {
    return /error page/i.test(e instanceof Error ? e.message : String(e));
  }
}
