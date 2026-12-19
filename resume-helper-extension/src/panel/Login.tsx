import { useState, type FormEvent } from 'react';
import { toErrorInfo } from 'resume-helper-shared';
import { passwordKey } from 'resume-helper-shared/password';
import { apiCall } from '../common/api';
import { DEFAULT_SERVER_URL, type SessionUser, type Settings } from '../common/settings';

export function Login({ settings, update, onLoggedIn }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void>; onLoggedIn: () => void }) {
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [email, setEmail] = useState(settings.user?.email ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await update({ serverUrl });
      // the password never leaves the browser: it is hashed with the account's salt (resume-helper-shared/password)
      const { salt } = await apiCall<{ salt: string }>('/auth/salt', { body: { email }, token: null });
      const key = await passwordKey(password, salt);
      const r = await apiCall<{ token: string; user: SessionUser }>('/auth/login', {
        body: { email, key, device: true, deviceName: `Chrome extension (${navigator.platform || 'PC'})` },
        token: null
      });
      await update({ token: r.token, user: { id: r.user.id, email: r.user.email, name: r.user.name, role: r.user.role } });
      onLoggedIn();
    } catch (err) {
      setError(toErrorInfo(err).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="center" onSubmit={submit}>
      <h2 style={{ margin: 0 }}>Resume Helper</h2>
      <p className="muted small" style={{ margin: 0 }}>
        Log in with your dashboard account. New accounts must be approved by the admin first.
      </p>
      <label className="field">
        Server URL
        <input value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder={DEFAULT_SERVER_URL} />
      </label>
      <label className="field">
        Email
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </label>
      <label className="field">
        Password
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="primary" disabled={busy}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
      <button type="button" onClick={() => void chrome.tabs.create({ url: `${serverUrl.replace(/\/+$/, '')}/signup` })}>
        Create an account (opens the dashboard)
      </button>
    </form>
  );
}
