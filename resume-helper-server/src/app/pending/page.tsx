'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export default function PendingPage() {
  const [status, setStatus] = useState<string>('pending');

  useEffect(() => {
    const check = async () => {
      try {
        const me = await api<{ user: { status: string } }>('/me');
        setStatus(me.user.status);
        if (me.user.status === 'active') location.href = '/jobs';
      } catch {
        /* 401 redirects to /login */
      }
    };
    void check();
    const t = setInterval(check, 10_000);
    return () => clearInterval(t);
  }, []);

  async function logout() {
    await api('/auth/logout', { body: {} }).catch(() => {});
    location.href = '/login';
  }

  return (
    <div className="auth-page">
      <div className="auth-box">
        <h1>Waiting for approval</h1>
        {status === 'pending' && <p>Your account was created. An admin must approve it before you can use the dashboard and the extension. This page checks every 10 seconds.</p>}
        {status === 'rejected' && <div className="error">Your account request was rejected.</div>}
        {status === 'suspended' && <div className="error">Your account is suspended.</div>}
        <button onClick={logout}>Log out</button>
      </div>
    </div>
  );
}
