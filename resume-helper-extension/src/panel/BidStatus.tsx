import { useState } from 'react';
import { statusLine, type BidRun } from '../bid/plan';
import { bg, useInterval } from './hooks';

/**
 * One line at the top of the side panel, on every tab: what Auto bid is doing right now
 * ("Auto bid 3/10 · Senior Engineer at Acme · Auto fill · 0:41"), with Pause / Resume / Stop.
 * Click the text to see the job's tab and the Bid tab.
 */
export function BidStatus({ onOpen }: { onOpen: () => void }) {
  const [run, setRun] = useState<BidRun | null>(null);
  const [, setNow] = useState(0);
  useInterval(() => {
    bg<{ run: BidRun | null }>({ type: 'bid-state' })
      .then((r) => setRun(r.run))
      .catch(() => undefined);
    setNow(Date.now());
  }, 2000);

  const line = statusLine(run, Date.now());
  if (!run || !line) return null;
  const go = () => {
    onOpen();
    if (line.jobId) void bg({ type: 'bid-focus', jobId: line.jobId }).catch(() => undefined);
  };
  const act = (type: 'bid-pause' | 'bid-resume' | 'bid-stop') => void bg({ type }).then(() => bg<{ run: BidRun | null }>({ type: 'bid-state' }).then((r) => setRun(r.run))).catch(() => undefined);
  return (
    <div className={`bid-status ${line.tone}`}>
      <span className="grow" onClick={go} title={line.jobId ? 'Show this job (its tab and the Bid tab)' : 'Open the Bid tab'}>
        {line.tone === 'run' ? '▶ ' : line.tone === 'problem' ? '⚠ ' : line.tone === 'done' ? '✔ ' : '⏸ '}
        {line.text}
      </span>
      {run.status === 'running' && (
        <button className="small" onClick={() => act('bid-pause')} title="Pause after the current step">
          Pause
        </button>
      )}
      {(run.status === 'paused' || run.status === 'stopped') && (
        <button className="small primary" onClick={() => act('bid-resume')}>
          Resume
        </button>
      )}
      {(run.status === 'running' || run.status === 'paused') && (
        <button className="small danger" onClick={() => act('bid-stop')} title="Stop (open tabs stay as they are)">
          Stop
        </button>
      )}
    </div>
  );
}
