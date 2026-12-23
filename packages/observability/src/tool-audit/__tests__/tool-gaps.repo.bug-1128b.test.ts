import { createRequire } from 'node:module';
import type { SQLInputValue } from 'node:sqlite';
import { Kysely, SqliteDialect } from 'kysely';
import { expect, it } from 'vitest';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import { createToolGapReader } from '../tool-gaps.repo.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

it('BUG Q-JB01-16: an undecodable audit row does not consume the tool-gap result limit', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = new Kysely<unknown>({ dialect: new SqliteDialect({ database: {
    close: () => {},
    prepare: sql => {
      const statement = sqlite.prepare(sql);
      return {
        reader: statement.columns().length > 0,
        all: params => statement.all(...(params as readonly SQLInputValue[])),
        run: params => statement.run(...(params as readonly SQLInputValue[])),
        iterate: params => statement.iterate(...(params as readonly SQLInputValue[])),
      };
    },
  } }) });
  const unexpected = (): never => { throw new Error('Unexpected storage operation'); };
  const kernel: StorageKernel<Kysely<unknown>> = {
    dialect: 'sqlite', transport: 'node:sqlite', ready: Promise.resolve(),
    capabilities: { interactiveTransactions: false, atomicBatch: false, transactionalDdl: false, backup: false },
    run: async fn => fn(db), transaction: unexpected, lockKey: unexpected,
    inTransaction: () => false, require: unexpected, backupTo: unexpected, close: () => db.destroy(),
  };
  try {
    sqlite.exec(`CREATE TABLE attempts (id INTEGER PRIMARY KEY, attempt_id TEXT, workspace_id TEXT,
      principal_id TEXT, tool_id TEXT, detail TEXT);
      INSERT INTO attempts VALUES (1, 'older', 'ws', 'owner', 'gap', 'valid'),
        (2, 'newer', 'ws', 'owner', 'gap', 'unreadable');`);
    const valid: ToolGapEntry = {
      type: 'tool_gap', id: 'older', at: '2026-01-02T00:00:00.000Z', site: 'site', chatId: 'chat',
      runId: 'run', provider: 'provider', toolUsed: 'Bash', summary: 'ls', gapLine: null,
    };
    const reader = createToolGapReader({ kernel, tables: { toolAttempts: 'attempts' },
      toolGapAuditId: 'gap', decodeToolGapEntry: ({ json }) => json === 'valid' ? valid : null });

    expect(await reader.list({ workspaceId: 'ws', principalId: 'owner' }, { limit: 1 })).toEqual([valid]);
  } finally {
    try { await db.destroy(); } finally { sqlite.close(); }
  }
});
