import Database from 'better-sqlite3';
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { createTrashService, InMemoryTrashRepo } from '../../index.js';
import { RedirectValidationError } from '../../../redirects/types.js';
import { createRedirectTrashAdapter } from '../adapters/redirect.js';

test('BUG Q-JB01-9: restoring from Trash cannot activate a 501st wildcard redirect', async () => {
  const kernel = sqliteKernel<unknown>({ source: new Database(':memory:') });
  const at = '2026-11-28T00:00:00.000Z';
  const target = { workspaceId: 'ws', entityType: 'redirect', entityId: 'original', at };
  const actor = { principalId: 'owner' };
  try {
    await kernel.execute(sql`CREATE TABLE redirects (
      id TEXT PRIMARY KEY, workspace_id TEXT, match_type TEXT, from_pattern TEXT,
      status TEXT, version INTEGER, updated_at TEXT
    )`);
    await kernel.execute(sql`INSERT INTO redirects VALUES ('original', 'ws', 'wildcard', '/old/*', 'active', 1, ${at})`);
    const repo = new InMemoryTrashRepo({});
    const adapter = createRedirectTrashAdapter({ store: kernel, tables: { redirects: 'redirects', revisions: 'redirect_revisions', hits: 'redirect_hits' } });
    const trash = createTrashService({
      repo, adapters: new Map([['redirect', adapter]]), idGen: { newId: () => 'trash-original' },
      transaction: ({ work }) => kernel.transaction(work), entityPolicy: ({ entityType }) => entityType === 'redirect',
    }, { retentionDays: 30 });
    await trash.trash({ ...target, actor, display: { title: '/old/*' }, expectedVersion: 1 });
    expect((await repo.findByEntity(target))?.id).toBe('trash-original');

    await kernel.execute(sql`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 500)
      INSERT INTO redirects SELECT 'replacement-' || n, 'ws', 'wildcard', '/replacement-' || n || '/*', 'active', 1, ${at} FROM seq`);
    try { await trash.restore(target, { actor }); }
    catch (error) { if (!(error instanceof RedirectValidationError)) throw error; }

    expect(await kernel.query(sql`SELECT status FROM redirects WHERE id = 'original'`)).toEqual([{ status: 'disabled' }]);
    expect(await kernel.query(sql`SELECT count(*) AS count FROM redirects WHERE workspace_id = 'ws' AND match_type = 'wildcard' AND status = 'active'`)).toEqual([{ count: 500 }]);
    expect((await repo.findByEntity(target))?.id).toBe('trash-original');
  } finally { await kernel.close(); }
});
