'use client';

import Link from 'next/link';
import { Badge, ErrorBox } from '@/components/ui';
import { healthLabel, healthProblem } from 'resume-helper-shared';
import { fmtDate, useApi } from '@/lib/api';

interface RunnerRow {
  id: string;
  name: string;
  state: string;
  deepseek: string;
  currentTaskId: string | null;
  lastError: string | null;
  lastSeenAt: string;
  online: boolean;
}

export default function RunnersPage() {
  const { data, error } = useApi<{ runners: RunnerRow[] }>('/runners', 5000);
  return (
    <div>
      <h1>Runners</h1>
      <p className="small muted">
        A runner is a Chrome browser with the extension that runs DeepSeek chat tasks. It is "offline" when it did not report for 60 seconds.
      </p>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Runner</th>
              <th>Online</th>
              <th>State</th>
              <th>DeepSeek</th>
              <th>Current task</th>
              <th>Last error</th>
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {(data?.runners ?? []).map((r) => (
              <tr key={r.id}>
                <td>
                  {r.name}
                  <div className="small muted">{r.id.slice(0, 8)}</div>
                </td>
                <td>
                  <Badge status={r.online ? 'online' : 'offline'} label={r.online ? 'online' : 'offline'} />
                </td>
                <td>{r.state}</td>
                <td title={healthProblem(r.deepseek) ?? undefined}>
                  {healthProblem(r.deepseek) ? <Badge status="failed" label={healthLabel(r.deepseek)} /> : healthLabel(r.deepseek)}
                </td>
                <td>{r.currentTaskId ? <Link href={`/tasks/${r.currentTaskId}`}>{r.currentTaskId.slice(0, 8)}</Link> : '—'}</td>
                <td className="small" style={{ maxWidth: 320 }}>
                  {r.lastError}
                </td>
                <td className="small">{fmtDate(r.lastSeenAt)}</td>
              </tr>
            ))}
            {!data?.runners.length && (
              <tr>
                <td colSpan={7} className="muted">
                  No runners yet. Log in to the extension to register one.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
