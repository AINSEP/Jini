import { afterEach, expect, test } from 'vitest';
import { RAW_CHUNK_CHARS, RAW_CHUNKS_DROPPED_MARKER } from '../../../core/persisted-events.js';
import { compactAttemptBases, compactChatEvents } from '../compact-events.js';
import { createSqlChatStore } from '../../sql/store.js';
import { runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';

let fixture: RuntimeFixture | undefined;
afterEach(() => { fixture?.close(); fixture = undefined; });

// An over-long Codex frame as the runtime delivers it (one exact-size chunk plus its tail), whose
// tool_use and tool_result the message also holds: a stored copy, so the projection drops the run.
const frame = JSON.stringify({ type: 'item.completed', item: { id: 'call_1', type: 'mcp_tool_call', server: 's', tool: 't', pad: 'c'.repeat(RAW_CHUNK_CHARS) } });
const chunkRun = [{ kind: 'raw', line: frame.slice(0, RAW_CHUNK_CHARS) }, { kind: 'raw', line: frame.slice(RAW_CHUNK_CHARS) }];
const toolResult = { kind: 'tool_result', toolUseId: 'call_1', content: 'ok', isError: false };
const toolUse = { kind: 'tool_use', id: 'call_1', name: 'mcp__s__t', input: {} };
const heavy = JSON.stringify([{ kind: 'text', text: 'hi' }, toolUse, ...chunkRun, toolResult, { kind: 'raw', line: 'kept' }]);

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
  expect(after.map(event => event.kind)).toEqual(['text', 'tool_use', 'raw', 'tool_result', 'raw']);
  expect(after[2]!.line!.startsWith(RAW_CHUNKS_DROPPED_MARKER)).toBe(true);
  expect(after[4]).toEqual({ kind: 'raw', line: 'kept' });
  expect(stored('e')).toBe(stored('a'));
  expect(stored('b')).toBe(heavy);
  expect(stored('d')).toBe(broken);
  expect(result).toEqual({ scanned: 4, rewritten: 2, skipped: 2, charsBefore: 2 * heavy.length, charsAfter: 2 * stored('a')!.length });
  expect(await compactChatEvents({ kernel: fixture!.kernel })).toEqual({ scanned: 2, rewritten: 0, skipped: 2, charsBefore: 0, charsAfter: 0 });
});

test('aborting during a rewrite finishes that row and leaves the rest of the page untouched', async () => {
  const { kernel } = seed([{ id: 'a', events: heavy }, { id: 'b', events: heavy }]);
  const controller = new AbortController();
  const result = await compactChatEvents({ kernel }, {
    signal: controller.signal,
    now: () => { controller.abort(); return 500; },
  });
  expect(result).toEqual({ scanned: 1, rewritten: 1, skipped: 0, charsBefore: heavy.length, charsAfter: stored('a')!.length });
  expect(stored('b')).toBe(heavy);
  expect(fixture!.rows<{ updated_at: number }>('SELECT updated_at FROM ai_chat_messages ORDER BY id'))
    .toEqual([{ updated_at: 500 }, { updated_at: 0 }]);
});

test('a rewritten row advances its metadata change marker, so a cached metadata read sees the compaction', async () => {
  seed([{ id: 'a', events: heavy, status: 'succeeded' }]);
  const store = createSqlChatStore({ clock: { nowMs: () => 1 }, kernel: fixture!.kernel, scope: { scopeId: 's', ownerKind: 'user', ownerId: 'o' } });
  const version = async () => (await store.messages({ conversationId: 'c' }, { includeEvents: false }))[0]!.version;
  expect(await version()).toBe('0');
  await compactChatEvents({ kernel: fixture!.kernel }, { now: () => 500 });
  expect(await version()).toBe('500');
  await compactChatEvents({ kernel: fixture!.kernel }, { now: () => 900 });
  expect(await version()).toBe('500');
});

test('compacts finished attempts\' base copies and leaves an active run\'s base alone', async () => {
  seed([{ id: 'done', events: '[]', status: 'succeeded' }, { id: 'live', events: '[]', status: 'running' }, { id: 'short', events: '[]', status: 'failed' }]);
  const attempt = (id: string, base: string) => fixture!.sql(`INSERT INTO assistant_run_attempts (message_id, engine, accepted_json, recovery_count,
    recovery_elapsed_ms, attempt_started_at, last_progress_at, session_confirmed, attempt_base_json) VALUES (?, 'e', '{}', 0, 0, 1, 1, 0, ?)`, id, base);
  attempt('done', heavy); attempt('live', heavy); attempt('short', '[]');
  const base = (id: string) => fixture!.rows<{ attempt_base_json: string }>('SELECT attempt_base_json FROM assistant_run_attempts WHERE message_id = ?', id)[0]!.attempt_base_json;
  const result = await compactAttemptBases({ kernel: fixture!.kernel }, { batchSize: 1 });
  const after = JSON.parse(base('done')) as Array<{ kind: string; line?: string }>;
  expect(after.map(event => event.kind)).toEqual(['text', 'tool_use', 'raw', 'tool_result', 'raw']);
  expect(after[2]!.line!.startsWith(RAW_CHUNKS_DROPPED_MARKER)).toBe(true);
  expect(base('live')).toBe(heavy);
  expect(result).toEqual({ scanned: 2, rewritten: 1, skipped: 1, charsBefore: heavy.length, charsAfter: base('done').length });
  expect(await compactAttemptBases({ kernel: fixture!.kernel })).toEqual({ scanned: 1, rewritten: 0, skipped: 1, charsBefore: 0, charsAfter: 0 });
});

test('does not overwrite a same-length rewrite that lands between its read and its write', async () => {
  seed([{ id: 'a', events: heavy, status: 'succeeded' }]);
  // Same length, different content: the old length-only check would have accepted this row.
  const concurrent = heavy.replace('"hi"', '"yo"');
  let raced = false;
  const real = fixture!.kernel;
  const kernel = { ...real, run: async (operation: Parameters<typeof real.run>[0]) => {
    const value = await real.run(operation);
    if (!raced && (value as { events_json?: unknown } | undefined)?.events_json === heavy) {
      raced = true;
      fixture!.sql(`UPDATE ai_chat_messages SET events_json = ? WHERE id = 'a'`, concurrent);
    }
    return value;
  } } as typeof real;
  const result = await compactChatEvents({ kernel });
  expect(raced).toBe(true);
  expect(stored('a')).toBe(concurrent);
  expect(result).toMatchObject({ scanned: 1, rewritten: 0, skipped: 1 });
});
