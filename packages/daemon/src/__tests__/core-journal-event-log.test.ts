import { expect, it } from 'vitest';
import * as contracts from '@jini-ai/core/contracts/event-log';
import type { JournalEntry } from '@jini-ai/core/contracts/journal';
import { createInMemoryEventLog } from '../event-log.js';

it('retains journal bytes, dedupe receipts and replay gaps through the core event-log port', async () => {
  expect(Object.keys(contracts)).toEqual([]);
  const log: contracts.EventLog = createInMemoryEventLog({}, { maxEntriesPerRun: 1, now: () => 42 });
  const sent: JournalEntry = {
    content: '{"prompt":"continue"}\n', provenance: { source: 'host', channel: 'stdin' }, trust: 'trusted',
  };
  const received: JournalEntry = {
    content: 'raw stderr\n', provenance: { source: 'agent', channel: 'stderr' }, trust: 'untrusted',
  };
  const first = await log.append({ runId: 'journal', event: 'journal', data: sent }, { dedupeKey: 'sent' });
  const second = await log.append({ runId: 'journal', event: 'journal', data: received });
  expect(await log.append({ runId: 'journal', event: 'journal', data: received }, { dedupeKey: 'sent' })).toBe(first);
  expect(first).toEqual({ id: '1', event: 'journal', data: sent, recordedAt: 42 });
  expect(second).toEqual({ id: '2', event: 'journal', data: received, recordedAt: 42 });
  expect(await log.replay({ runId: 'journal', afterCursor: null })).toEqual({
    kind: 'ok', truncated: true, entries: [second],
  });
  expect(await log.replay({ runId: 'journal', afterCursor: '0' })).toEqual({
    kind: 'replay-gap', requestedCursor: '0', oldestAvailableCursor: '2',
  });
  expect(await log.replay({ runId: 'journal', afterCursor: 'bad' })).toEqual({ kind: 'invalid-cursor', requestedCursor: 'bad' });
  expect(await log.replay({ runId: 'missing', afterCursor: null })).toEqual({ kind: 'unknown-run' });
  expect(await log.listRunIds({})).toEqual(['journal']);
  await log.drop({ runId: 'journal' });
  expect(await log.listRunIds({})).toEqual([]);
});
