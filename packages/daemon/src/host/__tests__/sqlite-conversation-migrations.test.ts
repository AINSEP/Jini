import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { runMigrations } from '@jini-ai/db/migrate';
import {
  createSqliteConversationStore, SQLITE_CONVERSATION_MIGRATIONS, SQLITE_CONVERSATION_LEDGER_TABLE,
  type SqliteConversationDatabase,
} from '../store/sqlite.js';
import { connection, fixture, type Message } from './sqlite-conversation-fixture.js';

it('registers a pinned TS migration and applies it once through the shared runner', async () => {
  const { kernel, db } = connection({});
  const source = readFileSync(new URL('../store/migrations/0001_daemon_conversations.ts', import.meta.url), 'utf8');
  const normalized = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  expect(SQLITE_CONVERSATION_MIGRATIONS.map(step => ({ id: step.id, checksum: step.checksum })))
    .toEqual([{ id: '0001_daemon_conversations', checksum: createHash('sha256').update(normalized).digest('hex') }]);
  const options = { ledgerTable: SQLITE_CONVERSATION_LEDGER_TABLE, historyCheck: 'ordered-prefix' as const };
  expect((await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, options)).applied).toEqual(['0001_daemon_conversations']);
  expect((await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, options)).applied).toEqual([]);
  expect(db.prepare(`SELECT id, checksum FROM ${SQLITE_CONVERSATION_LEDGER_TABLE}`).all())
    .toEqual(SQLITE_CONVERSATION_MIGRATIONS.map(({ id, checksum }) => ({ id, checksum })));
});

it('requires migrated schema and refuses mismatched history without issuing setup DDL', async () => {
  const { db, kernel } = connection({});
  const input = { kernel, now: () => 1, newId: () => 'id' };
  await expect(createSqliteConversationStore<Message>(input)).rejects.toThrow('Conversation database is not migrated.');
  expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([]);
  const migrated = await fixture({});
  migrated.db.prepare(`UPDATE ${SQLITE_CONVERSATION_LEDGER_TABLE} SET checksum = ?`).run('changed');
  await expect(createSqliteConversationStore<Message>({ ...input, kernel: migrated.kernel }))
    .rejects.toThrow('Conversation migration history does not match this runtime.');
  expect(migrated.db.open).toBe(true);
});

it('awaits readiness, rejects other transports, and keeps the borrowed kernel open', async () => {
  const { kernel, db, now, newId } = await fixture({});
  let release!: () => void;
  const run = vi.spyOn(kernel, 'run');
  let closes = 0;
  const borrowed = { ...kernel, ready: new Promise<void>(resolve => { release = resolve; }),
    close: async () => { closes++; },
  };
  const pending = createSqliteConversationStore<Message>({ kernel: borrowed, now, newId });
  await Promise.resolve();
  expect(run).not.toHaveBeenCalled();
  release();
  const store = await pending;
  await store.create({});
  expect(closes).toBe(0);
  expect(db.open).toBe(true);
  await expect(createSqliteConversationStore<Message>({ kernel: { ...kernel, dialect: 'postgres' }, now, newId }))
    .rejects.toThrow('Conversation storage requires a SQLite better-sqlite3 kernel.');
  await expect(createSqliteConversationStore<Message>({ kernel: { ...kernel, transport: 'pglite' }, now, newId }))
    .rejects.toThrow('Conversation storage requires a SQLite better-sqlite3 kernel.');
  const failure = new Error('Host migration failed');
  await expect(createSqliteConversationStore<Message>({ kernel: { ...kernel, ready: Promise.reject(failure) }, now, newId }))
    .rejects.toBe(failure);
});

it.each([
  ['jini_daemon_conversations', 'title'], ['jini_daemon_messages', 'json'],
  ['jini_daemon_tool_gaps', 'sequence'], ['jini_daemon_conversation_imports', 'messages'],
])('refuses missing required columns in %s even with matching migration history', async (table, column) => {
  const { kernel, db, now, newId } = await fixture({});
  db.exec(`ALTER TABLE ${table} RENAME COLUMN ${column} TO damaged_column`);
  await expect(createSqliteConversationStore<Message>({ kernel, now, newId }))
    .rejects.toThrow('Conversation database tables are missing or incomplete.');
});

it('accepts a host kernel with extra tables and preserves the public package subpath', async () => {
  interface HostDatabase extends SqliteConversationDatabase { host_configuration: { key: string; value: string } }
  const { kernel } = connection<HostDatabase>({});
  await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, { ledgerTable: SQLITE_CONVERSATION_LEDGER_TABLE });
  const store = await createSqliteConversationStore<Message, HostDatabase>({ kernel, now: () => 1, newId: () => 'host-chat' });
  expect(await store.create({})).toEqual({ id: 'host-chat', title: null, messageCount: 0, createdAt: 1, updatedAt: 1 });
  const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  expect(manifest.exports['./host/store/sqlite']).toEqual({
    types: './dist/host/store/sqlite.d.ts', import: './dist/host/store/sqlite.js', default: './dist/host/store/sqlite.js',
  });
  expect(manifest.jini.entries['./host/store/sqlite']).toBe('node');
});
