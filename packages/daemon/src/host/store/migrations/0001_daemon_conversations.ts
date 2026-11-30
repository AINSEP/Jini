import { sql, type Kysely } from 'kysely';
import type { MigrationStep, StorageKernel } from '@jini-ai/core/contracts/storage';

/**
 * Daemon transcripts deliberately store the complete host-owned message JSON. The chat SQL store
 * projects a different contract and cannot preserve the daemon's resume/event fields or tool gaps.
 * DDL stays in this pinned TS step so changes cannot bypass ADR-066 history checks.
 */
const SCHEMA = `
CREATE TABLE jini_daemon_conversations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, title TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX jini_daemon_conversation_order ON jini_daemon_conversations(updated_at DESC, sequence);
CREATE TABLE jini_daemon_messages (
  conversation_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, json TEXT NOT NULL,
  PRIMARY KEY (conversation_id, id), UNIQUE (conversation_id, position),
  FOREIGN KEY (conversation_id) REFERENCES jini_daemon_conversations(id) ON DELETE CASCADE
);
CREATE TABLE jini_daemon_tool_gaps (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL
);
CREATE TABLE jini_daemon_conversation_imports (
  source_id TEXT PRIMARY KEY NOT NULL, conversations INTEGER NOT NULL,
  messages INTEGER NOT NULL, tool_gaps INTEGER NOT NULL
);
`;

export function daemonConversationsV1(
  { checksum }: { checksum: string }, _optional: Record<string, never> = {},
): MigrationStep<StorageKernel<Kysely<unknown>, unknown>> {
  return {
    id: '0001_daemon_conversations', checksum,
    async up(kernel) {
      // There are no embedded semicolons, so each part is one statement for Kysely.
      for (const statement of SCHEMA.split(';').filter(part => part.trim())) {
        await kernel.run(db => sql.raw(statement).execute(db));
      }
    },
  };
}
