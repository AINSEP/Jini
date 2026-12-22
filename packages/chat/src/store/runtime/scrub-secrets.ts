import type { StorageKernel } from '@jini-ai/core/contracts/storage';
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
 * queued or running run are left alone, because the run is still writing them.
 *
 * Nothing here logs, and the result holds counts and row ids only, never text.
 */

/** Where a pass stopped. Pass it back to continue. */
export interface ChatSecretScrubCursor {
  readonly table: 'titles' | 'messages';
  readonly afterId: string;
}

export interface ChatSecretScrubResult {
  /** Titles and message rows read. */
  readonly scanned: number;
  /** Titles rewritten, or that a dry run would rewrite. */
  readonly titles: number;
  /** Message rows rewritten (text, events or both), or that a dry run would rewrite. */
  readonly messages: number;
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

type Kernel = StorageKernel<Kysely<ChatDatabase>, ChatDatabase>;
type Clean = (text: string) => string;
type Tally = { scanned: number; titles: number; messages: number; skipped: number };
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

/** Reads and cleans one page; returns the last id read, or undefined when the table is done. */
async function scrubPage({ pass, at, batchSize }: { pass: Pass; at: ChatSecretScrubCursor; batchSize: number }): Promise<string | undefined> {
  if (at.table === 'titles') {
    const rows = await pass.kernel.run(db => db.selectFrom('ai_chats').select(['id', 'title'])
      .where('id', '>', at.afterId).orderBy('id').limit(batchSize).execute());
    for (const row of rows) await scrubTitle({ pass, row });
    pass.tally.scanned += rows.length;
    return rows.at(-1)?.id;
  }
  const rows = await pass.kernel.run(db => db.selectFrom('ai_chat_messages').select(['id', 'content', 'events_json', 'run_status'])
    .where('id', '>', at.afterId).orderBy('id').limit(batchSize).execute());
  for (const row of rows) await scrubMessage({ pass, row });
  pass.tally.scanned += rows.length;
  return rows.at(-1)?.id;
}

function nextCursor({ at, last }: { at: ChatSecretScrubCursor; last: string | undefined }): ChatSecretScrubCursor | null {
  if (last !== undefined) return { table: at.table, afterId: last };
  return at.table === 'titles' ? { table: 'messages', afterId: '' } : null;
}

/**
 * Removes pasted keys from stored chat titles, message text and message events (error rows
 * included). Privileged: it spans every owner, so call it from host composition, never a request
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
    kernel: chatKernelTables({ kernel }),
    clean: text => redact({ text }).text,
    dryRun: options.dryRun === true,
    tally: { scanned: 0, titles: 0, messages: 0, skipped: 0 },
  };
  const batchSize = Math.max(1, options.batchSize ?? 50);
  let cursor: ChatSecretScrubCursor | null = options.cursor ?? { table: 'titles', afterId: '' };
  while (cursor && !options.signal?.aborted) {
    cursor = nextCursor({ at: cursor, last: await scrubPage({ pass, at: cursor, batchSize }) });
    if (cursor) await options.onPage?.(cursor);
  }
  return { ...pass.tally, cursor };
}
