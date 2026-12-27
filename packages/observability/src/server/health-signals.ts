import type { ObservabilityServer } from './index.js';
import type { HealthSignals } from '../node-monitor.js';

type RecorderHealthSource = Pick<ObservabilityServer, 'recording' | 'reader' | 'readLosses'>;

/** Report only counts; a host can pass this through its authenticated monitoring transport. */
export async function readRecorderHealthSignals(
  { server, until, windowMs }: { server: RecorderHealthSource; until: number; windowMs: number },
): Promise<HealthSignals> {
  const read = server.reader.readErrorGroups?.bind(server.reader);
  const loss = server.readLosses();
  // Ranges include both endpoints. Give the boundary millisecond only to the recent window.
  const recent = read?.({ since: until - windowMs + 1, until, limit: 500 });
  const previous = read?.({ since: until - windowMs * 2 + 1, until: until - windowMs, limit: 500 });
  const [current, baseline, losses] = await Promise.all([recent, previous, loss]);
  const lostRecords = losses.inStoreUnread === true ? undefined : losses.inStore ?? losses.notSaved;
  const counts = lostRecords === undefined ? {} : { lostRecords };
  // A partial baseline can fabricate a spike; an incomplete read also cannot reset an active alert.
  if (!server.recording || current?.recording === false || baseline?.recording === false ||
    current === undefined || baseline === undefined || current.truncated || baseline.truncated) return counts;
  return {
    ...counts,
    errors: {
      current: current.rows.reduce((sum, row) => sum + row.count, 0),
      previous: baseline.rows.reduce((sum, row) => sum + row.count, 0),
    },
  };
}
