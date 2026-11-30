import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import type { ChatDatabase } from '../../runtime/kernel.js';
import { RUN_DDL } from '../../runtime/__tests__/runtime-fixture.js';
import { createChatBulkDeletion } from '../bulk-deletion.js';
import { createSqlChatStore } from '../store.js';

it('measures PostgreSQL cleanup bytes as UTF-8 rather than character count and deletes the previewed chat', async () => {
  const { PGlite } = createRequire(new URL('../../../../../db/package.json', import.meta.url))('@electric-sql/pglite');
  const kernel = openPgliteKernel<ChatDatabase>({ PGlite });
  try {
    const ddl = readFileSync(new URL('../../__tests__/pg-schema.sql', import.meta.url), 'utf8') + RUN_DDL.replaceAll('INTEGER', 'BIGINT');
    for (const statement of ddl.split(';').map(text => text.trim()).filter(Boolean)) await kernel.execute(sql.raw(statement));
    const scope = { scopeId: 'workspace', ownerKind: 'user', ownerId: 'owner' } as const;
    const store = createSqlChatStore({ kernel, scope, clock: { nowMs: () => 1 } });
    await store.create({ id: 'old', title: 'Old' });
    await store.appendMessage({ conversationId: 'old', message: { id: 'm', role: 'user', content: 'café 😀' } });
    const bulk = createChatBulkDeletion({ kernel, scope, now: () => 1, openConversations: async () => new Set<string>() });
    expect(await bulk.preview({ before: 10 })).toEqual({ ids: ['old'], count: 1, bytes: 10, before: 10, kept: [] });
    expect(await bulk.apply({ ids: ['old'], before: 10 })).toEqual({ deleted: ['old'], kept: [] });
    expect(await store.get({ id: 'old' })).toBeNull();
  } finally { await kernel.close(); }
});
