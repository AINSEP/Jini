import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import { sql } from '../sql/kysely.js';
import type { Kysely } from 'kysely';
import type { ChatDatabase } from '../sql/tables.js';
import type { ChatHistoryCompactionResult, ChatHistoryMaintenance } from '../ports.js';
import { createSqliteChatMaintenance } from '../sqlite/borrowed-kernel.js';
import { createPgliteChatMaintenance } from '../pglite/index.js';
import { createPostgresChatMaintenance } from '../postgres/index.js';
import { compactAttemptBases, compactChatEvents } from './compact-events.js';
import type { ChatKernel } from './kernel.js';

/**
 * Privileged expiry maintenance for whichever dialect the host's borrowed chat kernel uses,
 * selected by its transport. Maintenance authority stays at composition time: hand the result to
 * `sweepExpiredChats`/`startChatExpirySweep`, never to an owner-scoped store, so no request
 * handler can sweep other owners. The selected adapter still validates the dialect.
 * @param optional.historyCompaction Compact finished chats' stored history automatically
 *   (default `true`). When on, the result carries `compactFinishedRuns`, which
 *   `startChatExpirySweep` runs once per process start: it rewrites every finished message's
 *   `events_json` (and durable attempts' base copies) into the persisted form, one row at a time,
 *   and never touches a queued or running row. Turning this off makes the app's memory and
 *   database grow substantially on long, screenshot-heavy chats; see `HISTORY_COMPACTION_INFO`.
 * @throws ChatStoreError invalid-input when the kernel's dialect does not match its transport.
 * @complexity O(1); no I/O at construction.
 */
export function createChatMaintenanceForKernel<DB extends ChatDatabase>(
  { kernel }: { kernel: StorageKernel<Kysely<DB>, DB> },
  { historyCompaction = true }: { readonly historyCompaction?: boolean } = {},
): ChatHistoryMaintenance {
  const expiry = dialectMaintenance({ kernel });
  if (!historyCompaction) return expiry;
  return {
    sweepExpired: (required, optional) => expiry.sweepExpired(required, optional),
    compactFinishedRuns: (_required, optional = {}) => compactFinishedRuns({ kernel }, optional),
  };
}

function dialectMaintenance<DB extends ChatDatabase>({ kernel }: { kernel: StorageKernel<Kysely<DB>, DB> }) {
  if (kernel.transport === 'better-sqlite3') return createSqliteChatMaintenance({ kernel });
  if (kernel.transport === 'pglite' || kernel.transport === 'pglite-socket') return createPgliteChatMaintenance({ kernel });
  return createPostgresChatMaintenance({ kernel });
}

/** Messages first, then attempt base copies when the host has durable runs (the table exists). */
async function compactFinishedRuns<DB extends ChatDatabase>(
  { kernel }: { kernel: StorageKernel<Kysely<DB>, DB> },
  { signal }: { readonly signal?: AbortSignal },
): Promise<ChatHistoryCompactionResult> {
  const messages = await compactChatEvents({ kernel }, signal ? { signal } : {});
  if (signal?.aborted || !await hasAttemptTable({ kernel })) return messages;
  // Only reached once the table is known to exist, so the runtime table type holds.
  const attempts = await compactAttemptBases({ kernel: kernel as unknown as ChatKernel }, signal ? { signal } : {});
  return {
    scanned: messages.scanned + attempts.scanned, rewritten: messages.rewritten + attempts.rewritten,
    skipped: messages.skipped + attempts.skipped,
    charsBefore: messages.charsBefore + attempts.charsBefore, charsAfter: messages.charsAfter + attempts.charsAfter,
  };
}

/** Whether `assistant_run_attempts` exists: hosts without durable runs never create it. */
async function hasAttemptTable<DB extends ChatDatabase>({ kernel }: { kernel: StorageKernel<Kysely<DB>, DB> }) {
  const query = kernel.dialect === 'sqlite'
    ? sql<{ present: unknown }>`select 1 as present from sqlite_master where type = 'table' and name = 'assistant_run_attempts'`
    : sql<{ present: unknown }>`select 1 as present where to_regclass('assistant_run_attempts') is not null`;
  const { rows } = await kernel.run(db => query.execute(db));
  return rows.length > 0;
}
