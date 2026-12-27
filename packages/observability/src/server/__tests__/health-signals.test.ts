import { expect, it, vi } from 'vitest';
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { readRecorderHealthSignals } from '../health-signals.js';

type ReadGroups = NonNullable<ObservabilityReader['readErrorGroups']>;
const row = {
  groupId: 'group', type: 'Error', code: null, origin: null, location: null,
  message: 'private detail', firstSeenAt: 21, lastSeenAt: 30,
  lastTraceId: null, versions: [], count: 11,
};

it('returns counts only, using adjacent windows and the stored loss counter', async () => {
  const readErrorGroups = vi.fn<ReadGroups>()
    .mockResolvedValueOnce({ rows: [row], truncated: false })
    .mockResolvedValueOnce({ rows: [{ ...row, count: 2 }], truncated: false });
  const server = { recording: true, reader: { readErrorGroups }, readLosses: async () => ({ notSaved: 1, inStore: 4 }) };
  await expect(readRecorderHealthSignals({ server, until: 30, windowMs: 10 })).resolves.toEqual({
    errors: { current: 11, previous: 2 }, lostRecords: 4,
  });
  expect(readErrorGroups.mock.calls).toEqual([
    [{ since: 21, until: 30, limit: 500 }],
    [{ since: 11, until: 20, limit: 500 }],
  ]);
});

it('does not turn an incomplete baseline or unread loss count into a zero', async () => {
  const readErrorGroups = vi.fn<ReadGroups>()
    .mockResolvedValueOnce({ rows: [row], truncated: false })
    .mockResolvedValueOnce({ rows: [], truncated: true });
  const server = {
    recording: true, reader: { readErrorGroups }, readLosses: async () => ({ notSaved: 1, inStoreUnread: true }),
  };
  await expect(readRecorderHealthSignals({ server, until: 30, windowMs: 10 })).resolves.toEqual({});
});
