import Database from 'better-sqlite3';
import { afterEach } from 'vitest';
import { sqliteKernel, type SqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import {
  createSqliteConversationStore, SQLITE_CONVERSATION_MIGRATIONS, SQLITE_CONVERSATION_LEDGER_TABLE,
  type SqliteConversationDatabase, type SqliteConversationStore,
} from '../store/sql/sqlite.js';

export interface Message {
  id: string; role: string; content: string;
  resumable?: boolean; lastRunEventId?: string;
  events?: readonly unknown[]; attachments?: readonly unknown[];
  extension?: { nested: readonly unknown[] };
}

export interface ConversationConnection<DB extends SqliteConversationDatabase = SqliteConversationDatabase> {
  db: Database.Database;
  kernel: SqliteKernel<DB>;
}

export interface ConversationFixture extends ConversationConnection {
  store: SqliteConversationStore<Message>;
  now: () => number;
  newId: () => string;
}

export interface ConversationSnapshot {
  conversations: {
    id: string; title: string | null; createdAt: number; updatedAt: number; messages: Message[];
  }[];
  toolGaps: ToolGapEntry[];
}

const connections: Database.Database[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) if (db.open) db.close();
});

export function connection<DB extends SqliteConversationDatabase = SqliteConversationDatabase>(
  _required: Record<string, never>,
): ConversationConnection<DB> {
  const db = new Database(':memory:');
  connections.push(db);
  return { db, kernel: sqliteKernel<DB>({ source: db }) };
}

export async function fixture(_required: Record<string, never>): Promise<ConversationFixture> {
  const { db, kernel } = connection({});
  let timestamp = 100;
  let ids = 0;
  const now = () => ++timestamp;
  const newId = () => `c${++ids}`;
  await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, {
    ledgerTable: SQLITE_CONVERSATION_LEDGER_TABLE, historyCheck: 'ordered-prefix',
  });
  const store = await createSqliteConversationStore<Message>({ kernel, now, newId });
  return { db, kernel, store, now, newId };
}

export function gap({ id }: { id: string }): ToolGapEntry {
  return { id, type: 'tool_gap', at: '2026-11-29T00:00:00.000Z', site: 'workspace',
    chatId: 'legacy', runId: 'run', provider: 'agent', toolUsed: 'read_file',
    summary: 'Tool unavailable', gapLine: null };
}

export function snapshot(_required: Record<string, never>): ConversationSnapshot {
  const messages: Message[] = [
    { id: 'm1', role: 'user', content: 'original\nrequest', attachments: [{ path: '/upload', kind: 'file' }] },
    { id: 'm2', role: 'assistant', content: 'partial', resumable: true, lastRunEventId: 'event-42',
      events: [{ type: 'tool_use', id: 't', input: { path: '/file' } }], extension: { nested: [null, false, 0, ''] } },
  ];
  return { conversations: [
    { id: 'legacy', title: 'Original title', createdAt: 12, updatedAt: 34, messages },
    { id: 'blank', title: null, createdAt: 35, updatedAt: 35, messages: [] },
  ], toolGaps: [gap({ id: 'g1' })] };
}
