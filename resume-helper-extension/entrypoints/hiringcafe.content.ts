import { defineContentScript } from 'wxt/utils/define-content-script';
import { pageSnapshot } from '../src/capture/jobright-page';
import { hcJobRecord, hcPageInfo, hcSearchPageAt, readNextData } from '../src/capture/hiringcafe-page';
import type { HiringCafeMessage } from '../src/common/messages';

/** HiringCafe (hiringcafe.com, formerly hiring.cafe): reads the page's own job data for the job fetch. */
export default defineContentScript({
  matches: ['https://hiringcafe.com/*', 'https://www.hiringcafe.com/*', 'https://hiring.cafe/*', 'https://www.hiring.cafe/*'],
  runAt: 'document_idle',
  main() {
    chrome.runtime.onMessage.addListener((msg: HiringCafeMessage, _sender, sendResponse) => {
      const fail = (err: unknown) => sendResponse({ ok: false, message: (err as Error)?.message ?? String(err) });
      if (msg?.type === 'hc-page') {
        sendResponse(hcPageInfo(document));
        return false;
      }
      if (msg?.type === 'hc-search-page') {
        const buildId = readNextData(document)?.buildId;
        hcSearchPageAt(msg.searchUrl, typeof buildId === 'string' ? buildId : null, msg.page).then(sendResponse, fail);
        return true;
      }
      if (msg?.type === 'hc-job') {
        hcJobRecord(location.origin, msg.key, msg.id).then(sendResponse, fail);
        return true;
      }
      if (msg?.type === 'hc-snapshot') {
        sendResponse({ ok: true, html: pageSnapshot(document), url: location.href });
        return false;
      }
      return undefined;
    });
  }
});
