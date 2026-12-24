import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { ChatMessage } from '../../../core/index.js';
import type { ChatDatabase } from '../kernel.js';
import { createChatHistoryStore } from '../chat-history-store.js';
import { createSqlChatStore } from '../../sql/store.js';
import { createRunGuardedChatStore } from '../run-guarded-chat-store.js';
import { RUN_DDL, runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';
import { sql, type Kysely } from 'kysely';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';

const { PGlite } = createRequire(new URL('../../../../../db/package.json', import.meta.url))('@electric-sql/pglite');

// A package test supplies its own clock port; the system clock lives in the platform package.
const testClock = { nowMs: () => Date.now() };

const scope = { scopeId: 'ws', ownerKind: 'user', ownerId: 'alice' } as const;
const isDaemonRunId = ({ runId }: { runId: string }) => runId.startsWith('daemon-');
let f: RuntimeFixture;
afterEach(() => { vi.restoreAllMocks(); f?.close(); });

async function transcript(rows: ChatMessage[]): Promise<string[]> {
  f = runtimeFixture();
  const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }, { now: () => 5 });
  await store.create({ id: 'c' });
  for (const message of rows) await store.appendMessage({ conversationId: 'c', message });
  return (await store.messages({ conversationId: 'c' })).map(message => message.id);
}
const user = (id: string, createdAt: number): ChatMessage => ({ id, role: 'user', content: id, createdAt });
const answer = (id: string, createdAt: number, runId?: string): ChatMessage =>
  ({ id, role: 'assistant', content: id, createdAt, ...(runId ? { runId, runStatus: 'succeeded' } : {}) });

it('redacts whole assistant text and thinking before appending to history', async () => {
  f = runtimeFixture();
  const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }, {
    redactAssistantReply: ({ text }) => text.replaceAll('private value', '[hidden]'),
  });
  await store.create({ id: 'c' });
  const message: ChatMessage = { id: 'a', role: 'assistant', content: 'A private value.', events: [
    { kind: 'text', text: 'A private ' }, { kind: 'thinking', text: 'private ' },
    { kind: 'text', text: 'value.' }, { kind: 'thinking', text: 'value' },
  ] };
  await store.appendMessage({ conversationId: 'c', message });
  expect(await store.message!({ conversationId: 'c', messageId: 'a' })).toMatchObject({
    content: 'A [hidden].', events: [{ kind: 'text', text: 'A [hidden].' }, { kind: 'thinking', text: '[hidden]' }],
  });
});

describe('createChatHistoryStore legacy turn repair', () => {
  it('moves an orphan daemon answer after the earlier-clock question that follows it', async () => {
    expect(await transcript([answer('a', 10, 'daemon-1'), user('q', 9)])).toEqual(['q', 'a']);
  });
  it('repairs an equal-clock question too', async () => {
    expect(await transcript([answer('a', 10, 'daemon-1'), user('q', 10)])).toEqual(['q', 'a']);
  });
  it('keeps an answer that a preceding question already owns', async () => {
    expect(await transcript([user('q0', 1), answer('a', 10, 'daemon-1'), user('q', 9)])).toEqual(['q0', 'a', 'q']);
  });
  it('keeps a request-bound (non-daemon) answer in stored order', async () => {
    expect(await transcript([answer('a', 10, 'browser-1'), user('q', 9)])).toEqual(['a', 'q']);
  });
  it('keeps an answer without a run id in stored order', async () => {
    expect(await transcript([answer('a', 10), user('q', 9)])).toEqual(['a', 'q']);
  });
  it('keeps a later-clock follow-up question after the answer', async () => {
    expect(await transcript([answer('a', 10, 'daemon-1'), user('q', 11)])).toEqual(['a', 'q']);
  });
  it('keeps an orphan answer followed by another answer', async () => {
    expect(await transcript([answer('a', 10, 'daemon-1'), answer('b', 9, 'daemon-2')])).toEqual(['a', 'b']);
  });
  it('keeps a trailing orphan answer with no following row', async () => {
    expect(await transcript([user('q0', 1), answer('a0', 2), answer('a', 10, 'daemon-1')])).toEqual(['q0', 'a0', 'a']);
  });
  it('repairs consecutive orphan pairs independently', async () => {
    expect(await transcript([answer('a1', 10, 'daemon-1'), user('q1', 9), answer('a2', 20, 'daemon-2'), user('q2', 19)]))
      .toEqual(['q1', 'a1', 'q2', 'a2']);
  });
});

describe('createChatHistoryStore construction', () => {
  it('stamps rows with the injected clock', async () => {
    f = runtimeFixture();
    const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }, { now: () => 1234 });
    expect((await store.create({ id: 'c' })).createdAt).toBe(1234);
  });
  it('defaults the clock to Date.now', async () => {
    f = runtimeFixture();
    vi.spyOn(Date, 'now').mockReturnValue(4321);
    const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId });
    expect((await store.create({ id: 'c' })).createdAt).toBe(4321);
  });
  it.each(['pglite', 'pglite-socket', 'node-postgres'] as const)('routes a postgres %s kernel to its adapter without SQL', (transport) => {
    f = runtimeFixture();
    const run = vi.spyOn(f.kernel, 'run');
    const kernel: StorageKernel<Kysely<ChatDatabase>, ChatDatabase> = { ...f.kernel, dialect: 'postgres', transport };
    expect(typeof createChatHistoryStore({ kernel, scope, isDaemonRunId }).messages).toBe('function');
    expect(run).not.toHaveBeenCalled();
  });
  it.each(['pglite', 'pglite-socket', 'node-postgres'] as const)('a sqlite-dialect %s kernel is refused by the selected postgres adapter', (transport) => {
    f = runtimeFixture();
    const kernel: StorageKernel<Kysely<ChatDatabase>, ChatDatabase> = { ...f.kernel, transport };
    expect(() => createChatHistoryStore({ kernel, scope, isDaemonRunId })).toThrow('Invalid chat store input.');
  });
});


async function responseText(chunks: AsyncIterable<string>): Promise<string> {
  let text = '';
  for await (const chunk of chunks) text += chunk;
  return text;
}

describe('history read allocation boundaries', () => {
  it('does not parse unused events and omits their column from the SQL projection', async () => {
    f = runtimeFixture();
    const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId });
    await store.create({ id: 'c' });
    await store.appendMessage({ conversationId: 'c', message: { ...answer('a', 1), events: [{ kind: 'text', text: 'large saved body' }] } });
    const saved = f.rows<{ events_json: string }>('SELECT events_json FROM ai_chat_messages')[0]!.events_json;
    const parse = vi.spyOn(JSON, 'parse');
    const queries: string[] = [];
    const originalRun = f.kernel.run;
    vi.spyOn(f.kernel, 'run').mockImplementation(body => originalRun(db => body(db.withPlugin({
      transformQuery: ({ node }) => { queries.push(JSON.stringify(node)); return node; },
      transformResult: async ({ result }) => result,
    }))));
    expect(await store.messages({ conversationId: 'c' }, { includeEvents: false })).toEqual([answer('a', 1)]);
    expect(parse.mock.calls.some(([value]) => value === saved)).toBe(false);
    expect(queries.some(query => query.includes('m.events_json') || query.includes('"kind":"ColumnNode","column":{"kind":"IdentifierNode","name":"events_json"}'))).toBe(false);
  });

  it('reads only the requested owned message', async () => {
    f = runtimeFixture();
    const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId });
    await store.create({ id: 'c' });
    await store.appendMessage({ conversationId: 'c', message: answer('a', 1) });
    await store.appendMessage({ conversationId: 'c', message: answer('b', 2) });
    expect(await store.message!({ conversationId: 'c', messageId: 'b' })).toEqual(answer('b', 2));
    expect(await store.message!({ conversationId: 'missing', messageId: 'b' })).toBeNull();
    const other = createChatHistoryStore({ kernel: f.kernel, scope: { ...scope, ownerId: 'bob' }, isDaemonRunId });
    expect(await other.message!({ conversationId: 'c', messageId: 'b' })).toBeNull();
  });

  it('streams SQLite assistant JSON without parsing it and preserves folders, repaired order and malformed omission', async () => {
    f = runtimeFixture();
    const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId });
    await store.create({ id: 'c' });
    const events = [{ kind: 'text', text: 'opaque assistant body' },
      { kind: 'tool_use', id: 'folders-tool', name: 'inspect', input: { folders: ['/tool/input'] } }] as const;
    await store.appendMessage({ conversationId: 'c', message: { ...answer('a', 10, 'daemon-1'), events: [...events] } });
    await store.appendMessage({ conversationId: 'c', message: { ...user('q', 9), folders: ['/saved/workspace'] } });
    await store.appendMessage({ conversationId: 'c', message: answer('broken', 11) });
    f.sql('UPDATE ai_chat_messages SET events_json = ? WHERE id = ?', '{broken', 'broken');
    const expected = await store.messages({ conversationId: 'c' });
    const eventJson = JSON.stringify(events);
    const parse = vi.spyOn(JSON, 'parse');
    const chunks = await store.messagesJson!({ conversationId: 'c' });
    const actual = await responseText(chunks);
    expect(parse.mock.calls.some(([value]) => value === eventJson)).toBe(false);
    expect(JSON.parse(actual)).toEqual({ messages: expected });
    expect(expected[0]?.folders).toEqual(['/saved/workspace']);
    const other = createChatHistoryStore({ kernel: f.kernel, scope: { ...scope, ownerId: 'bob' }, isDaemonRunId });
    expect(await responseText(await other.messagesJson!({ conversationId: 'c' }))).toBe('{"messages":[]}');
  });

  it('counts each mid-run user message in the list, ignoring the same text inside a string', async () => {
    f = runtimeFixture();
    const store = createSqlChatStore({ clock: testClock, kernel: f.kernel, scope });
    await store.create({ id: 'c' });
    const midRun = (id: string) => ({ kind: 'ext', name: 'user_message', data: { id, text: id } }) as const;
    await store.appendMessage({ conversationId: 'c', message: user('q', 1) });
    await store.appendMessage({ conversationId: 'c', message: { ...answer('a', 2), events: [midRun('one'), { kind: 'text', text: 'x' }, midRun('two')] } });
    // The needle inside a JSON string is escaped (\"name\":...), so it is not a mid-run message.
    await store.appendMessage({ conversationId: 'c', message: { ...answer('b', 3), events: [{ kind: 'text', text: '"name":"user_message"' }] } });
    await store.appendMessage({ conversationId: 'c', message: answer('n', 4) });
    f.sql('UPDATE ai_chat_messages SET events_json = NULL WHERE id = ?', 'n');
    expect((await store.list()).map(conversation => conversation.messageCount)).toEqual([4 + 2]);
  });

  it('pages metadata past one page, keeps assistant folder receipts and reads each payload in turn', async () => {
    f = runtimeFixture();
    const store = createSqlChatStore({ clock: testClock, kernel: f.kernel, scope });
    await store.create({ id: 'c' });
    // 203 rows cross the 200-row metadata page; the receipt row is past the boundary.
    for (let index = 0; index < 202; index++) {
      await store.appendMessage({ conversationId: 'c', message: { ...answer(`m${index}`, index), events: [{ kind: 'text', text: `body ${index}` }] } });
    }
    const receipt = [{ kind: 'ext', name: 'user_message', data: { id: 'mid', text: 'also', folders: ['/mid/run'] } }] as const;
    await store.appendMessage({ conversationId: 'c', message: { ...answer('late', 300), events: [...receipt] } });
    const expected = await store.messages({ conversationId: 'c' });
    expect(expected.at(-1)?.folders).toEqual(['/mid/run']);
    const chunks = await store.messagesJson!({ conversationId: 'c' });
    // Payloads are read as the stream reaches them: a row deleted after the metadata pass is
    // emitted without events instead of from a copy taken up front.
    f.sql('DELETE FROM ai_chat_messages WHERE id = ?', 'm1');
    const actual = JSON.parse(await responseText(chunks)) as { messages: ChatMessage[] };
    const { events: _dropped, ...withoutEvents } = expected[1]!;
    expect(actual).toEqual({ messages: [expected[0], withoutEvents, ...expected.slice(2)] });
  });

  it('validates PostgreSQL 14 raw JSON one row at a time and omits malformed events', async () => {
    // A real PostgreSQL (PGlite). Formerly the query uses portable SQL here; this exercises the PG14
    // validation policy without a server. No longer: the history pager's keyset tie-break is
    // PG-only SQL (`COLLATE "C"`), so a SQLite kernel relabelled as postgres cannot run it.
    const kernel = openPgliteKernel<ChatDatabase>({ PGlite });
    const ddl = readFileSync(new URL('../../__tests__/pg-schema.sql', import.meta.url), 'utf8') + RUN_DDL;
    for (const statement of ddl.split(';').map(text => text.trim()).filter(Boolean)) await kernel.execute(sql.raw(statement));
    const store = createSqlChatStore({ clock: testClock, kernel, scope });
    await store.create({ id: 'c' });
    await store.appendMessage({ conversationId: 'c', message: { ...answer('a', 1), events: [{ kind: 'text', text: 'saved' }] } });
    await store.appendMessage({ conversationId: 'c', message: answer('b', 2) });
    await kernel.execute(sql`UPDATE ai_chat_messages SET events_json = ${'{broken'} WHERE id = ${'b'}`);
    const expected = await store.messages({ conversationId: 'c' });
    const parse = vi.spyOn(JSON, 'parse');
    const chunks = await store.messagesJson!({ conversationId: 'c' });
    expect(parse.mock.calls.some(([value]) => value === '[{"kind":"text","text":"saved"}]')).toBe(false);
    const actual = await responseText(chunks);
    expect(parse.mock.calls.some(([value]) => value === '[{"kind":"text","text":"saved"}]')).toBe(true);
    expect(JSON.parse(actual)).toEqual({ messages: expected });
    await kernel.close();
  });

  it('uses a single-row lookup for guarded daemon browser saves', async () => {
    const saved = answer('a', 1, 'daemon-1');
    const message = vi.fn(async () => saved);
    const messages = vi.fn(async () => { throw new Error('whole transcript read'); });
    const store = createRunGuardedChatStore({ store: { message, messages } as never, isDaemonRunId,
      ledger: { unlessSettled: async ({ write }: { write: () => Promise<ChatMessage> }) => ({ written: true, value: await write() }) } as never });
    expect(await store.appendMessage({ conversationId: 'c', message: saved })).toEqual(saved);
    expect(message).toHaveBeenCalledWith({ conversationId: 'c', messageId: 'a' }, {});
    expect(messages).not.toHaveBeenCalled();
  });
});


it('history versions are owner-scoped, parse-free and change on equal-length replacements', async () => {
  f = runtimeFixture();
  const store = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }, { now: () => 5 });
  await store.create({ id: 'c' });
  await store.appendMessage({ conversationId: 'c', message: user('u', 1) });
  const version = await store.messagesVersion!({ conversationId: 'c' }, {});
  const parse = vi.spyOn(JSON, 'parse');
  expect(await store.messagesVersion!({ conversationId: 'c' }, {})).toBe(version);
  expect(parse).not.toHaveBeenCalled();
  const other = createChatHistoryStore({ kernel: f.kernel, scope: { ...scope, ownerId: 'bob' }, isDaemonRunId });
  expect(await other.messagesVersion!({ conversationId: 'c' }, {})).toBeNull();
  f.sql("UPDATE ai_chat_messages SET content = 'v' WHERE id = 'u'");
  expect(await store.messagesVersion!({ conversationId: 'c' }, {})).not.toBe(version);
});
