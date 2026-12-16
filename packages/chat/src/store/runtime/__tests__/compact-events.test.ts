import { afterEach, expect, test } from 'vitest';
import { RAW_CHUNK_CHARS, RAW_CHUNKS_DROPPED_MARKER } from '../../../core/persisted-events.js';
import { compactChatEvents } from '../compact-events.js';
import { runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';

let fixture: RuntimeFixture | undefined;
afterEach(() => { fixture?.close(); fixture = undefined; });

const chunkRun = [{ kind: 'raw', line: 'c'.repeat(RAW_CHUNK_CHARS) }, { kind: 'raw', line: 'tail' }];
const heavy = JSON.stringify([{ kind: 'text', text: 'hi' }, ...chunkRun, { kind: 'raw', line: 'kept' }]);

function seed(rows: Array<{ id: string; events: string | null; status?: string | null }>) {
  fixture = runtimeFixture();
  fixture.sql(`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at) VALUES ('c', 's', 'user', 'o', 1, 1)`);
  rows.forEach((row, position) => fixture!.sql(`INSERT INTO ai_chat_messages (id, conversation_id, role, content, events_json, run_status, position, created_at)
    VALUES (?, 'c', 'assistant', '', ?, ?, ?, 1)`, row.id, row.events, row.status ?? null, position));
  return fixture;
}
const stored = (id: string) => fixture!.rows<{ events_json: string | null }>('SELECT events_json FROM ai_chat_messages WHERE id = ?', id)[0]!.events_json;

test('rewrites settled rows, leaves active, short and unparseable rows alone, and is idempotent', async () => {
  const broken = `[${'x'.repeat(5_000)}`;
  seed([
    { id: 'a', events: heavy, status: 'succeeded' },
    { id: 'b', events: heavy, status: 'running' },
    { id: 'c', events: JSON.stringify([{ kind: 'text', text: 'short' }]) },
    { id: 'd', events: broken },
    { id: 'e', events: heavy },
  ]);
  const result = await compactChatEvents({ kernel: fixture!.kernel }, { batchSize: 2 });
  const after = JSON.parse(stored('a')!) as Array<{ kind: string; line?: string }>;
  expect(after.map(event => event.kind)).toEqual(['text', 'raw', 'raw']);
  expect(after[1]!.line!.startsWith(RAW_CHUNKS_DROPPED_MARKER)).toBe(true);
  expect(after[2]).toEqual({ kind: 'raw', line: 'kept' });
  expect(stored('e')).toBe(stored('a'));
  expect(stored('b')).toBe(heavy);
  expect(stored('d')).toBe(broken);
  expect(result).toEqual({ scanned: 4, rewritten: 2, skipped: 2, charsBefore: 2 * heavy.length, charsAfter: 2 * stored('a')!.length });
  expect(await compactChatEvents({ kernel: fixture!.kernel })).toEqual({ scanned: 2, rewritten: 0, skipped: 2, charsBefore: 0, charsAfter: 0 });
});
