import type { MessagePreparationOptions } from '@jini-ai/core/chat-storage';
import type { Generated, Kysely } from 'kysely';
import type { JsonFileRead } from '@jini-ai/core/contracts/site/fs-durable-json';
import type { Clock } from '@jini-ai/core/primitives';
import type { ConversationStorePort } from '../../conversation-store.js';
import type { ConversationIdPort } from '../json.js';

export type Pad = Record<string, never>;
export type TranscriptMessage = { id: string; role: string; content: string };

export interface SqliteConversationDatabase {
  jini_daemon_conversations: {
    sequence: Generated<number>; id: string; title: string | null; created_at: number; updated_at: number;
  };
  jini_daemon_messages: { conversation_id: string; id: string; position: number; json: string };
  jini_daemon_tool_gaps: { sequence: Generated<number>; id: string; json: string };
  jini_daemon_conversation_imports: { source_id: string; conversations: number; messages: number; tool_gaps: number };
  jini_daemon_conversation_migrations: { id: string; checksum: string; applied_at: string };
}

export type LegacyConversationImportResult =
  | { status: 'missing' }
  | { status: 'imported' | 'already-imported'; conversations: number; messages: number; toolGaps: number };

export interface LegacyConversationImport {
  /** Stable across boots, even after the source file is archived. Changing it starts a different import. */
  sourceId: string;
  /** Read-only source access, invoked only if this source has no committed receipt. */
  readSnapshot: (required: Pad, optional?: Pad) => JsonFileRead | Promise<JsonFileRead>;
}

export interface SqliteConversationStore<Message> extends ConversationStorePort<Message> {
  /** Bootstrap operation: requires its own transaction; the host must stop legacy JSON writers first. */
  importLegacySnapshot(required: LegacyConversationImport, optional?: Pad): Promise<LegacyConversationImportResult>;
}

export type ConversationDatabase = Kysely<SqliteConversationDatabase>;
export interface SqliteConversationContext {
  run<T>(body: (db: ConversationDatabase) => Promise<T>): Promise<T>;
  transaction<T>(body: () => Promise<T>): Promise<T>;
  inTransaction(): boolean;
  now: Clock['nowMs'];
  newId: ConversationIdPort;
  preparation: MessagePreparationOptions;
}

export interface LegacyConversation {
  id: string; title: string | null; createdAt: number; updatedAt: number; messages: TranscriptMessage[];
}
export interface LegacySnapshot {
  conversations: LegacyConversation[];
  toolGaps: { id: string; json: string }[];
}
