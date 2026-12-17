import { defineBackground } from 'wxt/utils/define-background';
import { AppError, hiringCafeCard, hiringCafeJobKey, isHiringCafeHost, isJobrightJobUrl, jobFromHiringCafe, toErrorInfo, type CapturedJob } from 'resume-helper-shared';
import { BatchImporter, captureUrl } from '../src/capture/batch';
import type { HcJobAnswer, HcPageInfo } from '../src/capture/hiringcafe-page';
import type { JobrightCaptureResult, PanelMessage } from '../src/common/messages';
import { apiCall } from '../src/common/api';
import { fetchSources, getSettings, onSettingsChanged, saveSettings, type Settings } from '../src/common/settings';
import { AutofillService } from '../src/autofill/service';
import { AutoAgent } from '../src/bid/auto-agent';
import { BidRunner } from '../src/bid/bid-runner';
import { netWatch } from '../src/common/net-watch';
import { AgentHub } from '../src/runner/agent-hub';
import { Runner } from '../src/runner/runner';
import { getRunnerTab, showRunnerWindow } from '../src/runner/window';

export default defineBackground(() => {
  netWatch(); // first: it must see every request of the job tabs (failed ones = reload the page)
  const hub = new AgentHub();
  const runner = new Runner(hub);
  const batch = new BatchImporter(() => void runner.poll('kick'));
  const autofill = new AutofillService(hub);
  const bid: BidRunner = new BidRunner(autofill, {
    kick: () => void runner.poll('kick'),
    runnerStatus: () => runner.getStatus(),
    agentOn: (): Promise<boolean> => agent.isOn()
  });
  // the Auto agent (docs/PLAN-v6-agent.md): finds jobs and feeds the Auto bid line by itself
  const agent: AutoAgent = new AutoAgent(bid, batch);

  const setup = () => {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
    chrome.alarms.create('runner-poll', { periodInMinutes: 0.5 });
  };
  setup();
  chrome.runtime.onInstalled.addListener(setup);
  chrome.runtime.onStartup.addListener(() => void runner.poll('startup'));
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === 'runner-poll') void runner.poll('alarm');
    if (a.name === 'auto-fetch') void runAutoFetch();
  });

  /** The timer (and "Run now"): every board switched on (Jobright, HiringCafe), one after the other. */
  async function runAutoFetch() {
    const s = await getSettings();
    if (!s.token || !fetchSources(s).length) return;
    if (await agent.isOn()) return; // the Auto agent fetches by itself
    const result = await batch.fetchAll(s, s.autoFetch.max, { skipUnknownCompany: s.importOptions.skipUnknownCompany, auto: true });
    const latest = await getSettings();
    await saveSettings({ autoFetch: { ...latest.autoFetch, lastRunAt: Date.now(), lastResult: result.message } });
  }

  let scheduledEvery = -1;
  async function scheduleAutoFetch(s: Settings) {
    const every = s.autoFetch.enabled && fetchSources(s).length ? s.autoFetch.everyMin : 0;
    if (every === scheduledEvery) return;
    scheduledEvery = every;
    await chrome.alarms.clear('auto-fetch');
    if (every > 0) chrome.alarms.create('auto-fetch', { periodInMinutes: every, delayInMinutes: Math.min(every, 1) });
  }
  void getSettings().then(scheduleAutoFetch);

  // a notification clicked: the DeepSeek window (not for the Auto agent's: its card in the Jobs tab says more). A
  // "click the Cloudflare box" one brings its own tab in front instead: the HiringCafe fetch window here, an Auto
  // bid job's tab in bid-runner.ts (the DeepSeek window must not cover it).
  const onNotification = (id: string) => {
    if (id.startsWith('fetch-cf-')) {
      void batch.showFetchWindow();
      void Promise.resolve(chrome.notifications.clear(id)).catch(() => undefined);
      return;
    }
    if (id.startsWith('agent-') || id.startsWith('bid-cf-')) return;
    void showRunnerWindow();
  };
  chrome.notifications.onClicked.addListener(onNotification);
  chrome.notifications.onButtonClicked.addListener(onNotification);

  let lastToken: string | null | undefined;
  onSettingsChanged((s) => {
    if (s.token !== lastToken) {
      lastToken = s.token;
      runner.resetRegistration();
    }
    void scheduleAutoFetch(s);
    void runner.poll('settings');
  });

  /**
   * "Capture from this tab" on HiringCafe: the job of the page's address. The page's own data is taken when it is that
   * job (the site changes pages without reloading them: its data can be an earlier page's), else the job page is read
   * again through the tab (the site's own address for the job).
   */
  async function captureHiringCafeTab(tabId: number, url: string): Promise<{ ok: true; job: CapturedJob }> {
    const key = hiringCafeJobKey(url);
    if (!key) throw new AppError('NOT_A_JOB_PAGE', 'Open one HiringCafe job (its own page: hiringcafe.com/job/...), then capture again.');
    let page: HcPageInfo | null = null;
    try {
      page = (await chrome.tabs.sendMessage(tabId, { type: 'hc-page' })) as HcPageInfo;
    } catch {
      throw new AppError('NOT_A_JOB_PAGE', 'Reload the HiringCafe page (F5), then capture again.');
    }
    if (page?.challenge) throw new AppError('NOT_A_JOB_PAGE', 'Click the Cloudflare box on the HiringCafe page first, then capture again.');
    const card = page?.job ? hiringCafeCard(page.job) : null;
    const same = !!card && (key === card.key || key === card.id || key.endsWith(card.key) || key.endsWith(card.id));
    if (page?.job && same) {
      const job = jobFromHiringCafe(page.job, page.url);
      if (job) return { ok: true, job };
    }
    const r = (await chrome.tabs.sendMessage(tabId, { type: 'hc-job', key, id: card?.id ?? key }).catch(() => null)) as HcJobAnswer | null;
    if (r?.challenge) throw new AppError('NOT_A_JOB_PAGE', 'Cloudflare asks if you are human: click its box on the HiringCafe page (reload it if the box is not shown), then capture again.');
    const job = r?.ok && r.job ? jobFromHiringCafe(r.job, r.url ?? url) : null;
    if (!job) throw new AppError('NOT_A_JOB_PAGE', r?.message ?? 'HiringCafe did not give this job. Reload the page, then capture again.');
    return { ok: true, job };
  }

  /** The page the bidder is looking at (never the DeepSeek runner window). */
  async function activeJobTab(): Promise<chrome.tabs.Tab | null> {
    const rt = await getRunnerTab();
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs.find((t) => t.id !== rt?.tabId);
    return tab ?? null;
  }

  async function handle(msg: PanelMessage): Promise<unknown> {
    switch (msg.type) {
      case 'runner-status':
        return { ok: true, status: await runner.getStatus(), batch: await batch.getProgress() };
      case 'runner-kick':
        void runner.poll('kick');
        return { ok: true };
      case 'runner-register':
        runner.resetRegistration();
        void runner.poll('kick');
        return { ok: true };
      case 'runner-stop-current':
        runner.stopCurrent();
        return { ok: true };
      case 'runner-show-window':
        await showRunnerWindow();
        return { ok: true };
      case 'runner-snapshot':
        return { ok: true, key: await runner.snapshot(msg.label) };
      case 'capture-active': {
        const tab = await activeJobTab();
        if (tab?.id && tab.url && isHiringCafeHost(tab.url)) return captureHiringCafeTab(tab.id, tab.url);
        if (!tab?.id || !tab.url || !isJobrightJobUrl(tab.url)) {
          throw new AppError('NOT_A_JOB_PAGE', 'Open a Jobright job page (jobright.ai/jobs/info/...) or a HiringCafe job page in this window, or paste the job by hand.');
        }
        try {
          const r = (await chrome.tabs.sendMessage(tab.id, { type: 'jobright-capture' })) as JobrightCaptureResult;
          if (r?.ok) return r;
          if (r && !r.ok && r.code === 'JOBRIGHT_LOGIN_OR_LIMIT') return r;
        } catch {
          // content script not in this tab yet (tab opened before install/update): capture without it
        }
        return { ok: true, job: await captureUrl(tab.url) };
      }
      case 'list-jobright-tabs': {
        const tabs = await chrome.tabs.query({ url: 'https://jobright.ai/jobs/info/*' });
        return { ok: true, urls: tabs.map((t) => t.url).filter((u): u is string => !!u && isJobrightJobUrl(u)) };
      }
      case 'batch-start':
        void batch.start(msg.urls, msg.profileId, { mode: 'batch' }).catch(() => undefined);
        return { ok: true };
      case 'import-from-active': {
        // "Fetch now": every board switched on (Jobright, HiringCafe)
        const s = await getSettings();
        if (!fetchSources(s).length) throw new AppError('VALIDATION', 'Switch on Jobright or HiringCafe (with its search link) first.');
        void batch.fetchAll(s, msg.max, { skipUnknownCompany: s.importOptions.skipUnknownCompany }).catch(() => undefined);
        return { ok: true };
      }
      case 'active-tab-url': {
        const tab = await activeJobTab();
        return { ok: true, url: tab?.url ?? '' };
      }
      case 'jobright-snapshot-active': {
        // the page as it is (its own job data kept) for checking what the readers expect: Jobright or HiringCafe
        const tab = await activeJobTab();
        const hc = isHiringCafeHost(tab?.url);
        if (!tab?.id || !tab.url || (!hc && !tab.url.includes('jobright.ai'))) throw new AppError('NOT_A_JOB_PAGE', 'Open the Jobright or HiringCafe page first.');
        let r: { html: string; url: string };
        try {
          r = (await chrome.tabs.sendMessage(tab.id, { type: hc ? 'hc-snapshot' : 'jobright-snapshot' })) as { html: string; url: string };
        } catch {
          throw new AppError('NOT_A_JOB_PAGE', 'Reload the page (F5), then press the button again.');
        }
        const label = hc ? (hiringCafeJobKey(tab.url) ? 'hiringcafe-job' : 'hiringcafe-list') : 'jobright-list';
        const saved = await apiCall<{ key: string }>('/runner/snapshot', { body: { label, url: r.url, html: r.html } });
        return { ok: true, key: saved.key };
      }
      case 'auto-fetch-now':
        void runAutoFetch();
        return { ok: true };
      case 'batch-stop':
        await batch.stop();
        return { ok: true };
      case 'jobs-known': {
        const r = await apiCall<{ known: string[] }>('/jobs/known', { body: { urls: msg.urls.slice(0, 1000) } });
        return { ok: true, known: r.known };
      }
      default:
        return undefined;
    }
  }

  chrome.runtime.onMessage.addListener((msg: PanelMessage & { type?: string }, _sender, sendResponse) => {
    const known = [
      'runner-status',
      'runner-kick',
      'runner-register',
      'runner-stop-current',
      'runner-show-window',
      'runner-snapshot',
      'capture-active',
      'list-jobright-tabs',
      'batch-start',
      'import-from-active',
      'active-tab-url',
      'jobright-snapshot-active',
      'auto-fetch-now',
      'batch-stop',
      'jobs-known'
    ];
    if (!msg?.type || !known.includes(msg.type)) return undefined; // e.g. 'print-ready' is for pdf.ts
    handle(msg).then(sendResponse, (err) => {
      const info = toErrorInfo(err);
      sendResponse({ ok: false, code: info.code, message: info.message });
    });
    return true;
  });

  void runner.poll('boot');
});
