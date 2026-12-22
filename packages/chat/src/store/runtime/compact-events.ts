import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { sql, type Kysely } from 'kysely';
import { PERSISTED_RAW_LINE_CHARS, persistedEvents } from '../../core/persisted-events.js';
import { chatKernelTables } from '../sql/boundary.js';
import { nextUpdatedAt } from '../sql/store-rows.js';
import type { ChatDatabase } from '../sql/tables.js';
import type { ChatKernel, ChatDatabase as RuntimeTables } from './kernel.js';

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

type Tally = { -readonly [K in keyof CompactChatEventsResult]: CompactChatEventsResult[K] };
const emptyTally = (): Tally => ({ scanned: 0, rewritten: 0, skipped: 0, charsBefore: 0, charsAfter: 0 });

/** One candidate row of a metadata page: its key, its message's run status and its stored length. */
interface Candidate { readonly id: string; readonly runStatus: string | null; readonly length: unknown }
type RowOutcome = { length: number } | 'skipped' | undefined;

/** Compact one metadata page's rows one at a time, counting each outcome into `tally`.
 * An aborted `signal` stops it before the next row; the row in flight still finishes. */
async function compactPage(
  { tally, page, signal }: { tally: Tally; page: readonly Candidate[]; signal?: AbortSignal | undefined },
  compact: (id: string) => Promise<RowOutcome>,
): Promise<void> {
  for (const row of page) {
    if (signal?.aborted) return;
    tally.scanned++;
    if ((ACTIVE as readonly (string | null)[]).includes(row.runStatus)) { tally.skipped++; continue; }
    const outcome = await compact(row.id);
    if (outcome === 'skipped') tally.skipped++;
    else if (outcome) { tally.rewritten++; tally.charsBefore += Number(row.length); tally.charsAfter += outcome.length; }
  }
}

/**
 * Rewrite every stored message's events into the persisted form, in bounded batches.
 * Privileged: it spans every owner, so call it from host composition, never a request handler.
 * @param optional.batchSize Ids read per metadata page (default 200).
 * @param optional.now Clock stamped on a rewritten row's change marker (default `Date.now`).
 * @param optional.signal Stops the pass between rows; the totals then cover the rows done so far.
 * @complexity O(rows) metadata reads plus O(bytes) of one row at a time; idempotent.
 */
export async function compactChatEvents<DB extends ChatDatabase>(
  { kernel: hostKernel }: { kernel: StorageKernel<Kysely<DB>, DB> },
  optional: { readonly batchSize?: number; readonly signal?: AbortSignal; readonly now?: () => number } = {},
): Promise<CompactChatEventsResult> {
  const now = optional.now ?? Date.now;
  const kernel = chatKernelTables({ kernel: hostKernel });
  const batchSize = Math.max(1, optional.batchSize ?? 200);
  let cursor = '';
  const tally = emptyTally();
  while (!optional.signal?.aborted) {
    // A row no longer than the raw-line limit holds no chunk, no long raw line and no input over
    // the 64 KiB limit, so it is never fetched.
    const page = await kernel.run(db => db.selectFrom('ai_chat_messages')
      .select(['id', 'run_status', sql<number>`length(events_json)`.as('length')])
      .where('id', '>', cursor)
      .where(sql<boolean>`length(events_json) > ${PERSISTED_RAW_LINE_CHARS}`)
      .orderBy('id').limit(batchSize).execute());
    if (page.length === 0) break;
    cursor = page.at(-1)!.id;
    await compactPage({ tally, signal: optional.signal, page: page.map(row => ({ id: row.id, runStatus: row.run_status, length: row.length })) },
      id => compactRow({ kernel, id, now }));
  }
  return tally;
}

/** The persisted form of one stored events array: undefined when already compact, `skipped` when
 * it is not a parseable array (a later read treats it as no events; rewriting would invent data). */
function compactedJson(json: string | null | undefined): string | undefined | 'skipped' {
  const events = json ? parsedEvents(json) : undefined;
  if (!events) return 'skipped';
  const compacted = persistedEvents(events);
  return compacted === events ? undefined : JSON.stringify(compacted);
}

/**
 * Rewrite one row if its projection differs. Undefined: already compact. The read and the write
 * are one transaction, and the write also requires the stored value to be exactly the one read:
 * a length check alone lets a same-length rewrite by a concurrent writer be overwritten.
 */
async function compactRow({ kernel, id, now }: { kernel: StorageKernel<Kysely<ChatDatabase>, ChatDatabase>; id: string; now: () => number }) {
  return kernel.transaction(async () => {
    const current = await kernel.run(db => db.selectFrom('ai_chat_messages').select('events_json')
      .where('id', '=', id).executeTakeFirst());
    const json = compactedJson(current?.events_json);
    if (json === undefined || json === 'skipped') return json;
    const result = await kernel.run(db => db.updateTable('ai_chat_messages')
      .set({ events_json: json, updated_at: nextUpdatedAt({ dialect: kernel.dialect, at: now() }) })
      .where('id', '=', id)
      .where('events_json', '=', current!.events_json!)
      .where(eb => eb.or([eb('run_status', 'is', null), eb('run_status', 'not in', ACTIVE)]))
      .returning(sql<number>`length(events_json)`.as('length')).executeTakeFirst());
    return result ? { length: Number(result.length) } : 'skipped' as const;
  });
}

/**
 * The same one-time rewrite for `assistant_run_attempts.attempt_base_json`: each attempt keeps a
 * copy of the events its message held when the attempt began, which the `attempt-base` retention
 * policy clears only days after the run ends. A legacy copy carries the same raw chunk runs as
 * the message, so it is compacted the same way. Attempts whose message run is queued/running are
 * skipped (their base is still read by replay and the tool guard). Separate from
 * {@link compactChatEvents} because only hosts with durable runs have this table.
 * @param optional.batchSize Attempts read per metadata page (default 200).
 * @param optional.signal Stops the pass between attempts, as for {@link compactChatEvents}.
 * @complexity O(attempts) metadata reads plus O(bytes) of one base at a time; idempotent.
 */
export async function compactAttemptBases<DB extends RuntimeTables>(
  { kernel: hostKernel }: { kernel: ChatKernel<DB> },
  optional: { readonly batchSize?: number; readonly signal?: AbortSignal } = {},
): Promise<CompactChatEventsResult> {
  const kernel = chatKernelTables<DB, RuntimeTables>({ kernel: hostKernel }, {});
  const batchSize = Math.max(1, optional.batchSize ?? 200);
  let cursor = '';
  const tally = emptyTally();
  while (!optional.signal?.aborted) {
    const page = await kernel.run(db => db.selectFrom('assistant_run_attempts as a')
      .leftJoin('ai_chat_messages as m', 'm.id', 'a.message_id')
      .select(['a.message_id', 'm.run_status', sql<number>`length(a.attempt_base_json)`.as('length')])
      .where('a.message_id', '>', cursor)
      .where(sql<boolean>`length(a.attempt_base_json) > ${PERSISTED_RAW_LINE_CHARS}`)
      .orderBy('a.message_id').limit(batchSize).execute());
    if (page.length === 0) break;
    cursor = page.at(-1)!.message_id;
    await compactPage({ tally, signal: optional.signal, page: page.map(row => ({ id: row.message_id, runStatus: row.run_status, length: row.length })) },
      messageId => compactAttemptBase({ kernel, messageId }));
  }
  return tally;
}

/** As {@link compactRow}: one transaction, and the write requires the exact value read. */
async function compactAttemptBase({ kernel, messageId }: { kernel: ChatKernel<RuntimeTables>; messageId: string }) {
  return kernel.transaction(async () => {
    const current = await kernel.run(db => db.selectFrom('assistant_run_attempts').select('attempt_base_json')
      .where('message_id', '=', messageId).executeTakeFirst());
    const json = compactedJson(current?.attempt_base_json);
    if (json === undefined || json === 'skipped') return json;
    const result = await kernel.run(db => db.updateTable('assistant_run_attempts').set({ attempt_base_json: json })
      .where('message_id', '=', messageId)
      .where('attempt_base_json', '=', current!.attempt_base_json)
      .where(eb => eb.not(eb.exists(eb.selectFrom('ai_chat_messages as m').select(sql.lit(1).as('one'))
        .whereRef('m.id', '=', 'assistant_run_attempts.message_id').where('m.run_status', 'in', ACTIVE))))
      .returning(sql<number>`length(attempt_base_json)`.as('length')).executeTakeFirst());
    return result ? { length: Number(result.length) } : 'skipped' as const;
  });
}
