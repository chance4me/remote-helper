'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { Badge, ErrorBox, ProfileTag, downloadJson, toast, useMe } from '@/components/ui';
import { api, fmtDate, useApi } from '@/lib/api';

interface ProfileRow {
  id: string;
  name: string;
  email: string;
  color: string;
  status: string;
  hasPrompt: boolean;
  promptVersion: number;
  updatedAt: string;
}

export default function ProfilesPage() {
  const me = useMe();
  const isAdmin = me?.user.role === 'admin';
  const { data, error, reload } = useApi<{ profiles: ProfileRow[] }>('/profiles');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'create' | 'update'>('create');

  async function create() {
    setErr(null);
    try {
      const r = await api<{ profile: { id: string } }>('/profiles', { body: { name } });
      location.href = `/profiles/${r.profile.id}`;
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function importFiles(files: FileList | null) {
    if (!files?.length) return;
    setErr(null);
    setMsg(null);
    const lines: string[] = [];
    for (const file of Array.from(files)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        lines.push(`✗ ${file.name}: not a valid JSON file`);
        continue;
      }
      try {
        const r = await api<{ results: Array<{ name: string; ok: boolean; action?: string; answers?: number; error?: string }> }>('/profiles/import', {
          body: { file: parsed, mode }
        });
        for (const x of r.results) lines.push(x.ok ? `✓ ${x.name}: ${x.action}${x.answers ? `, ${x.answers} saved answer(s)` : ''}` : `✗ ${x.name}: ${x.error}`);
      } catch (e) {
        lines.push(`✗ ${file.name}: ${(e as Error).message}`);
      }
    }
    setMsg(lines.join('\n'));
    const failed = lines.filter((l) => l.startsWith('✗')).length;
    toast(failed ? (failed === lines.length ? 'error' : 'warn') : 'ok', failed ? `Import: ${failed} problem(s), see the list.` : `Imported ${lines.length} profile(s).`);
    void reload();
    if (fileInput.current) fileInput.current.value = '';
  }

  async function exportAll() {
    try {
      const file = await api<{ profiles: unknown[] }>('/profiles/export');
      downloadJson(`profiles-${new Date().toISOString().slice(0, 10)}.json`, file);
      toast('ok', `Exported ${file.profiles.length} profile(s).`);
    } catch (e) {
      toast('error', `Export failed: ${(e as Error).message}`);
    }
  }

  return (
    <div>
      <h1>Developer profiles</h1>
      {isAdmin && (
        <div className="card">
          <div className="row">
            <label className="field">
              New profile name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" />
            </label>
            <button className="primary" onClick={create} disabled={!name.trim()}>
              Create
            </button>
            <div className="grow" />
            <button onClick={exportAll} title="Download all profiles (fields, experience, prompt, saved answers) as one JSON file">
              Export all (JSON)
            </button>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <label className="field">
              Import profile JSON (made with Export)
              <input ref={fileInput} type="file" accept=".json,application/json" multiple onChange={(e) => importFiles(e.target.files)} />
            </label>
            <label className="field">
              If a profile with the same name exists
              <select value={mode} onChange={(e) => setMode(e.target.value as 'create' | 'update')}>
                <option value="create">Create a new profile anyway</option>
                <option value="update">Overwrite that profile</option>
              </select>
            </label>
          </div>
          <p className="small muted">The JSON file contains personal data (phone, address, EEO answers). Keep it private.</p>
          {msg && <pre className="ok">{msg}</pre>}
        </div>
      )}
      <ErrorBox error={error || err} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Status</th>
              <th>Prompt</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {(data?.profiles ?? []).map((p) => (
              <tr key={p.id}>
                <td>
                  <Link href={`/profiles/${p.id}`}>
                    <ProfileTag name={p.name} color={p.color} />
                  </Link>
                </td>
                <td>{p.email}</td>
                <td>
                  <Badge status={p.status === 'active' ? 'active' : 'cancelled'} label={p.status} />
                </td>
                <td>{p.hasPrompt ? `v${p.promptVersion}` : <span className="badge failed">missing</span>}</td>
                <td className="small">{fmtDate(p.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
