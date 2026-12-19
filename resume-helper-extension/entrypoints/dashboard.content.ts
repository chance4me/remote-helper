import { defineContentScript } from 'wxt/utils/define-content-script';
import { startDashboardBridge } from '../src/common/dashboard-bridge';

/**
 * Runs only on the Resume Helper dashboard (the server address in Settings): the background registers it for that
 * address. The dashboard's PDF button asks the extension to print the resume, so the PDF is exactly the one the
 * extension makes (Chrome's printToPDF), shown in the same preview tab.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  registration: 'runtime',
  main() {
    startDashboardBridge();
  }
});
