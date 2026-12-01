import { expect, it, vi } from 'vitest';
import { sqliteFixture, twoSqliteConnections } from './fixtures.js';
import { sqliteConnectionOf } from '@jini-ai/db/kernel/sqlite';

const scope = { scopeId: 'fixture-scope', ownerKind: 'user', ownerId: 'alice' } as const;

it('SQLite read instrumentation distinguishes a missing row from a returned row', async () => {
  const f = await sqliteFixture();
  try {
    const connection = sqliteConnectionOf({ kernel: f.kernel });
    if (!connection) throw new Error('fixture did not retain its SQLite connection');
    // sqliteFixture opens better-sqlite3, whose single-row read extends the kernel's minimal statement port.
    const select = connection.prepare('SELECT * FROM guard WHERE id = ?') as ReturnType<typeof connection.prepare> & { get(id: string): unknown };
    const before = f.readCount();
    f.resetReadRows();
    const missing = select.get('missing');
    expect(missing).toBeUndefined();
    expect(f.readRows()).toBe(0);
    expect(f.readCount()).toBe(before + 1);
    await f.kernel.run(db => db.insertInto('guard').values({ id: 'present', settled: 1 }).execute());
    const afterWrite = f.readCount();
    f.resetReadRows();
    const found = select.get('present');
    expect(found).toEqual({ id: 'present', settled: 1 });
    expect(f.readRows()).toBe(1);
    expect(f.readCount()).toBe(afterWrite + 1);
  } finally { await f.close(); }
});

it('borrowed connection fixtures share writes and deletion while only the owner closes the database', async () => {
  const f = await twoSqliteConnections();
  const now = vi.spyOn(Date, 'now').mockReturnValue(123);
  try {
    // A borrowed facade must not release the connection owned by the paired fixture.
    await f.a.close();
    await f.b.close();
    const a = f.a.make(scope, { nowMs: () => 123 });
    const b = f.b.make(scope);
    await a.create({ id: 'conversation' });
    await a.appendMessage({ conversationId: 'conversation', message: { id: 'first', role: 'user', content: 'keep' } });
    await b.appendMessage({ conversationId: 'conversation', message: { id: 'second', role: 'assistant', content: 'remove' } });
    expect(await f.a.messageCount()).toBe(2);
    expect(await f.b.messageCount()).toBe(2);
    await f.b.deleteMessage('second');
    expect((await a.messages({ conversationId: 'conversation' })).map(message => message.id)).toEqual(['first']);
    expect(await f.a.messageCount()).toBe(1);
    await f.a.deleteMessage('first');
    expect(await b.messages({ conversationId: 'conversation' })).toEqual([]);
    expect(await f.b.messageCount()).toBe(0);
    f.a.resetReadRows();
    f.b.resetReadRows();
    // Paired fixtures deliberately do not instrument query volume.
    expect([f.a.readCount(), f.b.readCount(), f.a.readRows(), f.b.readRows()]).toEqual([0, 0, 0, 0]);
  } finally {
    try { await f.close(); } finally { now.mockRestore(); }
  }
});
