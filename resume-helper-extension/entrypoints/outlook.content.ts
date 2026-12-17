import { defineContentScript } from 'wxt/utils/define-content-script';
import { accountEmails, currentFolder, listMail, needsLogin, openFolder, openMail, watchList } from '../src/bid/outlook-page';

/**
 * Outlook reader for Auto bid: answers the background only (account, folder, message list, one message).
 * Read only — it never deletes, moves or sends mail.
 */
export default defineContentScript({
  matches: ['https://outlook.live.com/*', 'https://outlook.office.com/*', 'https://outlook.office365.com/*'],
  runAt: 'document_idle',
  main() {
    // a new email in the list: tell the extension at once (a job waiting for its code goes on without delay). Not when
    // the list changes because the extension itself switches folders / opens an email.
    let busy = 0;
    let quietUntil = 0;
    watchList(document, () => {
      if (busy || Date.now() < quietUntil) return;
      void chrome.runtime.sendMessage({ type: 'mail-changed' }).catch(() => undefined);
    });
    chrome.runtime.onMessage.addListener((msg: { type?: string; key?: string; stamp?: string; folder?: 'inbox' | 'junk' }, _sender, sendResponse) => {
      if (!msg?.type?.startsWith('mail-')) return undefined;
      const done = (p: Promise<unknown>) => {
        busy++;
        void p
          .catch(() => undefined)
          .finally(() => {
            busy--;
            quietUntil = Date.now() + 1500;
          });
        p.then(
          (v) => sendResponse({ ok: true, ...(v as object) }),
          (e) => sendResponse({ ok: false, message: e instanceof Error ? e.message : String(e) })
        );
        return true;
      };
      switch (msg.type) {
        case 'mail-ping':
          sendResponse({ ok: true, url: location.href, login: needsLogin(document), folder: currentFolder(document) });
          return false;
        case 'mail-account':
          sendResponse({ ok: true, emails: accountEmails(document), login: needsLogin(document) });
          return false;
        case 'mail-folder':
          return done(openFolder(document, msg.folder === 'junk' ? 'junk' : 'inbox').then((shown) => ({ shown, login: needsLogin(document) })));
        case 'mail-list':
          return done(listMail(document));
        case 'mail-open':
          return done(openMail(document, msg.key ?? '', msg.stamp).then((mail) => ({ mail })));
      }
      return undefined;
    });
  }
});
