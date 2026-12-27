import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import type { ObservabilityServer } from './index.js';
import type { HealthSignals } from '../node-monitor.js';

type RecorderHealthSource = Pick<ObservabilityServer, 'recording' | 'readLosses'> & {
  readonly reader: Pick<ObservabilityReader, 'readErrorGroups'>;
};
type ErrorWindow = Awaited<ReturnType<NonNullable<ObservabilityReader['readErrorGroups']>>>;
type HealthSample = { server: RecorderHealthSource; until: number; windowMs: number };

function countWindow(result: ErrorWindow): number | undefined {
  // A partial window cannot be compared as an exact count.
  if (result.recording === false || result.truncated) return undefined;
  return result.rows.reduce((sum, row) => sum + row.count, 0);
}

async function countErrors({ server, until, windowMs }: HealthSample): Promise<HealthSignals['errors']> {
  const { reader } = server;
  // An inactive recorder has no observations for this poll.
  if (!server.recording || reader.readErrorGroups === undefined) return undefined;
  // Ranges include both endpoints. Give the boundary millisecond only to the recent window.
  const [current, previous] = await Promise.all([
    reader.readErrorGroups({ since: until - windowMs + 1, until, limit: 500 }).then(countWindow),
    reader.readErrorGroups({ since: until - windowMs * 2 + 1, until: until - windowMs, limit: 500 }).then(countWindow),
  ]);
  // A partial baseline can fabricate a spike, and a missing sample cannot clear one.
  if (current === undefined || previous === undefined) return undefined;
  return { current, previous };
}

async function countLosses(server: RecorderHealthSource): Promise<number | undefined> {
  const losses = await server.readLosses();
  // Do not substitute a process counter when a configured persistent counter is temporarily unreadable.
  return losses.inStoreUnread === true ? undefined : losses.inStore ?? losses.notSaved;
}

/** Report only counts. A host can pass these through its authenticated monitoring transport. */
export async function readRecorderHealthSignals(sample: HealthSample): Promise<HealthSignals> {
  const [errors, lostRecords] = await Promise.all([countErrors(sample), countLosses(sample.server)]);
  return {
    ...(errors === undefined ? {} : { errors }),
    ...(lostRecords === undefined ? {} : { lostRecords }),
  };
}
