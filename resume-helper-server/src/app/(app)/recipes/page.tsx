'use client';

import { useState } from 'react';
import { ErrorBox, useMe } from '@/components/ui';
import { api, fmtDate, useApi } from '@/lib/api';

interface Recipe {
  id: string;
  key: string;
  name: string;
  version: number;
  updatedAt: string;
  updatedBy: string | null;
  data: { add: unknown[]; fix: unknown[]; ignore: unknown[]; macros: unknown[] };
}

/** Train-mode corrections saved from the extension, shared by every bidder. */
export default function RecipesPage() {
  const me = useMe();
  const { data, error, reload } = useApi<{ recipes: Recipe[] }>('/recipes');
  const [err, setErr] = useState<string | null>(null);

  async function remove(r: Recipe) {
    if (!confirm(`Delete the recipe for ${r.key}? Autofill on that site goes back to the automatic reader.`)) return;
    try {
      await api(`/recipes/${r.id}`, { method: 'DELETE' });
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div>
      <h1>Autofill recipes</h1>
      <p className="small muted">
        Made in the extension: Apply tab → Train. A recipe fixes what the automatic form reader got wrong on one site (host) or on every site of a
        platform (Workday, Greenhouse…). Everyone uses them. Only an admin can delete.
      </p>
      <ErrorBox error={error ?? err} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>For</th>
              <th>Added fields</th>
              <th>Fixed</th>
              <th>Ignored</th>
              <th>Dropdowns</th>
              <th>Version</th>
              <th>Last change</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(data?.recipes ?? []).map((r) => (
              <tr key={r.id}>
                <td>
                  <b>{r.key.replace(/^(host|platform):/, '')}</b> <span className="small muted">{r.key.startsWith('platform:') ? 'platform' : 'site'}</span>
                </td>
                <td>{r.data.add.length}</td>
                <td>{r.data.fix.length}</td>
                <td>{r.data.ignore.length}</td>
                <td>{r.data.macros.length}</td>
                <td>v{r.version}</td>
                <td className="small">
                  {fmtDate(r.updatedAt)} {r.updatedBy ? `by ${r.updatedBy}` : ''}
                </td>
                <td>
                  {me?.user.role === 'admin' && (
                    <button className="small danger" onClick={() => remove(r)}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!data?.recipes.length && (
              <tr>
                <td colSpan={8} className="muted">
                  No recipes yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
