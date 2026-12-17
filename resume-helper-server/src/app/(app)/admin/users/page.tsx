'use client';

import { useState } from 'react';
import { Badge, ErrorBox, useMe, useProfiles } from '@/components/ui';
import { api, fmtDate, qs, useApi } from '@/lib/api';

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'bidder';
  status: string;
  createdAt: string;
  lastLoginAt: string | null;
  profileIds: string[];
}

const TABS = ['pending', 'active', 'suspended', 'rejected', ''];

export default function UsersPage() {
  const me = useMe();
  const [tab, setTab] = useState('pending');
  const { data, error, reload } = useApi<{ users: UserRow[] }>(`/admin/users${qs({ status: tab })}`);
  const [err, setErr] = useState<string | null>(null);
  const [roles, setRoles] = useState<Record<string, 'admin' | 'bidder'>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  async function act(id: string, action: string, body: unknown = {}) {
    setErr(null);
    try {
      await api(`/admin/users/${id}/${action}`, { body });
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function saveProfiles(id: string) {
    setErr(null);
    try {
      await api(`/admin/users/${id}/profiles`, { method: 'PUT', body: { profileIds: [...picked] } });
      setEditing(null);
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  const profiles = useProfiles();
  return (
    <div>
      <h1>Users</h1>
      <div className="tabs">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t || 'all'}
          </button>
        ))}
      </div>
      <ErrorBox error={error || err} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>User</th>
              <th>Status</th>
              <th>Role</th>
              <th>Profiles</th>
              <th>Signed up / last login</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {(data?.users ?? []).map((u) => (
              <tr key={u.id}>
                <td>
                  {u.name}
                  <div className="small muted">{u.email}</div>
                </td>
                <td>
                  <Badge status={u.status} label={u.status} />
                </td>
                <td>
                  {u.status === 'pending' ? (
                    <select value={roles[u.id] ?? 'bidder'} onChange={(e) => setRoles({ ...roles, [u.id]: e.target.value as 'admin' | 'bidder' })}>
                      <option value="bidder">bidder</option>
                      <option value="admin">admin</option>
                    </select>
                  ) : (
                    u.role
                  )}
                </td>
                <td className="small" style={{ maxWidth: 280 }}>
                  {editing === u.id ? (
                    <div>
                      {profiles.map((p) => (
                        <label key={p.id} style={{ display: 'block' }}>
                          <input
                            type="checkbox"
                            checked={picked.has(p.id)}
                            onChange={(e) => {
                              const n = new Set(picked);
                              if (e.target.checked) n.add(p.id);
                              else n.delete(p.id);
                              setPicked(n);
                            }}
                          />{' '}
                          {p.name}
                        </label>
                      ))}
                      <button className="small primary" onClick={() => saveProfiles(u.id)}>
                        Save
                      </button>{' '}
                      <button className="small" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      {u.role === 'admin' ? <span className="muted">all (admin)</span> : u.profileIds.map((id) => profiles.find((p) => p.id === id)?.name ?? '?').join(', ') || <span className="muted">none</span>}{' '}
                      {u.role !== 'admin' && (
                        <button
                          className="small"
                          onClick={() => {
                            setEditing(u.id);
                            setPicked(new Set(u.profileIds));
                          }}
                        >
                          Edit
                        </button>
                      )}
                    </>
                  )}
                </td>
                <td className="small">
                  {fmtDate(u.createdAt)}
                  <div className="muted">{fmtDate(u.lastLoginAt)}</div>
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {u.status === 'pending' && (
                    <>
                      <button className="small primary" onClick={() => act(u.id, 'approve', { role: roles[u.id] ?? 'bidder' })}>
                        Approve
                      </button>{' '}
                      <button className="small danger" onClick={() => act(u.id, 'reject')}>
                        Reject
                      </button>
                    </>
                  )}
                  {u.status === 'active' && u.id !== me?.user.id && (
                    <button className="small danger" onClick={() => confirm(`Suspend ${u.email}? They are logged out everywhere.`) && act(u.id, 'suspend')}>
                      Suspend
                    </button>
                  )}
                  {(u.status === 'suspended' || u.status === 'rejected') && (
                    <button className="small" onClick={() => act(u.id, 'activate')}>
                      Activate
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!data?.users.length && (
              <tr>
                <td colSpan={6} className="muted">
                  No users here.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
