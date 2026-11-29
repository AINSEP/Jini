import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import { createDurableJsonFile, createNodeDurableJsonPorts } from '@jini-ai/platform/fs/durable-json';
import { createJsonConversationStore, type JsonConversationFilePort } from '../store/json.js';

interface Message {
  id: string;
  role: string;
  content: string;
  createdAt?: number;
  events?: { type: string; text: string }[];
}

function gap(id: string, extra: Partial<ToolGapEntry> = {}): ToolGapEntry {
  return {
    id, at: '2026-10-17T00:00:00Z', site: 'site', chatId: 'c1', runId: 'r', provider: 'codex',
    toolUsed: 'apply_patch', summary: '/tmp/a', type: 'tool_gap', gapLine: null, ...extra,
  };
}

function memory({ initial, unreadable = false }: { initial?: string; unreadable?: boolean } = {}, _optional = {}) {
  let bytes = initial;
  let locked = false;
  let writes = 0;
  let ids = 0;
  let clock = 0;
  const readsUnderLock: boolean[] = [];
  const file: JsonConversationFilePort = {
    read: () => {
      readsUnderLock.push(locked);
      if (unreadable) return { state: 'unreadable' };
      if (bytes === undefined) return { state: 'missing' };
      return { state: 'ok', value: JSON.parse(bytes) as unknown };
    },
    write: ({ value }) => {
      if (!locked) throw new Error('Write outside file lock');
      writes++;
      bytes = JSON.stringify(value);
    },
    withLock: ({ critical }) => {
      if (locked) throw new Error('Reentrant file lock');
      locked = true;
      try { return critical(); } finally { locked = false; }
    },
  };
  const open = () => createJsonConversationStore<Message>({ file, now: () => ++clock, newId: () => `c${++ids}` });
  return { open, bytes: () => bytes, writes: () => writes, readsUnderLock };
}

type Store = ReturnType<typeof createJsonConversationStore<Message>>;
const existingMessage = { id: 'm1', role: 'assistant', content: 'An existing reply.', createdAt: 10 };

// A temporary I/O failure must never turn an existing file into a new, empty one.
test.each<{ name: string; change: (store: Store) => unknown }>([
  { name: 'create', change: store => store.create({}) },
  { name: 'rename', change: store => store.rename({ id: 'c1', title: 'Renamed' }) },
  { name: 'remove', change: store => store.remove({ id: 'c1' }) },
  { name: 'save', change: store => store.saveMessage({ conversationId: 'c1', message: { ...existingMessage, content: 'Changed' } }) },
  { name: 'append audit', change: store => store.appendToolGap({ entry: gap('new') }) },
])('refuses $name on an unreadable file without replacing its bytes', async ({ change }) => {
  const initial = JSON.stringify({
    conversations: [{ id: 'c1', title: 'Keep me', createdAt: 10, updatedAt: 10, messages: [existingMessage] }],
    toolGaps: [gap('existing')],
  }, null, 2);
  const disk = memory({ initial, unreadable: true });
  const store = disk.open();

  await expect(Promise.resolve().then(() => change(store))).rejects.toMatchObject({ message: 'Conversation data is unreadable. Nothing was written.' });
  expect(disk.writes()).toBe(0);
  expect(disk.bytes()).toBe(initial);
  expect(disk.readsUnderLock).toEqual([true]);
});

test('titles from the first user line, capped at 60 characters, and ignores blank or assistant messages', async () => {
  const store = memory().open();
  const { id } = await store.create({});
  const post = (r: { role: string; content: string }, _optional = {}) =>
    store.saveMessage({ conversationId: id, message: { id: 'm', ...r } });
  await post({ role: 'assistant', content: 'Sure, here it is' });
  await post({ role: 'user', content: '' });
  await post({ role: 'user', content: '   \n  ' });
  expect((await store.list({}))[0]?.title).toBeNull();

  const firstLine = 'Fix the header '.padEnd(80, 'x');
  await post({ role: 'user', content: `  ${firstLine}\nand the footer` });
  expect((await store.list({}))[0]?.title).toBe(firstLine.slice(0, 60));
});

test('creates, renames, lists newest first, and removes under the file lock', async () => {
  const disk = memory();
  const store = disk.open();
  const first = await store.create({});
  const second = await store.create({});
  expect(first).toEqual({ id: 'c1', title: null, messageCount: 0, createdAt: 1, updatedAt: 1 });
  expect((await store.list({})).map(row => row.id)).toEqual(['c2', 'c1']);

  await store.rename({ id: first.id, title: 'Renamed' });
  expect((await store.list({})).map(row => [row.id, row.title, row.updatedAt])).toEqual([
    ['c1', 'Renamed', 3], ['c2', null, 2],
  ]);

  await store.remove({ id: second.id });
  await store.remove({ id: 'never-existed' });
  expect((await disk.open().list({})).map(row => row.id)).toEqual(['c1']);
  expect(disk.readsUnderLock).toEqual([true, true, false, true, false, true, true, false]);
});

test('upserts messages in place, preserves the first title, and refuses writes to a missing conversation', async () => {
  const store = memory().open();
  const { id: conversationId } = await store.create({});
  const first = { id: 'u1', role: 'user', content: 'Make it blue', createdAt: 11 };
  const revised = { ...first, content: 'Make it green' };
  const last = { id: 'u2', role: 'user', content: 'And bigger' };
  for (const message of [existingMessage, first, revised, last]) await store.saveMessage({ conversationId, message });

  expect(await store.loadMessages({ conversationId })).toEqual([existingMessage, revised, last]);
  expect((await store.list({}))[0]).toMatchObject({ title: 'Make it blue', messageCount: 3, createdAt: 1, updatedAt: 5 });
  await expect(Promise.resolve().then(() => store.saveMessage({ conversationId: 'ghost', message: first })))
    .rejects.toThrow('Conversation ghost does not exist.');
  await expect(Promise.resolve().then(() => store.rename({ id: 'ghost', title: 'Other' })))
    .rejects.toThrow('Conversation ghost does not exist.');
  expect(await store.loadMessages({ conversationId: 'ghost' })).toEqual([]);
});

test('a missing, unreadable, null or wrongly-shaped file lists no conversations or gaps', async () => {
  for (const input of [
    {}, { initial: '{', unreadable: true }, { initial: 'null' }, { initial: '[]' },
    { initial: '{"conversations":"nope","toolGaps":{}}' },
  ]) {
    const disk = memory(input);
    const store = disk.open();
    expect(await store.list({})).toEqual([]);
    expect(await store.listToolGaps({})).toEqual([]);
    expect(disk.writes()).toBe(0);
  }
});

test('drops undecodable gaps, replaces revisions newest-first, and bounds the list to 1–200 with default 100', async () => {
  const store = memory({ initial: JSON.stringify({
    conversations: [], toolGaps: [{ garbage: true }, gap('g0')],
  }) }).open();
  expect(await store.listToolGaps({})).toEqual([gap('g0')]);
  const revised = gap('g0', { gapLine: 'Tool gap: edit — no registered tool for it.' });
  await store.appendToolGap({ entry: gap('g1') });
  await store.appendToolGap({ entry: revised });
  expect(await store.listToolGaps({})).toEqual([revised, gap('g1')]);
  expect(await store.listToolGaps({}, { limit: 0 })).toEqual([revised]);

  const bulk = Array.from({ length: 205 }, (_, index) => gap(`bulk-${index}`));
  const history = memory({ initial: JSON.stringify({ conversations: [], toolGaps: bulk }) }).open();
  const newest = [...bulk].reverse();
  expect(await history.listToolGaps({}, { limit: 5000 })).toEqual(newest.slice(0, 200));
  expect(await history.listToolGaps({})).toEqual(newest.slice(0, 100));
  expect(await history.listToolGaps({}, { limit: NaN })).toEqual(newest.slice(0, 100));
});

test('an audit append retains only the latest 1,000 rows on disk', async () => {
  const bulk = Array.from({ length: 1000 }, (_, index) => gap(`bulk-${index}`));
  const disk = memory({ initial: JSON.stringify({ conversations: [], toolGaps: bulk }) });
  const latest = gap('latest');
  await disk.open().appendToolGap({ entry: latest });
  expect(disk.bytes()).toBe(JSON.stringify({ conversations: [], toolGaps: [...bulk.slice(1), latest] }));
});

test('reopens existing JSON on disk and preserves legacy keys, message fields and a manual title', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jini-json-conversations-'));
  const filePath = join(dir, 'chats.json');
  const file = createDurableJsonFile({
    ...createNodeDurableJsonPorts({}), filePath, notices: { prefix: 'Test', lockTimeout: () => 'Lock timed out' },
  });
  const open = () => createJsonConversationStore<Message>({ file, now: () => 20, newId: () => randomUUID() });
  const prior = { ...existingMessage, events: [{ type: 'text', text: 'An event' }] };
  const row = { id: 'legacy', title: 'Manual title', createdAt: 1, updatedAt: 10, messages: [prior] };
  const bytes = JSON.stringify({ conversations: [row], toolGaps: [] }, null, 2);
  try {
    writeFileSync(filePath, bytes);
    expect(await open().loadMessages({ conversationId: 'legacy' })).toEqual([prior]);
    expect(readFileSync(filePath, 'utf8')).toBe(bytes);

    const created = await open().create({});
    expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(created).toMatchObject({ title: null, messageCount: 0, createdAt: 20, updatedAt: 20 });
    const added = { id: 'user', role: 'user', content: 'New message' };
    await open().saveMessage({ conversationId: 'legacy', message: added });
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({
      conversations: [
        { ...row, updatedAt: 20, messages: [prior, added] },
        { id: created.id, title: null, createdAt: 20, updatedAt: 20, messages: [] },
      ],
      toolGaps: [],
    });
    expect(await open().loadMessages({ conversationId: 'legacy' })).toEqual([prior, added]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audit revisions survive transcript writes and deleting the conversation', async () => {
  const disk = memory();
  const store = disk.open();
  const { id: conversationId } = await store.create({});
  const original = gap('edit', { chatId: conversationId });
  const revision = { ...original, gapLine: 'Tool gap: edit — no registered tool for it.' };
  await store.appendToolGap({ entry: original });
  await store.saveMessage({ conversationId, message: existingMessage });
  await store.appendToolGap({ entry: revision });
  const message = { id: 'm2', role: 'user', content: 'Later message', createdAt: 12 };
  await store.saveMessage({ conversationId, message });

  const reopened = disk.open();
  expect(await reopened.listToolGaps({})).toEqual([revision]);
  expect(await reopened.loadMessages({ conversationId })).toEqual([existingMessage, message]);
  await reopened.remove({ id: conversationId });
  expect(await reopened.list({})).toEqual([]);
  expect(await reopened.listToolGaps({})).toEqual([revision]);
});
