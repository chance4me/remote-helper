'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { APP_STATUS_LABELS, TASK_STATUS_LABELS } from 'resume-helper-shared';
import { useApi } from '@/lib/api';

export interface Me {
  user: { id: string; email: string; name: string; role: 'admin' | 'bidder'; status: string };
  profiles: Array<{ id: string; name: string; color: string; slug: string; hasPrompt: boolean; status: string }>;
}

export const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

const LABELS: Record<string, string> = { ...TASK_STATUS_LABELS, ...APP_STATUS_LABELS };

export function Badge({ status, label }: { status: string; label?: string }) {
  return <span className={`badge ${status}`}>{label ?? LABELS[status] ?? status}</span>;
}

export function ProfileTag({ name, color }: { name: string; color?: string | null }) {
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      <span className="dot" style={{ background: color ?? '#94a3b8' }} />
      {name}
    </span>
  );
}

/** Small message in the corner that disappears by itself ("Profile saved." / "Not saved: …"). */
export function toast(kind: 'ok' | 'error' | 'warn', text: string, ms = kind === 'error' ? 7000 : 3500): void {
  if (typeof document === 'undefined') return;
  let box = document.getElementById('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    document.body.appendChild(box);
  }
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.textContent = (kind === 'ok' ? '✓ ' : kind === 'error' ? '✗ ' : '! ') + text;
  t.onclick = () => t.remove();
  box.appendChild(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

/** Save data as a file in the browser's Downloads. */
export function downloadJson(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function ErrorBox({ error }: { error: string | null | undefined }) {
  return error ? <div className="error">{error}</div> : null;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {children}
    </label>
  );
}

export function FileLinks({ pdfFileId, docxFileId }: { pdfFileId?: string | null; docxFileId?: string | null }) {
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      {pdfFileId ? (
        <a href={`/api/files/${pdfFileId}`} target="_blank" rel="noreferrer">
          PDF
        </a>
      ) : (
        <span className="muted">PDF</span>
      )}
      {' · '}
      {docxFileId ? <a href={`/api/files/${docxFileId}?download=1`}>DOCX</a> : <span className="muted">DOCX</span>}
    </span>
  );
}

export type ProfileLite = Me['profiles'][number];

/**
 * Profiles as the server has them NOW (not the copy loaded at login), so a profile that was just
 * created or imported shows up everywhere without reloading the page.
 */
export function useProfiles(): ProfileLite[] {
  const me = useMe();
  const { data } = useApi<{ profiles: ProfileLite[] }>('/profiles');
  return data?.profiles ?? me?.profiles ?? [];
}

export function ProfileSelect({
  value,
  onChange,
  allowAll = false,
  allLabel = 'All profiles'
}: {
  value: string;
  onChange: (v: string) => void;
  allowAll?: boolean;
  allLabel?: string;
}) {
  const profiles = useProfiles();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {allowAll ? <option value="">{allLabel}</option> : <option value="">Choose a profile…</option>}
      {profiles.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
          {p.hasPrompt ? '' : ' (no prompt)'}
        </option>
      ))}
    </select>
  );
}
