import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Don't launch a separate Chrome: you load the extension into your own Chrome
  // (where you are logged in to Jobright and DeepSeek).
  webExt: { disabled: true },
  // zod's source has comments Rollup can't use; the warning is harmless, so hide it.
  vite: () => ({
    build: {
      rollupOptions: {
        onwarn(warning, warn) {
          if (warning.code === 'INVALID_ANNOTATION') return;
          warn(warning);
        }
      }
    }
  }),
  manifest: {
    name: 'Resume Helper',
    description: 'Capture jobs from Jobright, generate tailored resumes with DeepSeek chat, autofill application forms.',
    version: '0.1.0',
    action: { default_title: 'Resume Helper' },
    icons: { 16: 'icon/16.png', 32: 'icon/32.png', 48: 'icon/48.png', 128: 'icon/128.png' },
    // webRequest: observe only (which requests of a job tab failed because the proxy dropped them), nothing is blocked
    permissions: ['sidePanel', 'storage', 'tabs', 'debugger', 'notifications', 'power', 'alarms', 'scripting', 'clipboardWrite', 'tabGroups', 'webRequest', 'webNavigation'],
    host_permissions: ['https://jobright.ai/*', 'https://chat.deepseek.com/*', 'http://*/*', 'https://*/*'],
    minimum_chrome_version: '116'
  }
});
