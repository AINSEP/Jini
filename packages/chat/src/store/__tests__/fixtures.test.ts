import { expect, it } from 'vitest';
import { sqliteConnectionOf } from '@jini-ai/db/kernel/sqlite';
import { sqliteFixture, twoSqliteConnections } from './fixtures.js';

const scope = { scopeId: 'fixture-contract', ownerKind: 'user', ownerId: 'alice' } as const;

it('counts a missing single-row read as a read but not as a returned row', async () => {
  const f = await sqliteFixture();
  try {
    const reads = f.readCount();
    f.resetReadRows();
    const db = sqliteConnectionOf({ kernel: f.kernel });
    if (!db) throw new Error('SQLite fixture lost its borrowed connection');
    const statement = db.prepare('SELECT id FROM ai_chat_messages WHERE id = ?');
    // The kernel exposes its minimal port; this real-driver fixture also supports get.
    if (!('get' in statement) || typeof statement.get !== 'function') throw new Error('SQLite fixture lost its single-row reader');
    const missing = statement.get('absent');
    expect(missing).toBeUndefined();
    expect(f.readCount()).toBe(reads + 1);
    expect(f.readRows()).toBe(0);
    expect(await f.messageCount()).toBe(0);
    expect(f.readCount()).toBe(reads + 2);
    expect(f.readRows()).toBe(1);
    f.resetReadRows();
    expect(f.readRows()).toBe(0);
    expect(f.readCount()).toBe(reads + 2);
  } finally { await f.close(); }
});

it('deletes through either fixture connection and leaves the other message visible on both', async () => {
  const pair = await twoSqliteConnections();
  try {
    const a = pair.a.make(scope, { nowMs: () => 123 });
    const b = pair.b.make(scope, { nowMs: () => 456 });
    await a.create({ id: 'c' });
    for (const id of ['remove-a', 'remove-b', 'keep']) await a.appendMessage({ conversationId: 'c', message: { id, role: 'user', content: id } });
    expect(await pair.a.messageCount()).toBe(3);
    expect(await pair.b.messageCount()).toBe(3);
    await pair.a.deleteMessage('remove-a');
    await pair.b.deleteMessage('remove-b');
    expect(await pair.a.messageCount()).toBe(1);
    expect(await pair.b.messageCount()).toBe(1);
    expect((await a.messages({ conversationId: 'c' })).map(m => [m.id, m.content])).toEqual([['keep', 'keep']]);
    expect((await b.messages({ conversationId: 'c' })).map(m => [m.id, m.content])).toEqual([['keep', 'keep']]);
    // Individual fixtures borrow their connections; only the pair owns disposal.
    await pair.a.close(); await pair.b.close();
    expect((await b.get({ id: 'c' }))?.createdAt).toBe(123);
  } finally { await pair.close(); }
});
