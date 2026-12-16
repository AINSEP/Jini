import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { sql, type Kysely } from 'kysely';
import { PERSISTED_RAW_LINE_CHARS, persistedEvents } from '../../core/persisted-events.js';
import { chatKernelTables } from '../sql/boundary.js';
import type { ChatDatabase } from '../sql/tables.js';

/**
 * @file One-time rewrite of stored `events_json` into the persisted form (`core/persisted-events.ts`).
 *
 * Rows written before that projection existed keep their raw chunk runs, oversized raw lines and
 * multi-MB tool inputs until something rewrites them; a settled row never is. A host runs this
 * once, as a migration or at boot, and may run it again: a compacted row projects to itself and is
 * not written twice.
 *
 * Memory: message ids are paged by keyset with no payload, then each candidate row's
 * `events_json` is read, parsed and rewritten alone, so the peak is one row (the largest stored
 * turn), not the database. Rows of an active run (queued/running) are skipped: their ledger
 * writes the persisted form itself, and a rewrite here would race its checkpoint CAS. Each write
 * is guarded by the length read, so a concurrent writer wins and the row is counted as skipped.
 */

export interface CompactChatEventsResult {
  /** Rows whose `events_json` was long enough to hold something to compact. */
  readonly scanned: number;
  readonly rewritten: number;
  /** Rows of an active run, rows changed by another writer meanwhile, and unparseable rows. */
  readonly skipped: number;
  /** `length(events_json)` summed over rewritten rows, before and after (SQL characters). */
  readonly charsBefore: number;
  readonly charsAfter: number;
}

const ACTIVE = ['queued', 'running'] as const;

function parsedEvents(json: string): AgentEvent[] | undefined {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value as AgentEvent[] : undefined;
  } catch { return undefined; }
}

/**
 * Rewrite every stored message's events into the persisted form, in bounded batches.
 * Privileged: it spans every owner, so call it from host composition, never a request handler.
 * @param optional.batchSize Ids read per metadata page (default 200).
 * @complexity O(rows) metadata reads plus O(bytes) of one row at a time; idempotent.
 */
export async function compactChatEvents<DB extends ChatDatabase>(
  { kernel: hostKernel }: { kernel: StorageKernel<Kysely<DB>, DB> },
  optional: { readonly batchSize?: number } = {},
): Promise<CompactChatEventsResult> {
  const kernel = chatKernelTables({ kernel: hostKernel });
  const batchSize = Math.max(1, optional.batchSize ?? 200);
  let cursor = '';
  let scanned = 0, rewritten = 0, skipped = 0, charsBefore = 0, charsAfter = 0;
  for (;;) {
    // A row no longer than the raw-line limit holds no chunk, no long raw line and no input over
    // the 64 KiB limit, so it is never fetched.
    const page = await kernel.run(db => db.selectFrom('ai_chat_messages')
      .select(['id', 'run_status', sql<number>`length(events_json)`.as('length')])
      .where('id', '>', cursor)
      .where(sql<boolean>`length(events_json) > ${PERSISTED_RAW_LINE_CHARS}`)
      .orderBy('id').limit(batchSize).execute());
    if (page.length === 0) break;
    cursor = page.at(-1)!.id;
    for (const row of page) {
      scanned++;
      if ((ACTIVE as readonly (string | null)[]).includes(row.run_status)) { skipped++; continue; }
      const outcome = await compactRow({ kernel, id: row.id, length: Number(row.length) });
      if (outcome === 'skipped') skipped++;
      else if (outcome) { rewritten++; charsBefore += Number(row.length); charsAfter += outcome.length; }
    }
  }
  return { scanned, rewritten, skipped, charsBefore, charsAfter };
}

/** Rewrite one row if its projection differs. Undefined: already compact. */
async function compactRow({ kernel, id, length }: { kernel: StorageKernel<Kysely<ChatDatabase>, ChatDatabase>; id: string; length: number }) {
  const current = await kernel.run(db => db.selectFrom('ai_chat_messages').select('events_json')
    .where('id', '=', id).executeTakeFirst());
  const events = current?.events_json ? parsedEvents(current.events_json) : undefined;
  if (!events) return 'skipped' as const;
  const compacted = persistedEvents(events);
  if (compacted === events) return undefined;
  const json = JSON.stringify(compacted);
  const result = await kernel.run(db => db.updateTable('ai_chat_messages').set({ events_json: json })
    .where('id', '=', id)
    .where(sql<boolean>`length(events_json) = ${length}`)
    .where(eb => eb.or([eb('run_status', 'is', null), eb('run_status', 'not in', ACTIVE)]))
    .returning(sql<number>`length(events_json)`.as('length')).executeTakeFirst());
  return result ? { length: Number(result.length) } : 'skipped' as const;
}
