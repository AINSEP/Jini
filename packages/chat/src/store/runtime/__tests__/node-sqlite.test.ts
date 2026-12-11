import { DatabaseSync } from 'node:sqlite';
import { buildKernel } from '@jini-ai/db/kernel';
import { NodeSqliteDialect } from '@jini-ai/db/kysely/node-sqlite';
import { Kysely } from 'kysely';
import { expect, it } from 'vitest';

import { ensureChatHistoryTables } from '../../sqlite/schema.js';
import { createChatHistoryStore } from '../chat-history-store.js';
import { createChatMaintenanceForKernel } from '../chat-maintenance.js';
import type { ChatDatabase } from '../kernel.js';

it('writes, reads, and sweeps chat history on a node:sqlite kernel', async () => {
  const db = new Kysely<ChatDatabase>({ dialect: new NodeSqliteDialect({ database: () => {
    const handle = new DatabaseSync(':memory:');
    ensureChatHistoryTables({ db: handle });
    return handle;
  } }) });
  const kernel = buildKernel({ driver: {
    dialect: 'sqlite',
    transport: 'node-sqlite',
    capabilities: { interactiveTransactions: true, atomicBatch: true, transactionalDdl: true, backup: false },
    ready: Promise.resolve(),
    base: db,
    oneConnection: true,
    begin: body => db.transaction().execute(body),
    lockKey: async () => {},
    close: () => db.destroy(),
  } });
  try {
    const scope = { scopeId: 'ws', ownerKind: 'guest', ownerId: 'guest-hash' } as const;
    const history = createChatHistoryStore({ kernel, scope, isDaemonRunId: () => false }, { now: () => 5 });
    await history.create({ id: 'gone', expiresAt: 10 });
    await history.create({ id: 'kept' });
    const message = { id: 'm', role: 'user', content: 'Hello', createdAt: 5 } as const;
    await history.appendMessage({ conversationId: 'gone', message });
    expect(await history.messages({ conversationId: 'gone' })).toEqual([message]);

    expect(await createChatMaintenanceForKernel({ kernel }).sweepExpired({ now: 10 })).toBe(1);
    expect(await kernel.run(handle => handle.selectFrom('ai_chats').select('id').execute())).toEqual([{ id: 'kept' }]);
    expect(await kernel.run(handle => handle.selectFrom('ai_chat_messages').select('id').execute())).toEqual([]);
  } finally {
    await kernel.close();
  }
});
