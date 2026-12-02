import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { sql } from 'kysely';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import type { ChatDatabase } from '../../runtime/kernel.js';
import { RUN_DDL } from '../../runtime/__tests__/runtime-fixture.js';
import { createChatBulkDeletion } from '../bulk-deletion.js';
import { createSqlChatStore } from '../store.js';

const require = createRequire(new URL('../../../../../db/package.json', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const scope = { scopeId: 'ws', ownerKind: 'user', ownerId: 'alice' } as const;

it('measures PostgreSQL UTF-8 bytes including JSON columns only for eligible owned chats', async () => {
  const kernel = openPgliteKernel<ChatDatabase>({ PGlite });
  try {
    const ddl = readFileSync(new URL('../../__tests__/pg-schema.sql', import.meta.url), 'utf8') + RUN_DDL;
    for (const statement of ddl.split(';').map(text => text.trim()).filter(Boolean)) {
      await kernel.execute(sql.raw(statement));
    }
    const store = createSqlChatStore({ kernel, scope, clock: { nowMs: () => 7 } });
    const foreign = createSqlChatStore({ kernel, scope: { ...scope, ownerId: 'bob' }, clock: { nowMs: () => 7 } });
    await store.create({ id: 'old', title: 'Old' });
    await store.create({ id: 'pinned', title: 'Pinned' });
    await foreign.create({ id: 'foreign', title: 'Foreign' });
    await store.updateConversation({ id: 'pinned', pinned: true });
    await store.appendMessage({ conversationId: 'old', message: {
      id: 'unicode', role: 'assistant', content: 'é🙂', events: [], attachments: [],
    } });
    await store.appendMessage({ conversationId: 'old', message: { id: 'plain', role: 'user', content: 'A' } });
    await store.appendMessage({ conversationId: 'pinned', message: { id: 'retained', role: 'user', content: 'excluded' } });
    await foreign.appendMessage({ conversationId: 'foreign', message: { id: 'other', role: 'user', content: 'excluded' } });
    const bulk = createChatBulkDeletion({ kernel, scope, now: () => 7, openConversations: async () => new Set<string>() });
    // Six UTF-8 bytes, two bytes for each [] JSON column, and one ASCII byte.
    expect(await bulk.preview({ before: 10 })).toEqual({ ids: ['old'], count: 1, bytes: 11, before: 10,
      kept: [{ id: 'pinned', title: 'Pinned', reason: 'pinned' }],
    });
    expect(await bulk.apply({ ids: ['old'], before: 10 })).toEqual({ deleted: ['old'], kept: [] });
    expect(await store.get({ id: 'old' })).toBeNull();
    expect(await store.messages({ conversationId: 'old' })).toEqual([]);
    expect(await store.messages({ conversationId: 'pinned' })).toEqual([
      { id: 'retained', role: 'user', content: 'excluded', createdAt: 7 },
    ]);
    expect(await foreign.messages({ conversationId: 'foreign' })).toEqual([
      { id: 'other', role: 'user', content: 'excluded', createdAt: 7 },
    ]);
  } finally { await kernel.close(); }
});
