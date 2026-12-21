'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { DeepseekAlert } from '@/components/deepseek-alert';
import { MeContext, type Me } from '@/components/ui';
import { api } from '@/lib/api';

const LINKS: Array<{ href: string; label: string; admin?: boolean }> = [
  { href: '/jobs', label: 'Jobs' },
  { href: '/tasks', label: 'Tasks' },
  { href: '/resumes', label: 'Resumes' },
  { href: '/applications', label: 'Applications' },
  { href: '/stats', label: 'Stats' },
  { href: '/runners', label: 'Runners' },
  { href: '/profiles', label: 'Profiles' },
  { href: '/recipes', label: 'Autofill recipes' },
  { href: '/autobid-sites', label: 'Auto agent' },
  { href: '/admin/users', label: 'Users', admin: true }
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    api<Me>('/me')
      .then((m) => {
        if (m.user.status !== 'active') location.href = '/pending';
        else setMe(m);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  async function logout() {
    await api('/auth/logout', { body: {} }).catch(() => {});
    location.href = '/login';
  }

  if (error) return <div className="main"><div className="error">{error}</div></div>;
  if (!me) return <div className="main muted">Loading…</div>;

  return (
    <MeContext.Provider value={me}>
      <div className="shell">
        <nav className="nav">
          <div className="brand">Resume Helper</div>
          {LINKS.filter((l) => !l.admin || me.user.role === 'admin').map((l) => (
            <Link key={l.href} href={l.href} className={pathname === l.href || pathname.startsWith(`${l.href}/`) ? 'active' : ''}>
              {l.label}
            </Link>
          ))}
          <div className="spacer" />
          <div className="me">
            {me.user.email}
            <br />
            {me.user.role}
          </div>
          <button className="small" onClick={logout}>
            Log out
          </button>
        </nav>
        <main className="main">
          <DeepseekAlert />
          {children}
        </main>
      </div>
    </MeContext.Provider>
  );
}
