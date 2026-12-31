import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import { sql } from '../sql/kysely.js';
import type { Kysely } from 'kysely';
import { redactUserText, type RedactUserText } from '../../core/user-text-redaction.js';
import { chatKernelTables } from '../sql/boundary.js';
import type { ChatDatabase } from '../sql/tables.js';

/**
 * @file Removes keys pasted into chats that were stored before the write-time guard.
 *
 * It updates rows in place instead of writing through `ChatStore`: an append or rename bumps the
 * conversation's activity time and so reorders the chat list. Only the text columns are written,
 * and each write requires the exact values read, so an edit made meanwhile wins. Messages of a
 * queued or running run are left alone, because the run is still writing them. The same holds
 * for that run's saved attempt base and event-log rows.
 *
 * Each stored string is cleaned on its own. A key streamed in two chunks is masked where the
 * chunks were stored joined (message text, merged text events), but stays in two pieces where
 * each chunk has its own string, such as one event-log row per delta: neither piece is
 * recognised unless it looks like a key by itself.
 *
 * Nothing here logs, and the result holds counts and row ids only, never text.
 */

/** Where a pass stopped. Pass it back to continue. */
export interface ChatSecretScrubCursor {
  readonly table: 'titles' | 'messages' | 'attempts' | 'events';
  readonly afterId: string;
  /** Within the run `afterId`, the last event-log position read. */
  readonly afterSeq?: number;
}

export interface ChatSecretScrubResult {
  /** Titles and message rows read. */
  readonly scanned: number;
  /** Titles rewritten, or that a dry run would rewrite. */
  readonly titles: number;
  /** Message rows rewritten (text, events or both), or that a dry run would rewrite. */
  readonly messages: number;
  /** Attempt rows rewritten (saved request, base or both), or that a dry run would rewrite. */
  readonly attempts: number;
  /** Event-log rows rewritten, or that a dry run would rewrite. */
  readonly events: number;
  /** Rows of an active run, rows changed meanwhile, and rows whose stored events are not JSON. */
  readonly skipped: number;
  /** `null` once every row was read. */
  readonly cursor: ChatSecretScrubCursor | null;
}

export interface ChatSecretScrubOptions {
  /** Count without writing. */
  readonly dryRun?: boolean;
  /** Continue an earlier pass. */
  readonly cursor?: ChatSecretScrubCursor;
  /** Rows per page; default 50. */
  readonly batchSize?: number;
  /** Stops between pages; the result's cursor says where to continue. */
  readonly signal?: AbortSignal;
  /** Called after each page, for a host that saves its place. */
  readonly onPage?: (cursor: ChatSecretScrubCursor) => void | Promise<void>;
  /** A stricter policy than the default chat one. */
  readonly redactUserText?: RedactUserText;
}

/** The transcript tables plus the two a host may also have: durable runs and the run event log. */
type ScrubDatabase = ChatDatabase & {
  assistant_run_attempts: { message_id: string; accepted_json: string; attempt_base_json: string };
  jini_event_log_entries: { run_id: string; cursor: number; data: string };
};
type Kernel = StorageKernel<Kysely<ScrubDatabase>, ScrubDatabase>;
type Clean = (text: string) => string;
type Tally = { scanned: number; titles: number; messages: number; attempts: number; events: number; skipped: number };
interface Pass { readonly kernel: Kernel; readonly clean: Clean; readonly dryRun: boolean; readonly tally: Tally }

const ACTIVE = ['queued', 'running'] as const;

/** Cleans every string value of a parsed JSON tree; object keys stay. */
function cleanTree(value: unknown, clean: Clean): unknown {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(entry => cleanTree(entry, clean));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cleanTree(entry, clean)]));
}

/** The events column with keys removed; the stored string itself when nothing changed. */
function cleanEvents({ json, clean }: { json: string | null; clean: Clean }): { json: string | null; readable: boolean } {
  if (!json) return { json, readable: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { json, readable: false };
  }
  const next = JSON.stringify(cleanTree(parsed, clean));
  return { json: next === JSON.stringify(parsed) ? json : next, readable: true };
}

async function scrubTitle({ pass, row }: { pass: Pass; row: { id: string; title: string | null } }): Promise<void> {
  const { kernel, clean, dryRun, tally } = pass;
  const { id, title } = row;
  if (title === null) return;
  const next = clean(title);
  if (next === title) return;
  if (dryRun) { tally.titles++; return; }
  const written = await kernel.run(db => db.updateTable('ai_chats').set({ title: next })
    .where('id', '=', id).where('title', '=', title).returning('id').executeTakeFirst());
  if (written) tally.titles++; else tally.skipped++;
}

interface MessageText { id: string; content: string; events_json: string | null; run_status: string | null }

async function writeMessageText({ kernel, row, content, events }: { kernel: Kernel; row: MessageText; content: string; events: string | null }): Promise<boolean> {
  const written = await kernel.run(db => db.updateTable('ai_chat_messages').set({ content, events_json: events })
    .where('id', '=', row.id)
    .where('content', '=', row.content)
    .where(eb => row.events_json === null ? eb('events_json', 'is', null) : eb('events_json', '=', row.events_json))
    .where(eb => eb.or([eb('run_status', 'is', null), eb('run_status', 'not in', ACTIVE)]))
    .returning('id').executeTakeFirst());
  return written !== undefined;
}

async function scrubMessage({ pass, row }: { pass: Pass; row: MessageText }): Promise<void> {
  const { kernel, clean, dryRun, tally } = pass;
  if ((ACTIVE as readonly (string | null)[]).includes(row.run_status)) { tally.skipped++; return; }
  const content = clean(row.content);
  const events = cleanEvents({ json: row.events_json, clean });
  if (!events.readable) tally.skipped++;
  if (content === row.content && events.json === row.events_json) return;
  if (dryRun || await writeMessageText({ kernel, row, content, events: events.json })) tally.messages++;
  else tally.skipped++;
}

async function hasTable({ kernel, name }: { kernel: Kernel; name: string }): Promise<boolean> {
  const query = kernel.dialect === 'sqlite'
    ? sql`select 1 as present from sqlite_master where type = 'table' and name = ${name}`
    : sql`select 1 as present where to_regclass(${name}) is not null`;
  return (await kernel.run(db => query.execute(db))).rows.length > 0;
}

interface Page { readonly pass: Pass; readonly at: ChatSecretScrubCursor; readonly batchSize: number }
/** Reads and cleans one page; returns the last position read, or undefined when the table is done. */
type ScrubPage = (page: Page) => Promise<ChatSecretScrubCursor | undefined>;

const scrubTitles: ScrubPage = async ({ pass, at, batchSize }) => {
  const rows = await pass.kernel.run(db => db.selectFrom('ai_chats').select(['id', 'title'])
    .where('id', '>', at.afterId).orderBy('id').limit(batchSize).execute());
  for (const row of rows) await scrubTitle({ pass, row });
  pass.tally.scanned += rows.length;
  const last = rows.at(-1);
  return last && { table: at.table, afterId: last.id };
};

const scrubMessages: ScrubPage = async ({ pass, at, batchSize }) => {
  const rows = await pass.kernel.run(db => db.selectFrom('ai_chat_messages').select(['id', 'content', 'events_json', 'run_status'])
    .where('id', '>', at.afterId).orderBy('id').limit(batchSize).execute());
  for (const row of rows) await scrubMessage({ pass, row });
  pass.tally.scanned += rows.length;
  const last = rows.at(-1);
  return last && { table: at.table, afterId: last.id };
};

/** One run record: what cleaning it found, and how to replace it while it is still the one read. */
interface RunRecord {
  readonly active: boolean;
  readonly readable: boolean;
  readonly changed: boolean;
  readonly write: () => Promise<unknown>;
}

async function scrubRecord({ pass, record, count }: { pass: Pass; record: RunRecord; count: 'attempts' | 'events' }): Promise<void> {
  const { dryRun, tally } = pass;
  tally.scanned++;
  if (record.active) { tally.skipped++; return; }
  if (!record.readable) tally.skipped++;
  if (!record.changed) return;
  if (dryRun || await record.write()) tally[count]++;
  else tally.skipped++;
}

/** The saved request. `contextRef` is itself JSON, so it is cleaned as a tree: a pattern run over
 * the encoded string could cut across its quoting. */
function cleanRequest({ json, clean }: { json: string; clean: Clean }): { json: string; readable: boolean } {
  let request: unknown;
  try {
    request = JSON.parse(json);
  } catch {
    return { json, readable: false };
  }
  const { contextRef, ...rest } = (request ?? {}) as { contextRef?: unknown };
  if (typeof contextRef !== 'string') {
    const events = cleanEvents({ json, clean });
    return { json: events.json ?? json, readable: events.readable };
  }
  const context = cleanEvents({ json: contextRef, clean });
  const nextRef = context.readable ? context.json : clean(contextRef);
  const next = JSON.stringify({ ...(cleanTree(rest, clean) as object), contextRef: nextRef });
  const unchanged = next === JSON.stringify({ ...rest, contextRef });
  return { json: unchanged ? json : next, readable: true };
}

interface AttemptText { message_id: string; accepted_json: string; attempt_base_json: string }

function writeAttempt({ kernel, row, next }: { kernel: Kernel; row: AttemptText; next: Omit<AttemptText, 'message_id'> }) {
  return kernel.run(db => db.updateTable('assistant_run_attempts').set(next)
    .where('message_id', '=', row.message_id)
    .where('accepted_json', '=', row.accepted_json)
    .where('attempt_base_json', '=', row.attempt_base_json)
    .where(eb => eb.not(eb.exists(eb.selectFrom('ai_chat_messages as m').select(sql.lit(1).as('one'))
      .whereRef('m.id', '=', 'assistant_run_attempts.message_id').where('m.run_status', 'in', ACTIVE))))
    .returning('message_id').executeTakeFirst());
}

function attemptRecord({ pass, row, status }: { pass: Pass; row: AttemptText; status: string | null }): RunRecord {
  const { kernel, clean } = pass;
  const request = cleanRequest({ json: row.accepted_json, clean });
  const base = cleanEvents({ json: row.attempt_base_json, clean });
  const next = { accepted_json: request.json, attempt_base_json: base.json ?? row.attempt_base_json };
  return {
    active: (ACTIVE as readonly (string | null)[]).includes(status),
    readable: request.readable && base.readable,
    changed: next.accepted_json !== row.accepted_json || next.attempt_base_json !== row.attempt_base_json,
    write: () => writeAttempt({ kernel, row, next }),
  };
}

/** Only hosts with durable runs have this table. */
const scrubAttempts: ScrubPage = async ({ pass, at, batchSize }) => {
  const { kernel } = pass;
  if (!await hasTable({ kernel, name: 'assistant_run_attempts' })) return undefined;
  const rows = await kernel.run(db => db.selectFrom('assistant_run_attempts as a')
    .leftJoin('ai_chat_messages as m', 'm.id', 'a.message_id')
    .select(['a.message_id', 'a.accepted_json', 'a.attempt_base_json', 'm.run_status'])
    .where('a.message_id', '>', at.afterId).orderBy('a.message_id').limit(batchSize).execute());
  for (const { run_status: status, ...row } of rows) {
    await scrubRecord({ pass, count: 'attempts', record: attemptRecord({ pass, row, status }) });
  }
  const last = rows.at(-1);
  return last && { table: at.table, afterId: last.message_id };
};

/** The given runs a message still calls queued or running. None when the log has its own database. */
async function activeRunIds({ kernel, runIds }: { kernel: Kernel; runIds: string[] }): Promise<Set<string | null>> {
  if (runIds.length === 0 || !await hasTable({ kernel, name: 'ai_chat_messages' })) return new Set();
  const rows = await kernel.run(db => db.selectFrom('ai_chat_messages').select('run_id')
    .where('run_id', 'in', runIds).where('run_status', 'in', ACTIVE).execute());
  return new Set(rows.map(row => row.run_id));
}

/** The run event log, which only hosts with the SQLite event log have. */
const scrubEvents: ScrubPage = async ({ pass, at, batchSize }) => {
  const { kernel } = pass;
  if (!await hasTable({ kernel, name: 'jini_event_log_entries' })) return undefined;
  const rows = await kernel.run(db => db.selectFrom('jini_event_log_entries').select(['run_id', 'cursor', 'data'])
    .where(eb => eb.or([
      eb('run_id', '>', at.afterId),
      eb.and([eb('run_id', '=', at.afterId), eb('cursor', '>', at.afterSeq ?? 0)]),
    ]))
    .orderBy('run_id').orderBy('cursor').limit(batchSize).execute());
  const active = await activeRunIds({ kernel, runIds: [...new Set(rows.map(row => row.run_id))] });
  for (const { run_id: runId, cursor, data } of rows) {
    const { json: next, readable } = cleanEvents({ json: data, clean: pass.clean });
    await scrubRecord({ pass, count: 'events', record: {
      active: active.has(runId), readable, changed: next !== data,
      write: () => kernel.run(db => db.updateTable('jini_event_log_entries').set({ data: next ?? data })
        .where('run_id', '=', runId).where('cursor', '=', cursor).where('data', '=', data)
        .returning('cursor').executeTakeFirst()),
    } });
  }
  const last = rows.at(-1);
  return last && { table: at.table, afterId: last.run_id, afterSeq: Number(last.cursor) };
};

const PAGES: Record<ChatSecretScrubCursor['table'], ScrubPage> = {
  titles: scrubTitles, messages: scrubMessages, attempts: scrubAttempts, events: scrubEvents,
};
const NEXT_TABLE = { titles: 'messages', messages: 'attempts', attempts: 'events', events: null } as const;

function nextCursor({ at, last }: { at: ChatSecretScrubCursor; last: ChatSecretScrubCursor | undefined }): ChatSecretScrubCursor | null {
  if (last) return last;
  const table = NEXT_TABLE[at.table];
  return table && { table, afterId: '' };
}

/**
 * Removes pasted keys from stored chat titles, message text and message events (error rows
 * included), then from saved run requests, attempt bases and the SQLite run event log where the database has
 * them. An event log in its own database file is scrubbed by a second call with that file's
 * kernel and `cursor: { table: 'events', afterId: '' }`. Privileged: it spans every owner, so call it from host composition, never a request
 * handler. Nothing runs it automatically. Running it again changes nothing further.
 *
 * @complexity O(total stored text), holding one page of rows at a time.
 */
export async function scrubStoredChatSecrets<DB extends ChatDatabase>(
  { kernel }: { kernel: StorageKernel<Kysely<DB>, DB> },
  options: ChatSecretScrubOptions = {},
): Promise<ChatSecretScrubResult> {
  const redact = options.redactUserText ?? redactUserText;
  const pass: Pass = {
    // The attempt and event-log tables are optional, so each is looked up before it is read.
    kernel: chatKernelTables({ kernel }) as unknown as Kernel,
    clean: text => redact({ text }).text,
    dryRun: options.dryRun === true,
    tally: { scanned: 0, titles: 0, messages: 0, attempts: 0, events: 0, skipped: 0 },
  };
  const batchSize = Math.max(1, options.batchSize ?? 50);
  let cursor: ChatSecretScrubCursor | null = options.cursor ?? { table: 'titles', afterId: '' };
  while (cursor && !options.signal?.aborted) {
    cursor = nextCursor({ at: cursor, last: await PAGES[cursor.table]({ pass, at: cursor, batchSize }) });
    if (cursor) await options.onPage?.(cursor);
  }
  return { ...pass.tally, cursor };
}
