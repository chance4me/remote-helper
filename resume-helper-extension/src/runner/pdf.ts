/**
 * Print resume HTML to PDF with Chrome (same engine as the old extension: Page.printToPDF).
 * The print tab opens inside the runner window, so the bidder's window is never touched.
 */
import { AppError } from 'resume-helper-shared';
import { withDeepSeek } from '../deepseek/lock';

/** Print in the DeepSeek / runner window (returns the PDF as base64). */
export function printHtmlToPdf(windowId: number, html: string): Promise<string> {
  // the print tab becomes the active tab of the DeepSeek window: never while an answer is streaming there
  return withDeepSeek('printing a PDF', () => printNow(windowId, html));
}

/** Print in another window (the bidder's own window: nothing is streaming there, so no lock). */
export function printHtmlToPdfInWindow(windowId: number, html: string): Promise<string> {
  return printNow(windowId, html);
}

async function printNow(windowId: number, html: string): Promise<string> {
  const id = crypto.randomUUID();
  const key = `print:${id}`;
  await chrome.storage.session.set({ [key]: html });

  let listener: ((msg: { type?: string; id?: string; ok?: boolean; error?: string }) => void) | null = null;
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AppError('PRINT_FAILED', 'The print page did not load in 20 seconds.')), 20_000);
    listener = (msg) => {
      if (msg?.type !== 'print-ready' || msg.id !== id) return;
      clearTimeout(timer);
      if (msg.ok) resolve();
      else reject(new AppError('PRINT_FAILED', msg.error || 'The print page failed.'));
    };
    chrome.runtime.onMessage.addListener(listener);
  });

  let tabId: number | undefined;
  try {
    const tab = await chrome.tabs.create({ windowId, url: chrome.runtime.getURL(`/print.html?id=${id}`), active: true });
    tabId = tab.id;
    if (tabId === undefined) throw new AppError('PRINT_FAILED', 'Could not open the print tab.');
    await ready;
    const target = { tabId };
    await chrome.debugger.attach(target, '1.3');
    try {
      const res = (await chrome.debugger.sendCommand(target, 'Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: true,
        marginTop: 0,
        marginBottom: 0,
        marginLeft: 0,
        marginRight: 0
      })) as { data?: string } | undefined;
      if (!res?.data) throw new AppError('PRINT_FAILED', 'Chrome returned an empty PDF.');
      return res.data;
    } finally {
      await chrome.debugger.detach(target).catch(() => undefined);
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('PRINT_FAILED', (err as Error)?.message || String(err));
  } finally {
    if (listener) chrome.runtime.onMessage.removeListener(listener);
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => undefined);
    await chrome.storage.session.remove(key).catch(() => undefined);
  }
}
