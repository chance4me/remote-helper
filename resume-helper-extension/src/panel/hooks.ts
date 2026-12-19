import type { AgentMessage } from '../bid/auto-agent';
import type { BidMessage } from '../bid/bid-runner';
import type { AutofillPanelMessage } from '../autofill/protocol';
import { useEffect, useRef, useState } from 'react';
import { AppError, isErrorCode } from 'resume-helper-shared';
import type { BatchProgress, PanelMessage, RunnerStatus } from '../common/messages';
import { DEFAULT_SETTINGS, getSettings, onSettingsChanged, saveSettings, type Settings } from '../common/settings';
import { downloadResumeDocx } from '../common/resume-files';

/** Send a message to the background; throws AppError on { ok: false }. */
export async function bg<T = Record<string, unknown>>(msg: PanelMessage | AutofillPanelMessage | BidMessage | AgentMessage): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as ({ ok: boolean; code?: string; message?: string } & T) | undefined;
  if (!res) throw new AppError('UNKNOWN', 'No answer from the extension background.');
  if (res.ok === false) throw new AppError(isErrorCode(res.code) ? res.code : 'UNKNOWN', res.message);
  return res;
}

/**
 * A finished resume as a file, made from its JSON (the server stores no files): the PDF is printed by Chrome in the
 * background and shown in a preview tab; the DOCX is built here and downloaded.
 */
export async function openResume(resumeId: string, kind: 'pdf' | 'docx'): Promise<void> {
  if (kind === 'pdf') await bg({ type: 'af-resume-pdf', resumeId });
  else await downloadResumeDocx(resumeId);
}

export function useSettings(): [Settings, (patch: Partial<Settings>) => Promise<void>, boolean] {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void getSettings().then((s) => {
      setSettings(s);
      setLoaded(true);
    });
    return onSettingsChanged(setSettings);
  }, []);
  const update = async (patch: Partial<Settings>) => {
    setSettings(await saveSettings(patch));
  };
  return [settings, update, loaded];
}

export function useInterval(fn: () => void, ms: number | null) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms === null) return;
    ref.current();
    const t = setInterval(() => ref.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function useRunnerStatus(ms = 1500): { status: RunnerStatus | null; batch: BatchProgress | null } {
  const [state, setState] = useState<{ status: RunnerStatus | null; batch: BatchProgress | null }>({ status: null, batch: null });
  useInterval(() => {
    bg<{ status: RunnerStatus; batch: BatchProgress | null }>({ type: 'runner-status' })
      .then((r) => setState({ status: r.status, batch: r.batch }))
      .catch(() => undefined);
  }, ms);
  return state;
}

export function timeAgo(value: string | number | null | undefined): string {
  if (!value) return '';
  const ms = Date.now() - new Date(value).getTime();
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h ago`;
  return new Date(value).toLocaleDateString();
}
