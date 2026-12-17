import { defineContentScript } from 'wxt/utils/define-content-script';
import { startAutofill } from '../src/autofill/content';

/**
 * Autofill page script. Not in the manifest: the background injects it (all frames) only into
 * tabs linked to a Todo job or when you press "Autofill here" — never into every website.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  registration: 'runtime',
  allFrames: true,
  main() {
    startAutofill();
  }
});
