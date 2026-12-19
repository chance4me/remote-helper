'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { newPasswordSalt, passwordKey, passwordRule } from 'resume-helper-shared/password';
import { api } from '@/lib/api';

export default function SignupPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // checked and hashed here: the server never sees the password (resume-helper-shared/password)
      const rule = passwordRule.safeParse(password);
      if (!rule.success) throw new Error(rule.error.issues[0]?.message ?? 'Invalid password.');
      const salt = newPasswordSalt();
      await api('/auth/signup', { body: { name, email, salt, key: await passwordKey(password, salt) } });
      location.href = '/pending';
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-box" onSubmit={submit}>
        <h1>Create an account</h1>
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </label>
        <label className="field">
          Email
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password (at least 10 characters)
          <input type="password" autoComplete="new-password" minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy}>
          {busy ? 'Creating…' : 'Sign up'}
        </button>
        <div className="small muted">
          Already have an account? <Link href="/login">Log in</Link>
        </div>
      </form>
    </div>
  );
}
