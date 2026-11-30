import { expect, expectTypeOf, it } from 'vitest';
import * as eventLog from '@jini-ai/core/contracts/event-log';
import * as journal from '@jini-ai/core/contracts/journal';
import type * as protocol from '../index.js';

it('keeps the event-log port compatible through the protocol root', () => {
  expectTypeOf<eventLog.EventLog>().toEqualTypeOf<protocol.EventLog>();
  expectTypeOf<eventLog.EventLogEntry<string>>().toEqualTypeOf<protocol.EventLogEntry<string>>();
  expectTypeOf<eventLog.EventLogAppendInput<string>>().toEqualTypeOf<protocol.EventLogAppendInput<string>>();
  expectTypeOf<eventLog.EventLogAppendOptions>().toEqualTypeOf<protocol.EventLogAppendOptions>();
  expectTypeOf<eventLog.EventLogReplayResult<string>>().toEqualTypeOf<protocol.EventLogReplayResult<string>>();
  expect(Object.keys(eventLog)).toEqual([]);
});

it('keeps journal provenance and trust compatible without introducing runtime dependencies', () => {
  expectTypeOf<journal.JournalEntry>().toEqualTypeOf<protocol.JournalEntry>();
  expectTypeOf<journal.JournalProvenance>().toEqualTypeOf<protocol.JournalProvenance>();
  const entry: journal.JournalEntry = {
    content: 'unparsed agent bytes\n', provenance: { source: 'agent', channel: 'stderr' }, trust: 'untrusted',
  };
  const compatible: protocol.JournalEntry = entry;
  expect(compatible).toEqual({
    content: 'unparsed agent bytes\n', provenance: { source: 'agent', channel: 'stderr' }, trust: 'untrusted',
  });
  expect(Object.keys(journal)).toEqual([]);
});
