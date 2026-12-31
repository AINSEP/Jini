import { sql } from '../sql/kysely.js';
import type { RawBuilder } from 'kysely';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import type { ChatDatabase, ChatKernel } from "./kernel.js";
import { savedRunEvents } from "./durable-run-store.js";
import { toolKey } from "./checkpoint-delta.js";

/**
 * @file What a full checkpoint needs from the saved `events_json`, read without loading it.
 *
 * The merge keeps only saved TOOL events the replay lacks, and the progress check needs only the
 * saved tool keys. The database walks the stored array and returns one small row per tool entry
 * (index, kind, string id); the bodies of the few entries the replay lacks are then read alone.
 * The saved prefix is never sent to JS or parsed there: a long turn's column is many MB, and a
 * host checkpoints every second (memory cause 3).
 *
 * A malformed or non-array legacy value reads as no events, as the JS parse did. PostgreSQL can
 * test JSON validity without throwing only from version 16 (`pg_input_is_valid`); a failed cast
 * would abort the checkpoint transaction, so PostgreSQL 14/15 keep the one-parse read.
 */

/** The saved tool keys, and the saved tool events (in saved order) a replay without those keys lacks. */
export interface SavedTools {
  readonly keys: ReadonlySet<string>;
  readonly retained: readonly AgentEvent[];
}

type Kernel = ChatKernel<ChatDatabase>;
/** One stored array element that is a tool event. `id` is null when it is not a JSON string. */
interface ToolEntry { readonly idx: number | string; readonly kind: string; readonly id: string | null }

/** The saved events_json of this row as a JSON array, or NULL (no rows) for a malformed or non-array value. */
function storedArray({ dialect }: { dialect: Kernel["dialect"] }): RawBuilder<unknown> {
  return dialect === "sqlite"
    ? sql`case when json_valid(events_json) then case when json_type(events_json) = 'array' then events_json end end`
    : sql`case when pg_input_is_valid(events_json, 'json') then case when json_typeof(events_json::json) = 'array' then events_json::json end end`;
}

/** Elements of the stored array, with the index and object each statement reads.
 * SQLite: `json_extract` on a non-object element would raise, so every read goes through `obj`. */
function elements({ dialect }: { dialect: Kernel["dialect"] }) {
  return dialect === "sqlite"
    ? { join: sql`json_each(${storedArray({ dialect })})`.as("e"), idx: sql`e.key`,
      obj: sql`(case when e.type = 'object' then e.value end)`, body: sql`e.value` }
    : { join: sql`json_array_elements(${storedArray({ dialect })}) with ordinality`.as<"e">(sql`e(value, ord)`),
      idx: sql`(e.ord - 1)`, obj: sql`(case when json_typeof(e.value) = 'object' then e.value end)`, body: sql`e.value::text` };
}

/** `kind`, and the tool id only when it is a JSON string (other ids need the body to key them as JS does). */
function toolColumns({ dialect, obj }: { dialect: Kernel["dialect"]; obj: RawBuilder<unknown> }) {
  if (dialect === "sqlite") {
    const field = sql`case when json_extract(${obj}, '$.kind') = 'tool_use' then '$.id' else '$.toolUseId' end`;
    return { kind: sql`json_extract(${obj}, '$.kind')`,
      id: sql`case when json_type(${obj}, ${field}) = 'text' then json_extract(${obj}, ${field}) end` };
  }
  const field = sql`case when ${obj} ->> 'kind' = 'tool_use' then 'id' else 'toolUseId' end`;
  return { kind: sql`${obj} ->> 'kind'`, id: sql`case when json_typeof(${obj} -> ${field}) = 'string' then ${obj} ->> ${field} end` };
}

async function toolEntries({ kernel, messageId }: { kernel: Kernel; messageId: string }): Promise<readonly ToolEntry[]> {
  const { join, idx, obj } = elements({ dialect: kernel.dialect });
  const { kind, id } = toolColumns({ dialect: kernel.dialect, obj });
  // Keep the base table in the builder so a schema-scoped kernel qualifies it.
  return kernel.run(db => db.selectFrom("ai_chat_messages").crossJoin(join)
    .select([idx.$castTo<ToolEntry["idx"]>().as("idx"), kind.$castTo<string>().as("kind"), id.$castTo<string | null>().as("id")])
    .where("ai_chat_messages.id", "=", messageId)
    .where(sql<boolean>`${kind} in ('tool_use', 'tool_result')`).orderBy(idx).execute());
}

/** The parsed bodies of the stored elements at `indices` only. */
async function bodiesAt({ kernel, messageId, indices }: { kernel: Kernel; messageId: string; indices: readonly number[] }): Promise<Map<number, AgentEvent>> {
  if (indices.length === 0) return new Map();
  const { join, idx, body } = elements({ dialect: kernel.dialect });
  const rows = await kernel.run(db => db.selectFrom("ai_chat_messages").crossJoin(join)
    .select([idx.as("idx"), body.$castTo<string>().as("body")])
    .where("ai_chat_messages.id", "=", messageId)
    .where(sql<boolean>`${idx} in (${sql.join([...indices])})`).execute());
  return new Map(rows.map(row => [Number(row.idx), JSON.parse(row.body) as AgentEvent]));
}

/** Split the stored tool entries into known keys and the indices whose bodies are needed. */
function plannedReads({ entries, incomingKeys }: { entries: readonly ToolEntry[]; incomingKeys: ReadonlySet<string> }) {
  const keys = new Set<string>();
  const needed: number[] = [];
  for (const entry of entries) {
    const key = entry.id === null ? undefined : (entry.kind === "tool_use" ? "use:" : "result:") + entry.id;
    if (key !== undefined) keys.add(key);
    if (key === undefined || !incomingKeys.has(key)) needed.push(Number(entry.idx));
  }
  return { keys, needed };
}

/** Saved tools from already-parsed events: the PostgreSQL 14/15 read, and the reference rule the SQL read must match. */
export function savedToolsOf({ saved, incomingKeys }: { saved: readonly AgentEvent[]; incomingKeys: ReadonlySet<string> }, _options = {}): SavedTools {
  const keys = new Set<string>();
  const retained: AgentEvent[] = [];
  for (const event of saved) {
    // The SQL read skips array elements that are not objects; a parsed legacy row must agree.
    if (event === null || typeof event !== "object") continue;
    const key = toolKey({ event });
    if (key === "") continue;
    keys.add(key);
    if (!incomingKeys.has(key)) retained.push(event);
  }
  return { keys, retained };
}

/** The structural read: tool keys from SQL, then only the bodies the replay lacks (or whose id is not a string). */
async function structuralSavedTools({ kernel, messageId, incomingKeys }: { kernel: Kernel; messageId: string; incomingKeys: ReadonlySet<string> }): Promise<SavedTools> {
  const { keys, needed } = plannedReads({ entries: await toolEntries({ kernel, messageId }), incomingKeys });
  const bodies = await bodiesAt({ kernel, messageId, indices: needed });
  const fetched = savedToolsOf({ saved: needed.map(index => bodies.get(index)!), incomingKeys });
  for (const key of fetched.keys) keys.add(key);
  return { keys, retained: fetched.retained };
}

/** Whether this PostgreSQL server has `pg_input_is_valid` (16+). One scalar read per ledger. */
async function validatesJson({ kernel }: { kernel: Kernel }): Promise<boolean> {
  const result = await kernel.run(db => sql<{ version: string | number }>`select current_setting('server_version_num') as version`.execute(db));
  return Number(result.rows[0]?.version) >= 160000;
}

/**
 * Creates the saved-tool reader a ledger uses on its full checkpoint path. Call it inside the
 * checkpoint's transaction, after the row matched under the run lock.
 * @param required.kernel The ledger's chat kernel.
 * @returns `read({ messageId, incoming })`: the saved tool keys and the saved tool events absent from `incoming`.
 * @complexity SQLite and PostgreSQL 16+: O(stored bytes) inside the database, O(tool entries)
 *   rows plus the bytes of the retained bodies in JS. PostgreSQL 14/15: one JS parse of the row.
 */
export function savedToolReader({ kernel }: { kernel: Kernel }, _options = {}) {
  let structural: Promise<boolean> | undefined = kernel.dialect === "sqlite" ? Promise.resolve(true) : undefined;
  return {
    async read({ messageId, incoming }: { messageId: string; incoming: readonly AgentEvent[] }): Promise<SavedTools> {
      const incomingKeys = new Set(incoming.map(event => toolKey({ event })));
      // A failed probe is retried by the next checkpoint rather than cached as "old server".
      structural ??= validatesJson({ kernel }).catch((error: unknown) => { structural = undefined; throw error; });
      if (await structural) return structuralSavedTools({ kernel, messageId, incomingKeys });
      const row = await kernel.run(db => db.selectFrom("ai_chat_messages").select("events_json").where("id", "=", messageId).executeTakeFirst());
      return savedToolsOf({ saved: savedRunEvents({ json: row?.events_json ?? null }), incomingKeys });
    },
  };
}
