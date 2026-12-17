'use client';

import { ErrorBox } from '@/components/ui';
import { fmtDate, useApi } from '@/lib/api';

export default function AuditPage() {
  const { data, error } = useApi<{ entries: Array<{ id: number; action: string; entity: string; entityId: string | null; data: unknown; at: string; actor: string | null }> }>(
    '/admin/audit'
  );
  return (
    <div>
      <h1>Audit log</h1>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Item</th>
              <th>Data</th>
            </tr>
          </thead>
          <tbody>
            {(data?.entries ?? []).map((e) => (
              <tr key={e.id}>
                <td className="small">{fmtDate(e.at)}</td>
                <td className="small">{e.actor ?? '—'}</td>
                <td>{e.action}</td>
                <td className="small">
                  {e.entity} {e.entityId?.slice(0, 8)}
                </td>
                <td className="small muted">{e.data ? JSON.stringify(e.data) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
