'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { PROFILE_FIELDS, findPlaceholders } from 'resume-helper-shared';
import { ErrorBox, Field, downloadJson, toast, useMe } from '@/components/ui';
import { api, fmtDate, useApi } from '@/lib/api';

interface Profile {
  id: string;
  slug: string;
  name: string;
  email: string;
  color: string;
  status: 'active' | 'paused';
  fields: Record<string, string>;
  experience: Array<{ company: string; title: string; period: string }>;
  prompt: string;
  promptVersion: number;
  hasSitePassword?: boolean;
}

/** What most job sites ask of a password (Workday: 8+, upper, lower, number, symbol). */
function passwordProblems(pw: string): string[] {
  const out: string[] = [];
  if (pw.length < 8) out.push('at least 8 characters');
  if (!/[A-Z]/.test(pw)) out.push('an upper-case letter');
  if (!/[a-z]/.test(pw)) out.push('a lower-case letter');
  if (!/\d/.test(pw)) out.push('a number');
  if (!/[^A-Za-z0-9]/.test(pw)) out.push('a symbol (!@#…)');
  return out;
}

/** Job-site password (write-only) + the accounts Auto bid created with it. */
function SiteAccountCard({ profileId, email, hasPassword, readOnly, onSaved }: { profileId: string; email: string; hasPassword: boolean; readOnly: boolean; onSaved: (has: boolean) => void }) {
  const accounts = useApi<{ accounts: Array<{ host: string; status: 'created' | 'verified'; createdAt: string; lastUsedAt: string | null }> }>(
    `/apply/accounts?profileId=${profileId}`
  );
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const problems = pw ? passwordProblems(pw) : [];
  async function savePw(value: string) {
    try {
      const r = await api<{ profile: Profile }>(`/profiles/${profileId}`, { method: 'PATCH', body: { sitePassword: value } });
      setPw('');
      onSaved(!!r.profile.hasSitePassword);
      toast('ok', value ? 'Job-site password saved (encrypted).' : 'Job-site password removed.');
    } catch (e) {
      toast('error', `Not saved: ${(e as Error).message}`);
    }
  }
  async function forget(host: string) {
    if (!confirm(`Forget the account on ${host}? (The account on the site itself is not deleted.)`)) return;
    try {
      await api(`/apply/account?profileId=${profileId}&host=${encodeURIComponent(host)}`, { method: 'DELETE' });
      void accounts.reload();
    } catch (e) {
      toast('error', (e as Error).message);
    }
  }
  const rows = accounts.data?.accounts ?? [];
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Job-site account (Auto bid)</h3>
      <p className="small muted">
        Auto bid signs up / signs in on job sites (Workday…) with <b>{email || 'the profile email'}</b> and this password. It is stored encrypted, never shown
        again, never sent to DeepSeek. Verification emails are read from this email&apos;s Outlook inbox open in Chrome.
      </p>
      {!readOnly && (
        <div className="grid2">
          <Field label={`Job-site password ${hasPassword ? '(set ✓ — type a new one to change it)' : '(not set)'}`}>
            <input type={show ? 'text' : 'password'} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label className="small">
              <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> show
            </label>
            <button type="button" className="primary" disabled={!pw || pw.length < 8} onClick={() => void savePw(pw)}>
              Save password
            </button>
            {hasPassword && (
              <button type="button" className="danger" onClick={() => confirm('Remove the job-site password?') && void savePw('')}>
                Remove
              </button>
            )}
          </div>
        </div>
      )}
      {problems.length > 0 && <div className="warn small">Many sites (Workday) will refuse it. Add: {problems.join(', ')}.</div>}
      <h4>Accounts created / used ({rows.length})</h4>
      {rows.length === 0 ? (
        <p className="small muted">None yet.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Site</th>
                <th>Status</th>
                <th>Created</th>
                <th>Last used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.host}>
                  <td>{a.host}</td>
                  <td>{a.status === 'verified' ? 'Verified ✓' : 'Created (email not confirmed yet)'}</td>
                  <td className="small">{fmtDate(a.createdAt)}</td>
                  <td className="small">{a.lastUsedAt ? fmtDate(a.lastUsedAt) : '—'}</td>
                  <td>
                    <button type="button" className="small danger" onClick={() => void forget(a.host)}>
                      Forget
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SavedAnswers({ profileId }: { profileId: string }) {
  const { data, error, reload } = useApi<{ memory: Array<{ id: string; question: string; kind: string; answer: string; uses: number; updatedAt: string }> }>(
    `/apply/memory?profileId=${profileId}`
  );
  const [err, setErr] = useState<string | null>(null);
  async function remove(id: string) {
    try {
      await api(`/apply/memory/${id}?profileId=${profileId}`, { method: 'DELETE' });
      void reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  const rows = data?.memory ?? [];
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Saved application answers ({rows.length})</h3>
      <p className="small muted">
        Learned by the extension autofill when you insert or edit an answer (Done button). Reused on other sites for the same question. Job-specific
        questions ("Why this company?") are never saved. Delete a wrong one and it is asked again next time.
      </p>
      <ErrorBox error={error ?? err} />
      {rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Question</th>
                <th>Answer</th>
                <th>Used</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td>{m.question}</td>
                  <td>{m.answer}</td>
                  <td>{m.uses}×</td>
                  <td className="small">{fmtDate(m.updatedAt)}</td>
                  <td>
                    <button type="button" className="small danger" onClick={() => remove(m.id)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function ProfileEditPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const readOnly = me?.user.role !== 'admin';
  const { data, error, setData } = useApi<{ profile: Profile }>(`/profiles/${id}`);
  const versions = useApi<{ versions: Array<{ version: number; body: string; createdAt: string; createdBy: string | null }> }>(`/profiles/${id}/prompt-versions`);
  const [p, setP] = useState<Profile | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [sample, setSample] = useState({ title: 'Senior Program Analyst', company: 'Sample Company', description: 'Paste a real job description here to preview the full prompt.' });
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (data?.profile) setP(structuredClone(data.profile));
  }, [data]);

  const groups = useMemo(() => {
    const g = new Map<string, typeof PROFILE_FIELDS>();
    for (const f of PROFILE_FIELDS) g.set(f.group, [...(g.get(f.group) ?? []), f]);
    return [...g.entries()];
  }, []);

  if (!p) return <div>{error ? <ErrorBox error={error} /> : <p className="muted">Loading…</p>}</div>;
  const setField = (k: string, v: string) => setP({ ...p, fields: { ...p.fields, [k]: v } });
  const placeholders = findPlaceholders(p.prompt);

  async function save() {
    setErr(null);
    setMsg(null);
    try {
      const r = await api<{ profile: Profile }>(`/profiles/${id}`, {
        method: 'PATCH',
        body: {
          name: p!.name,
          email: p!.email,
          color: p!.color,
          status: p!.status,
          fields: p!.fields,
          experience: p!.experience.filter((e) => e.company.trim() && e.title.trim()),
          prompt: p!.prompt
        }
      });
      setData(r);
      void versions.reload();
      toast('ok', `Profile "${r.profile.name}" saved.`);
    } catch (e) {
      toast('error', `Not saved: ${(e as Error).message}`);
    }
  }

  async function exportProfile() {
    try {
      const file = await api<unknown>(`/profiles/export?ids=${id}`);
      downloadJson(`${p!.slug || 'profile'}.json`, file);
      toast('ok', 'Profile exported (JSON file in Downloads).');
    } catch (e) {
      toast('error', `Export failed: ${(e as Error).message}`);
    }
  }

  async function doPreview() {
    setErr(null);
    try {
      const r = await api<{ text: string }>(`/profiles/${id}/prompt-preview`, { body: { ...sample, prompt: p!.prompt } });
      setPreview(r.text);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function restore(version: number) {
    if (!confirm(`Restore prompt version ${version}? (It is saved as a new version.)`)) return;
    try {
      const r = await api<{ profile: Profile }>(`/profiles/${id}/prompt-versions/${version}/restore`, { body: {} });
      setData(r);
      void versions.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function remove() {
    if (!confirm(`Delete profile "${p!.name}"? Resumes and applications are kept.`)) return;
    await api(`/profiles/${id}`, { method: 'DELETE' });
    location.href = '/profiles';
  }

  return (
    <div>
      <p className="small">
        <Link href="/profiles">← Profiles</Link>
      </p>
      <h1>{p.name}</h1>
      {readOnly && <div className="warn">Only an admin can change profiles.</div>}
      <ErrorBox error={err} />
      {msg && <div className="ok">{msg}</div>}

      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="card">
          <div className="grid2">
            <Field label="Full name (used on the resume) *">
              <input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
            </Field>
            <Field label="Email (used on the resume)">
              <input value={p.email} onChange={(e) => setP({ ...p, email: e.target.value })} />
            </Field>
            <Field label="Color">
              <input type="color" value={p.color} onChange={(e) => setP({ ...p, color: e.target.value })} />
            </Field>
            <Field label="Status">
              <select value={p.status} onChange={(e) => setP({ ...p, status: e.target.value as Profile['status'] })}>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            </Field>
          </div>
          <p className="small muted">The resume contact line uses: phone, email and "Location shown on resume" (or City, State).</p>
        </div>
      </fieldset>

      <SiteAccountCard
        profileId={id}
        email={p.email}
        hasPassword={!!p.hasSitePassword}
        readOnly={readOnly}
        onSaved={(has) => {
          setP({ ...p, hasSitePassword: has });
          if (data) setData({ profile: { ...data.profile, hasSitePassword: has } });
        }}
      />

      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Prompt (sent to DeepSeek) — version {p.promptVersion}</h3>
          <p className="small muted">
            Use {'{{JOB_TITLE}}'}, {'{{COMPANY}}'}, {'{{JOB_DESCRIPTION}}'}, {'{{JOB_URL}}'} anywhere. If none are used, the job is added at the end.
            {placeholders.length ? ` Found: ${placeholders.join(', ')}.` : ' No placeholders found: the job block will be appended.'}
          </p>
          <textarea className="big" value={p.prompt} onChange={(e) => setP({ ...p, prompt: e.target.value })} placeholder="Paste your prompt here." />
          <details style={{ marginTop: 10 }}>
            <summary>Preview the joined prompt with a sample job</summary>
            <div className="grid2" style={{ marginTop: 8 }}>
              <Field label="Sample title">
                <input value={sample.title} onChange={(e) => setSample({ ...sample, title: e.target.value })} />
              </Field>
              <Field label="Sample company">
                <input value={sample.company} onChange={(e) => setSample({ ...sample, company: e.target.value })} />
              </Field>
            </div>
            <Field label="Sample description">
              <textarea value={sample.description} onChange={(e) => setSample({ ...sample, description: e.target.value })} />
            </Field>
            <button type="button" style={{ marginTop: 8 }} onClick={doPreview}>
              Preview
            </button>
            {preview && <pre>{preview}</pre>}
          </details>
          <details style={{ marginTop: 10 }}>
            <summary>Prompt versions ({versions.data?.versions.length ?? 0})</summary>
            <ul className="timeline">
              {(versions.data?.versions ?? [])
                .slice()
                .reverse()
                .map((v) => (
                  <li key={v.version}>
                    <span className="when">{fmtDate(v.createdAt)}</span> v{v.version} by {v.createdBy ?? '?'} · {v.body.length} chars{' '}
                    {v.version !== p.promptVersion && (
                      <button type="button" className="small" onClick={() => restore(v.version)}>
                        Restore
                      </button>
                    )}
                  </li>
                ))}
            </ul>
          </details>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Real experience (fact check)</h3>
          <p className="small muted">
            Optional. If filled, every generated resume must use exactly these employers, titles and periods; otherwise it is retried and then marked "needs review".
          </p>
          {p.experience.map((e, i) => (
            <div className="row" key={i} style={{ marginBottom: 6 }}>
              <input placeholder="Company" value={e.company} onChange={(ev) => setP({ ...p, experience: p.experience.map((x, j) => (j === i ? { ...x, company: ev.target.value } : x)) })} />
              <input placeholder="Title" value={e.title} onChange={(ev) => setP({ ...p, experience: p.experience.map((x, j) => (j === i ? { ...x, title: ev.target.value } : x)) })} />
              <input placeholder="Jun 2023 - Aug 2026" value={e.period} onChange={(ev) => setP({ ...p, experience: p.experience.map((x, j) => (j === i ? { ...x, period: ev.target.value } : x)) })} />
              <button type="button" className="small danger" onClick={() => setP({ ...p, experience: p.experience.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="small" onClick={() => setP({ ...p, experience: [...p.experience, { company: '', title: '', period: '' }] })}>
            Add a job
          </button>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Applicant fields (used by autofill)</h3>
          <p className="small muted">
            Autofill sends these to the DeepSeek apply chat with each form's options, so DeepSeek picks the matching option (for example "Man" →
            "Male"). Empty voluntary (EEO) answers → "decline". SSN and date of birth are never stored. Phone, address and EEO answers are encrypted.
          </p>
          {groups.map(([group, fields]) => (
            <div key={group}>
              <h3>{group}</h3>
              <div className="grid2">
                {fields.map((f) => (
                  <Field key={f.key} label={f.label}>
                    {f.kind === 'select' ? (
                      <select value={p.fields[f.key] ?? ''} onChange={(e) => setField(f.key, e.target.value)}>
                        {f.options!.map((o) => (
                          <option key={o} value={o}>
                            {o || '—'}
                          </option>
                        ))}
                      </select>
                    ) : f.kind === 'textarea' ? (
                      <textarea value={p.fields[f.key] ?? ''} onChange={(e) => setField(f.key, e.target.value)} />
                    ) : (
                      <input value={p.fields[f.key] ?? ''} onChange={(e) => setField(f.key, e.target.value)} />
                    )}
                  </Field>
                ))}
              </div>
            </div>
          ))}
        </div>

        <SavedAnswers profileId={id} />

        {!readOnly && (
          <div className="row">
            <button type="button" className="primary" onClick={save}>
              Save profile
            </button>
            <button type="button" onClick={exportProfile} title="Download this profile (fields, experience, prompt, saved answers) as a JSON file">
              Export JSON
            </button>
            <div className="grow" />
            <button type="button" className="danger" onClick={remove}>
              Delete profile
            </button>
          </div>
        )}
      </fieldset>
    </div>
  );
}
