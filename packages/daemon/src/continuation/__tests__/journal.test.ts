import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunByteJournal } from '../journal.js';

const SENT: JournalEntry = { content: 'hello', provenance: { source: 'host', channel: 'stdin' }, trust: 'trusted' };
const RECEIVED: JournalEntry = { content: 'world', provenance: { source: 'agent', channel: 'stdout' }, trust: 'untrusted' };

async function storedEntries({ eventLog, runId }: { eventLog: ReturnType<typeof createInMemoryEventLog>; runId: string }) {
  const replay = await eventLog.replay({ runId, afterCursor: null });
  if (replay.kind !== 'ok') throw new Error('expected ok replay');
  expect(replay.entries.every(entry => entry.event === 'journal')).toBe(true);
  return replay.entries.map(entry => entry.data);
}

describe('createRunByteJournal', () => {
  it('records and replays entries for a run in append order', async () => {
    const eventLog = createInMemoryEventLog({});
    const journal = createRunByteJournal({ eventLog });
    await journal.record({ runId: 'run-1', entry: SENT });
    await journal.record({ runId: 'run-1', entry: RECEIVED });

    expect(await storedEntries({ eventLog, runId: 'run-1' })).toEqual([SENT, RECEIVED]);
  });

  it('keeps different runs isolated from each other', async () => {
    const eventLog = createInMemoryEventLog({});
    const journal = createRunByteJournal({ eventLog });
    await journal.record({ runId: 'run-1', entry: SENT });
    await journal.record({ runId: 'run-2', entry: RECEIVED });

    expect(await storedEntries({ eventLog, runId: 'run-1' })).toEqual([SENT]);
    expect(await storedEntries({ eventLog, runId: 'run-2' })).toEqual([RECEIVED]);
  });

  it('leaves the dedicated log empty for runs with no recorded entries', async () => {
    const eventLog = createInMemoryEventLog({});
    createRunByteJournal({ eventLog });
    expect(await eventLog.replay({ runId: 'never-recorded', afterCursor: null })).toEqual({ kind: 'unknown-run' });
    expect(await eventLog.listRunIds({})).toEqual([]);
  });

  it('stores journal entries under a dedicated event name distinct from any RunProtocolEvent kind', async () => {
    const eventLog = createInMemoryEventLog({});
    const journal = createRunByteJournal({ eventLog: eventLog });
    await journal.record({ runId: 'run-1', entry: SENT });

    const replay = await eventLog.replay({ runId: 'run-1', afterCursor: null });
    if (replay.kind !== 'ok') throw new Error('expected ok replay');
    expect(replay.entries).toHaveLength(1);
    expect(replay.entries[0]!.event).not.toMatch(/^(start|agent|stdout|stderr|error|end)$/);
  });
});
