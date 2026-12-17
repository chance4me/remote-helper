import { useState } from 'react';
import { toErrorInfo } from 'resume-helper-shared';
import { apiCall } from '../common/api';
import type { Settings } from '../common/settings';

export function SettingsTab({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void> }) {
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function test() {
    setMsg(null);
    try {
      await update({ serverUrl });
      await apiCall('/health', { token: null, timeoutMs: 8000 });
      setMsg({ kind: 'ok', text: 'The server answers.' });
    } catch (e) {
      setMsg({ kind: 'error', text: toErrorInfo(e).message });
    }
  }

  async function logout() {
    await apiCall('/auth/logout', { body: {} }).catch(() => undefined);
    await update({ token: null, user: null });
  }

  return (
    <>
      <div className="card">
        <label className="field">
          Server URL
          <input value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
        </label>
        <div className="row">
          <button onClick={test}>Save & test</button>
          <button onClick={() => void chrome.tabs.create({ url: settings.serverUrl })}>Open dashboard</button>
        </div>
        {msg && <div className={msg.kind}>{msg.text}</div>}
      </div>
      <div className="card">
        <label className="row">
          <input type="checkbox" style={{ width: 'auto' }} checked={settings.thinking} onChange={(e) => void update({ thinking: e.target.checked })} />
          Use DeepSeek "DeepThink" (slower; off is recommended)
        </label>
      </div>
      <div className="card">
        <div className="small">
          Logged in as <b>{settings.user?.email}</b> ({settings.user?.role})
        </div>
        <button className="danger" onClick={logout}>
          Log out
        </button>
      </div>
    </>
  );
}
