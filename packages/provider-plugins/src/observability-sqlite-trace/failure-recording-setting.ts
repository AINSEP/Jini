import { closeSync, mkdirSync, openSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FailureRecordingSettings } from '@jini-ai/core/contracts/observability';

/** A separate flag leaves existing history available for expiry even while admission is off.
 * A single atomic file creation/removal makes the setting visible across local processes. */
export function failureRecordingSettings({ path }: { path: string }): FailureRecordingSettings {
  const read = () => ({ enabled: statSync(path, { throwIfNoEntry: false }) === undefined });
  return {
    read,
    set({ enabled }) {
      if (enabled) {
        rmSync(path, { force: true });
      } else {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        // Opening in append mode creates the flag without briefly replacing or removing it.
        closeSync(openSync(path, 'a', 0o600));
      }
      return read();
    },
  };
}
