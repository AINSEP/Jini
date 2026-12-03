import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { SQLITE_CONVERSATION_MIGRATIONS, SQLITE_CONVERSATION_LEDGER_TABLE } from '../store/sql/migrations/index.js';

const connections: Database.Database[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) if (db.open) db.close();
});

it('registers a pinned TS migration and applies it once through the shared runner', async () => {
  const db = new Database(':memory:');
  connections.push(db);
  const kernel = sqliteKernel<unknown>({ source: db });
  const source = readFileSync(new URL('../store/sql/migrations/0001_daemon_conversations.ts', import.meta.url), 'utf8');
  const normalized = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  expect(SQLITE_CONVERSATION_MIGRATIONS.map(step => ({ id: step.id, checksum: step.checksum })))
    .toEqual([{ id: '0001_daemon_conversations', checksum: createHash('sha256').update(normalized).digest('hex') }]);
  const options = { ledgerTable: SQLITE_CONVERSATION_LEDGER_TABLE, historyCheck: 'ordered-prefix' as const };
  expect((await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, options)).applied).toEqual(['0001_daemon_conversations']);
  expect((await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, options)).applied).toEqual([]);
  expect(db.prepare(`SELECT id, checksum FROM ${SQLITE_CONVERSATION_LEDGER_TABLE}`).all())
    .toEqual(SQLITE_CONVERSATION_MIGRATIONS.map(({ id, checksum }) => ({ id, checksum })));
});
