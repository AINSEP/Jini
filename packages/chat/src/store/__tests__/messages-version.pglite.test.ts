import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { CHAT_MESSAGES_VERSION_STATEMENTS } from '../pglite/index.js';
import { pgliteFixture } from './pg-fixtures.js';

const scope = { scopeId: 's', ownerKind: 'user' as const, ownerId: 'u' };
const message = { id: 'm1', role: 'user' as const, content: 'first' };

test('a migrated database that already holds chats bumps one counter on every message write', async () => {
  const fixture = await pgliteFixture();
  try {
    const store = fixture.make(scope);
    await store.create({ id: 'c' });
    await store.appendMessage({ conversationId: 'c', message });
    const version = async () => (await store.messagesVersion!({ conversationId: 'c' }))!;
    // Not migrated yet: the older, content-free version still answers.
    const unmigrated = await version();
    for (let run = 0; run < 2; run += 1) {
      for (const statement of CHAT_MESSAGES_VERSION_STATEMENTS) await fixture.kernel.execute(sql.raw(statement));
    }
    const seen = [unmigrated, await version()];
    expect(seen[1]).toBe('0');
    const writes = [
      () => store.appendMessage({ conversationId: 'c', message: { id: 'm2', role: 'assistant', content: 'second' } }),
      () => store.appendMessage({ conversationId: 'c', message: { ...message, content: 'edited' } }),
      () => fixture.kernel.execute(sql`UPDATE ai_chat_messages SET run_status = 'failed' WHERE id = 'm2'`),
      () => fixture.deleteMessage('m1'),
    ];
    for (const write of writes) {
      await write();
      seen.push(await version());
    }
    expect(seen.slice(1)).toEqual(['0', '1', '2', '3', '4']);
    expect(await fixture.make({ ...scope, ownerId: 'other' }).messagesVersion!({ conversationId: 'c' })).toBeNull();
    await store.delete({ id: 'c' });
    expect(await store.messagesVersion!({ conversationId: 'c' })).toBeNull();
  } finally {
    await fixture.close();
  }
});
