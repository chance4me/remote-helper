import { defineContentScript } from 'wxt/utils/define-content-script';
import { autoScrollCollect, sortMostRecent, captureCurrentPage, collectJobLinks, pageSnapshot } from '../src/capture/jobright-page';
import type { JobrightMessage } from '../src/common/messages';

export default defineContentScript({
  matches: ['https://jobright.ai/*'],
  runAt: 'document_idle',
  main() {
    const initialPath = location.pathname;
    chrome.runtime.onMessage.addListener((msg: JobrightMessage, _sender, sendResponse) => {
      if (msg?.type === 'jobright-capture') {
        captureCurrentPage(document, initialPath).then(sendResponse, (err) =>
          sendResponse({ ok: false, code: 'UNKNOWN', message: (err as Error)?.message ?? String(err) })
        );
        return true;
      }
      if (msg?.type === 'jobright-scroll-links') {
        (async () => {
          // Jobright opens its list on "Recommended": switch to "Most Recent" first
          const sort = msg.mostRecent ? await sortMostRecent(document) : 'none';
          // skipKnown: jobs already saved on the server don't count, so the list is walked until `max` NEW jobs
          const keep = msg.skipKnown
            ? async (urls: string[]) => {
                const r = (await chrome.runtime.sendMessage({ type: 'jobs-known', urls })) as { ok: boolean; known?: string[] };
                if (!r?.ok) return urls;
                const known = new Set(r.known ?? []);
                return urls.filter((u) => !known.has(u));
              }
            : undefined;
          const max = Math.min(Math.max(msg.max ?? 50, 1), 200);
          return { ...(await autoScrollCollect(document, max, !!msg.autofillOnly, { keep })), sort };
        })().then(
          (r) => sendResponse({ ok: true, ...r }),
          (err) => sendResponse({ ok: false, code: 'UNKNOWN', message: (err as Error)?.message ?? String(err) })
        );
        return true;
      }
      if (msg?.type === 'jobright-snapshot') {
        sendResponse({ ok: true, html: pageSnapshot(document), url: location.href });
        return false;
      }
      if (msg?.type === 'jobright-links') {
        sendResponse({ ok: true, urls: collectJobLinks(document) });
        return false;
      }
      return undefined;
    });
  }
});
