import { useEffect, useState } from 'react';
import { RESUME_FORMAT_LABELS, RESUME_FORMATS, toErrorInfo, toResumeFormat } from 'resume-helper-shared';
import { apiCall } from '../../src/common/api';
import { bg, useRunnerStatus, useSettings } from '../../src/panel/hooks';
import { ApplyTab } from '../../src/panel/ApplyTab';
import { BidStatus } from '../../src/panel/BidStatus';
import { BidTab } from '../../src/panel/BidTab';
import { GenerateTab } from '../../src/panel/GenerateTab';
import { JobsTab } from '../../src/panel/JobsTab';
import { Login } from '../../src/panel/Login';
import { RunnerTab } from '../../src/panel/RunnerTab';
import { SettingsTab } from '../../src/panel/SettingsTab';
import { TodoTab } from '../../src/panel/TodoTab';

export interface ProfileLite {
  id: string;
  name: string;
  color: string;
  hasPrompt: boolean;
  status: string;
}

const TABS = ['Jobs', 'Generate', 'Todo', 'Apply', 'Bid', 'Runner', 'Settings'] as const;
type Tab = (typeof TABS)[number];

export function App() {
  const [settings, update, loaded] = useSettings();
  const [tab, setTab] = useState<Tab>('Jobs');
  const [profiles, setProfiles] = useState<ProfileLite[]>([]);
  const [profileError, setProfileError] = useState<string | null>(null);
  const { status, batch } = useRunnerStatus();

  const loadProfiles = async () => {
    try {
      const r = await apiCall<{ profiles: ProfileLite[] }>('/profiles');
      setProfiles(r.profiles);
      setProfileError(null);
      if (!r.profiles.find((p) => p.id === settings.profileId) && r.profiles[0]) await update({ profileId: r.profiles[0].id });
    } catch (e) {
      setProfileError(toErrorInfo(e).message);
    }
  };

  useEffect(() => {
    if (settings.token) void loadProfiles();
  }, [settings.token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!loaded) return <div className="center muted">Loading…</div>;
  if (!settings.token) return <Login settings={settings} update={update} onLoggedIn={() => void bg({ type: 'runner-register' })} />;

  const profile = profiles.find((p) => p.id === settings.profileId) ?? null;
  return (
    <>
      <div className="topbar">
      <header>
        <span className={`dot ${status?.phase ?? 'idle'}`} title={`Runner: ${status?.phase ?? '…'}`} />
        <span className="title">Resume Helper</span>
        <select value={settings.profileId ?? ''} onChange={(e) => void update({ profileId: e.target.value || null })} title="Developer profile">
          {!profiles.length && <option value="">No profiles assigned</option>}
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.hasPrompt ? '' : ' (no prompt!)'}
            </option>
          ))}
        </select>
        <select
          className="format"
          value={toResumeFormat(settings.resumeFormat)}
          onChange={(e) => void update({ resumeFormat: toResumeFormat(e.target.value) })}
          title="Resume format: the look of the resume PDF and DOCX made on this computer"
        >
          {RESUME_FORMATS.map((f) => (
            <option key={f} value={f}>
              {RESUME_FORMAT_LABELS[f]}
            </option>
          ))}
        </select>
        <button className="small" onClick={() => void loadProfiles()} title="Reload profiles">
          ↻
        </button>
      </header>
      <BidStatus onOpen={() => setTab('Bid')} />
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'Settings' ? '⚙' : t}
            {t === 'Runner' && status?.phase === 'waiting_human' ? ' ⚠' : ''}
          </button>
        ))}
      </nav>
      </div>
      <main>
        {profileError && <div className="error">{profileError}</div>}
        {status?.phase === 'waiting_human' && (
          <div className="warn">
            DeepSeek needs you: {status.deepseek === 'captcha' ? 'solve the check' : 'log in'} in the DeepSeek window.{' '}
            <button className="small" onClick={() => void bg({ type: 'runner-show-window' })}>
              Show
            </button>
          </div>
        )}
        {tab === 'Jobs' && <JobsTab profile={profile} progress={batch} settings={settings} update={update} />}
        {tab === 'Generate' && <GenerateTab profile={profile} runner={status} batch={batch} />}
        {tab === 'Todo' && <TodoTab onAutoBid={() => setTab('Bid')} />}
        {tab === 'Apply' && <ApplyTab settings={settings} update={update} />}
        {tab === 'Bid' && <BidTab settings={settings} update={update} />}
        {tab === 'Runner' && <RunnerTab status={status} />}
        {tab === 'Settings' && <SettingsTab settings={settings} update={update} />}
      </main>
    </>
  );
}
