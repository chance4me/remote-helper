'use client';

import { useState } from 'react';
import { APP_STATUSES, APP_STATUS_LABELS } from 'resume-helper-shared';
import { ErrorBox, Field, ProfileSelect } from '@/components/ui';
import { localDay, localTz, qs, useApi } from '@/lib/api';

interface Stats {
  view: string;
  groupBy: string;
  buckets: Array<{ bucket: string; total: number; byStatus: Record<string, number> }>;
  totals: Record<string, number>;
  total: number;
  byProfile: Record<string, number>;
  byBidder: Record<string, number>;
}

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDay(d);
};

export default function StatsPage() {
  const [f, setF] = useState({ from: daysAgo(30), to: localDay(), groupBy: 'day', view: 'cohort', status: '', profileId: '' });
  const { data, error } = useApi<Stats>(`/stats${qs({ ...f, tz: localTz() })}`);
  const max = Math.max(1, ...(data?.buckets ?? []).map((b) => b.total));
  const shownStatuses = APP_STATUSES.filter((s) => data?.totals[s]);

  return (
    <div>
      <h1>Stats</h1>
      <div className="card">
        <div className="row">
          <Field label="From">
            <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
          </Field>
          <Field label="Group by">
            <select value={f.groupBy} onChange={(e) => setF({ ...f, groupBy: e.target.value })}>
              <option value="day">Day</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
            </select>
          </Field>
          <Field label="View">
            <select value={f.view} onChange={(e) => setF({ ...f, view: e.target.value })}>
              <option value="cohort">By applied date (current status)</option>
              <option value="activity">By status-change date (activity)</option>
            </select>
          </Field>
          <Field label="Status">
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">All</option>
              {APP_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {APP_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Profile">
            <ProfileSelect value={f.profileId} onChange={(v) => setF({ ...f, profileId: v })} allowAll />
          </Field>
        </div>
        <p className="small muted">
          {f.view === 'cohort'
            ? 'Counts applications by the day they were applied, grouped by their current status.'
            : 'Counts every status change by the day it happened (e.g. how many screenings this week).'}
        </p>
      </div>
      <ErrorBox error={error} />
      {data && (
        <>
          <div className="kpis">
            <div className="kpi">
              <div className="n">{data.total}</div>
              <div className="l">Total</div>
            </div>
            {shownStatuses.map((s) => (
              <div className="kpi" key={s}>
                <div className="n">{data.totals[s]}</div>
                <div className="l">{APP_STATUS_LABELS[s]}</div>
              </div>
            ))}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{data.groupBy === 'day' ? 'Day' : data.groupBy === 'week' ? 'Week of' : 'Month'}</th>
                  <th style={{ width: '30%' }}>Total</th>
                  {shownStatuses.map((s) => (
                    <th key={s}>{APP_STATUS_LABELS[s]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.buckets.map((b) => (
                  <tr key={b.bucket}>
                    <td>{data.groupBy === 'month' ? b.bucket.slice(0, 7) : b.bucket}</td>
                    <td>
                      <div className="row" style={{ alignItems: 'center' }}>
                        <div className="bar" style={{ width: `${(b.total / max) * 100}%` }} /> {b.total}
                      </div>
                    </td>
                    {shownStatuses.map((s) => (
                      <td key={s}>{b.byStatus[s] ?? ''}</td>
                    ))}
                  </tr>
                ))}
                {!data.buckets.length && (
                  <tr>
                    <td colSpan={2 + shownStatuses.length} className="muted">
                      No data in this range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="grid2" style={{ marginTop: 16 }}>
            <div className="card">
              <h3 style={{ marginTop: 0 }}>By profile</h3>
              {Object.entries(data.byProfile).map(([k, v]) => (
                <div key={k} className="row">
                  <span className="grow">{k}</span> <b>{v}</b>
                </div>
              ))}
            </div>
            <div className="card">
              <h3 style={{ marginTop: 0 }}>By bidder</h3>
              {Object.entries(data.byBidder).map(([k, v]) => (
                <div key={k} className="row">
                  <span className="grow">{k}</span> <b>{v}</b>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
