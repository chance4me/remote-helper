import type { ProfileLite } from '../../entrypoints/sidepanel/App';
import type { BatchProgress, RunnerStatus } from '../common/messages';
import { BatchTab } from './BatchTab';
import { JobTab } from './JobTab';

/** One place to make resumes: the current job page (top) or a list of job links (bottom). */
export function GenerateTab({ profile, runner, batch }: { profile: ProfileLite | null; runner: RunnerStatus | null; batch: BatchProgress | null }) {
  return (
    <>
      <div className="small muted"><b>This job</b> — the job page open in this window</div>
      <JobTab profile={profile} runner={runner} />
      <div className="small muted" style={{ marginTop: 6 }}><b>Many jobs</b> — paste job links</div>
      <BatchTab profile={profile} batch={batch} />
    </>
  );
}
