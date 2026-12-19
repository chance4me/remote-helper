'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { passwordKey } from 'resume-helper-shared/password';
import { api } from '@/lib/api';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // the password never leaves the browser: it is hashed with the account's salt (resume-helper-shared/password)
      const { salt } = await api<{ salt: string }>('/auth/salt', { body: { email } });
      const key = await passwordKey(password, salt);
      const r = await api<{ user: { status: string } }>('/auth/login', { body: { email, key } });
      location.href = r.user.status === 'active' ? '/jobs' : '/pending';
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-box" onSubmit={submit}>
        <h1>Resume Helper — Log in</h1>
        <label className="field">
          Email
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy}>
          {busy ? 'Logging in…' : 'Log in'}
        </button>
        <div className="small muted">
          No account? <Link href="/signup">Sign up</Link> — an admin must approve it.
        </div>
      </form>
    </div>
  );
}
