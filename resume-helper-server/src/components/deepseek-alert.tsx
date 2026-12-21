'use client';

/**
 * "DeepSeek is broken" alert on every dashboard page: a red bar, and for a NEW problem a desktop pop-up and a sound.
 * The extensions report their DeepSeek health (logged out, captcha, usage limit, 2 failures in a row);
 * the dashboard asks the server every 30 seconds. An offline computer alone is no alert.
 * Which problems were already announced is kept in localStorage, so a second dashboard tab or a page change
 * does not announce them again; a problem that ends and comes back is announced again.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApi } from '@/lib/api';

interface DeepseekAlertRow {
  id: string;
  problem: string;
  message: string;
  at: string;
}

const SEEN_KEY = 'deepseekAlertsSeen';
const POLL_MS = 30_000;

type Permission = NotificationPermission | 'unsupported';

function readSeen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

let audio: AudioContext | null = null;

/** Two short beeps (the browser allows sound after the user clicked on the page once). */
function beep() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const start = audio.currentTime;
    [0, 0.3].forEach((offset, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.frequency.value = i ? 660 : 880;
      gain.gain.setValueAtTime(0.25, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, start + offset + 0.25);
      osc.connect(gain).connect(audio!.destination);
      osc.start(start + offset);
      osc.stop(start + offset + 0.25);
    });
  } catch {
    // no sound possible: the pop-up and the red bar remain
  }
}

/** Counts of each problem text, for one line per kind of problem. */
function summary(alerts: DeepseekAlertRow[]): Array<{ message: string; count: number }> {
  const map = new Map<string, number>();
  for (const a of alerts) map.set(a.message, (map.get(a.message) ?? 0) + 1);
  return [...map].map(([message, count]) => ({ message, count }));
}

function popUp(fresh: DeepseekAlertRow[]) {
  beep();
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const n = new Notification(`DeepSeek is broken on ${fresh.length} computer${fresh.length > 1 ? 's' : ''}`, {
    body: summary(fresh)
      .map((s) => (s.count > 1 ? `${s.count}× ${s.message}` : s.message))
      .join('\n'),
    tag: 'deepseek-alert',
    requireInteraction: true
  });
  n.onclick = () => {
    window.focus();
    n.close();
  };
}

export function DeepseekAlert() {
  const { data } = useApi<{ alerts: DeepseekAlertRow[] }>('/runner/alerts', POLL_MS);
  const [permission, setPermission] = useState<Permission>('default');

  useEffect(() => {
    setPermission(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  }, []);

  useEffect(() => {
    if (!data) return;
    const seen = readSeen();
    const fresh = data.alerts.filter((a) => !seen.includes(a.id));
    localStorage.setItem(SEEN_KEY, JSON.stringify(data.alerts.map((a) => a.id)));
    if (fresh.length) popUp(fresh);
  }, [data]);

  async function turnOn() {
    beep(); // also allows sound later (a click on the page)
    if (typeof Notification === 'undefined') return;
    setPermission(await Notification.requestPermission());
  }

  const alerts = data?.alerts ?? [];
  return (
    <>
      {alerts.length > 0 && (
        <div className="deepseek-alert" role="alert">
          <strong>
            ⚠ DeepSeek is broken on {alerts.length} computer{alerts.length > 1 ? 's' : ''}
          </strong>
          <ul>
            {summary(alerts).map((s) => (
              <li key={s.message}>
                {s.count > 1 ? `${s.count}× ` : ''}
                {s.message}
              </li>
            ))}
          </ul>
          <div className="small">
            Check the DeepSeek window on each computer. The alert ends by itself when DeepSeek answers again. <Link href="/runners">Runners</Link>
          </div>
        </div>
      )}
      {permission === 'default' && (
        <div className="deepseek-alert-setup small">
          Get a pop-up and a sound when a computer&apos;s DeepSeek breaks:{' '}
          <button className="small" onClick={turnOn}>
            Turn on DeepSeek alerts
          </button>
        </div>
      )}
      {permission === 'denied' && (
        <div className="deepseek-alert-setup small">
          DeepSeek alert pop-ups are blocked: allow notifications for this site (the icon left of the address bar → Site settings → Notifications → Allow), then reload.
        </div>
      )}
      {permission === 'unsupported' && (
        <div className="deepseek-alert-setup small">
          This browser cannot show DeepSeek alert pop-ups here (they need https or localhost). The red bar and the sound still work.
        </div>
      )}
    </>
  );
}
