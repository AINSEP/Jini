import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import { HISTORY_COMPACTION_INFO } from '../../../core/history-compaction.js';
import { RAW_CHUNK_CHARS, RAW_CHUNKS_DROPPED_MARKER } from '../../../core/persisted-events.js';
import type { ChatHistoryMaintenance } from '../../ports.js';
import { createChatMaintenanceForKernel } from '../chat-maintenance.js';
import { startChatExpirySweep } from '../chat-expiry-sweep.js';
import { compactChatEvents } from '../compact-events.js';
import * as runtimeEntry from '../entry.js';
import type { ChatDatabase } from '../kernel.js';
import { RUN_DDL, runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';

// A legacy Codex row: an over-long frame cut into a chunk run whose tool_use and tool_result the
// message also holds, so the persisted form replaces the run with one short marker.
const frame = JSON.stringify({ type: 'item.completed', item: { id: 'call_1', type: 'mcp_tool_call', server: 's', tool: 't', pad: 'c'.repeat(RAW_CHUNK_CHARS) } });
const heavy = JSON.stringify([
  { kind: 'text', text: 'hi' }, { kind: 'tool_use', id: 'call_1', name: 'mcp__s__t', input: {} },
  { kind: 'raw', line: frame.slice(0, RAW_CHUNK_CHARS) }, { kind: 'raw', line: frame.slice(RAW_CHUNK_CHARS) },
  { kind: 'tool_result', toolUseId: 'call_1', content: 'ok', isError: false },
]);
const isCompacted = (json: string) => {
  const events = JSON.parse(json) as Array<{ kind: string; line?: string }>;
  return events.length === 4 && events[2]!.kind === 'raw' && events[2]!.line!.startsWith(RAW_CHUNKS_DROPPED_MARKER);
};

let f: RuntimeFixture | undefined;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); f?.close(); f = undefined; });

/** A finished and a running assistant row holding the same legacy events, each with an attempt base copy. */
function seeded({ attempts = true }: { attempts?: boolean } = {}) {
  f = runtimeFixture();
  f.sql(`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at) VALUES ('c', 's', 'user', 'o', 1, 1)`);
  [['done', 'succeeded'], ['live', 'running'], ['waiting', 'queued']].forEach(([id, status], position) => f!.sql(
    `INSERT INTO ai_chat_messages (id, conversation_id, role, content, events_json, run_status, position, created_at)
     VALUES (?, 'c', 'assistant', '', ?, ?, ?, 1)`, id, heavy, status, position));
  if (attempts) for (const id of ['done', 'live']) f.sql(`INSERT INTO assistant_run_attempts (message_id, engine, accepted_json, recovery_count,
    recovery_elapsed_ms, attempt_started_at, last_progress_at, session_confirmed, attempt_base_json) VALUES (?, 'e', '{}', 0, 0, 1, 1, 0, ?)`, id, heavy);
  else f.sql('DROP TABLE assistant_run_attempts');
  return f;
}
const events = (id: string) => f!.rows<{ events_json: string }>('SELECT events_json FROM ai_chat_messages WHERE id = ?', id)[0]!.events_json;
const base = (id: string) => f!.rows<{ attempt_base_json: string }>('SELECT attempt_base_json FROM assistant_run_attempts WHERE message_id = ?', id)[0]!.attempt_base_json;

describe('history compaction (#119)', () => {
  it('is on by default: the expiry sweep compacts a finished run and never a queued or running one', async () => {
    seeded();
    const byDefault = createChatMaintenanceForKernel({ kernel: f!.kernel });
    const finished = vi.fn();
    // Observe the default compaction finishing; stop() before it starts would cancel it.
    const maintenance: ChatHistoryMaintenance = { sweepExpired: byDefault.sweepExpired,
      compactFinishedRuns: async (required, optional) => { const result = await byDefault.compactFinishedRuns!(required, optional); finished(result); return result; } };
    const onError = vi.fn();
    const stop = startChatExpirySweep({ maintenance }, { onError });
    await vi.waitFor(() => expect(finished).toHaveBeenCalledTimes(1));
    await stop();
    expect(onError).not.toHaveBeenCalled();
    expect(finished.mock.calls[0]![0]).toMatchObject({ scanned: 5, rewritten: 2, skipped: 3 });
    expect(isCompacted(events('done'))).toBe(true);
    expect(isCompacted(base('done'))).toBe(true);
    expect(events('live')).toBe(heavy);
    expect(base('live')).toBe(heavy);
    expect(events('waiting')).toBe(heavy);
  });

  it('reports message and attempt totals together, and is idempotent', async () => {
    seeded();
    const maintenance = createChatMaintenanceForKernel({ kernel: f!.kernel }, { historyCompaction: true });
    expect(await maintenance.compactFinishedRuns!({})).toEqual({
      scanned: 5, rewritten: 2, skipped: 3,
      charsBefore: 2 * heavy.length, charsAfter: events('done').length + base('done').length,
    });
    expect([events('live'), base('live'), events('waiting')]).toEqual([heavy, heavy, heavy]);
    // The second pass meets only the active rows: two messages and the running attempt's base.
    expect(await maintenance.compactFinishedRuns!({})).toEqual({ scanned: 3, rewritten: 0, skipped: 3, charsBefore: 0, charsAfter: 0 });
  });

  it('turned off, offers no compaction and the expiry sweep leaves finished runs as stored', async () => {
    seeded();
    const maintenance = createChatMaintenanceForKernel({ kernel: f!.kernel }, { historyCompaction: false });
    expect(maintenance.compactFinishedRuns).toBeUndefined();
    const sweep = vi.spyOn(maintenance, 'sweepExpired');
    const onError = vi.fn();
    const stop = startChatExpirySweep({ maintenance }, { onError });
    await vi.waitFor(() => expect(sweep).toHaveBeenCalledTimes(1));
    // Every query here is synchronous SQLite, so one macrotask lets the whole pass settle.
    await new Promise(resolve => setImmediate(resolve));
    await stop();
    expect(onError).not.toHaveBeenCalled();
    expect(events('done')).toBe(heavy);
    expect(base('done')).toBe(heavy);
  });

  it('still sweeps expired chats when compaction is on', async () => {
    seeded();
    f!.sql(`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at, expires_at) VALUES ('gone', 's', 'guest', 'g', 1, 1, 5)`);
    expect(await createChatMaintenanceForKernel({ kernel: f!.kernel }).sweepExpired({ now: 10 })).toBe(1);
    expect(f!.rows<{ id: string }>('SELECT id FROM ai_chats ORDER BY id').map(row => row.id)).toEqual(['c']);
  });

  it('compacts messages on a host without durable runs, where the attempts table does not exist', async () => {
    seeded({ attempts: false });
    expect(await createChatMaintenanceForKernel({ kernel: f!.kernel }).compactFinishedRuns!({})).toMatchObject({ scanned: 3, rewritten: 1, skipped: 2 });
    expect(isCompacted(events('done'))).toBe(true);
  });

  it('checks for the attempts table with to_regclass on PostgreSQL (PGlite), with and without durable runs', async () => {
    const { PGlite } = createRequire(new URL('../../../../../db/package.json', import.meta.url))('@electric-sql/pglite');
    for (const durable of [false, true]) {
      const kernel = openPgliteKernel<ChatDatabase>({ PGlite });
      try {
        const ddl = readFileSync(new URL('../../__tests__/pg-schema.sql', import.meta.url), 'utf8') + (durable ? RUN_DDL.replaceAll('INTEGER', 'BIGINT') : '');
        for (const statement of ddl.split(';').map(text => text.trim()).filter(Boolean)) await kernel.execute(sql.raw(statement));
        await kernel.execute(sql`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, created_at, updated_at) VALUES ('c', 's', 'user', 'o', 1, 1)`);
        await kernel.execute(sql`INSERT INTO ai_chat_messages (id, conversation_id, role, content, events_json, run_status, position, created_at)
          VALUES ('done', 'c', 'assistant', '', ${heavy}, 'succeeded', 0, 1)`);
        if (durable) await kernel.execute(sql`INSERT INTO assistant_run_attempts (message_id, engine, accepted_json, recovery_count,
          recovery_elapsed_ms, attempt_started_at, last_progress_at, session_confirmed, attempt_base_json) VALUES ('done', 'e', '{}', 0, 0, 1, 1, 0, ${heavy})`);
        const result = await createChatMaintenanceForKernel({ kernel }).compactFinishedRuns!({});
        expect(result).toMatchObject({ scanned: durable ? 2 : 1, rewritten: durable ? 2 : 1, skipped: 0 });
        const row = await kernel.run(db => db.selectFrom('ai_chat_messages').select('events_json').where('id', '=', 'done').executeTakeFirstOrThrow());
        expect(isCompacted(row.events_json!)).toBe(true);
      } finally {
        await kernel.close();
      }
    }
  });
});

describe('startChatExpirySweep runs history compaction once per process', () => {
  /** Scripted maintenance whose compaction results are queued per call. */
  function scripted(results: Array<Error | (() => Promise<void>) | undefined>) {
    const signals: AbortSignal[] = [];
    const maintenance: ChatHistoryMaintenance = {
      sweepExpired: async () => 0,
      async compactFinishedRuns(_required, optional?: { readonly signal?: AbortSignal }) {
        signals.push(optional!.signal!);
        const next = results.shift();
        if (next instanceof Error) throw next;
        await next?.();
        return { scanned: 0, rewritten: 0, skipped: 0, charsBefore: 0, charsAfter: 0 };
      },
    };
    return { maintenance, signals };
  }

  it('does not repeat a finished compaction on later passes', async () => {
    vi.useFakeTimers({ now: 0 });
    const { maintenance, signals } = scripted([undefined, undefined]);
    const stop = startChatExpirySweep({ maintenance }, { intervalMs: 10 });
    await vi.advanceTimersByTimeAsync(30);
    expect(signals).toHaveLength(1);
    await stop();
  });

  it('reports a failed compaction through onError and retries it on the next pass', async () => {
    vi.useFakeTimers({ now: 0 });
    const failure = new Error('disk full');
    const { maintenance, signals } = scripted([failure, undefined]);
    const onError = vi.fn();
    const stop = startChatExpirySweep({ maintenance }, { intervalMs: 10, onError });
    await vi.advanceTimersByTimeAsync(30);
    expect(onError.mock.calls).toEqual([[failure]]);
    expect(signals).toHaveLength(2);
    await stop();
  });

  it('warns on the console by default with its own message and the error class only', async () => {
    vi.useFakeTimers({ now: 0 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { maintenance } = scripted([new Error('boom api_key=SECRETSECRETSECRETSECRET')]);
    const stop = startChatExpirySweep({ maintenance }, { intervalMs: 10 });
    await vi.advanceTimersByTimeAsync(0);
    expect(warn.mock.calls).toEqual([['[chat-expiry-sweep] history compaction failed:', 'Error']]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
    await stop();
  });

  it('stop() aborts a compaction in flight and resolves once it has returned', async () => {
    let release!: () => void;
    const { maintenance, signals } = scripted([() => new Promise<void>(resolve => { release = resolve; })]);
    const stop = startChatExpirySweep({ maintenance }, { intervalMs: 10 });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    let stopped = false;
    const stopping = stop().then(() => { stopped = true; });
    expect(signals[0]!.aborted).toBe(true);
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('a compaction signal aborted mid-pass stops before the next row', async () => {
    seeded();
    f!.sql(`INSERT INTO ai_chat_messages (id, conversation_id, role, content, events_json, run_status, position, created_at)
      VALUES ('done2', 'c', 'assistant', '', ?, 'failed', 3, 1)`, heavy);
    const controller = new AbortController();
    const real = f!.kernel;
    // Abort right after the first row is rewritten (its UPDATE ... RETURNING length).
    const kernel = { ...real, run: async (operation: Parameters<typeof real.run>[0]) => {
      const value = await real.run(operation);
      if (value && !Array.isArray(value) && typeof value === 'object' && 'length' in value) controller.abort();
      return value;
    } } as typeof real;
    const result = await compactChatEvents({ kernel }, { batchSize: 10, signal: controller.signal });
    expect(result).toMatchObject({ scanned: 1, rewritten: 1 });
    expect(isCompacted(events('done'))).toBe(true);
    expect(events('done2')).toBe(heavy);
  });
});

it('exports one HISTORY_COMPACTION_INFO that names the cost of turning compaction off', () => {
  expect(runtimeEntry.HISTORY_COMPACTION_INFO).toBe(HISTORY_COMPACTION_INFO);
  expect(HISTORY_COMPACTION_INFO).toContain("Turning this off makes the app's memory and database grow substantially on long, screenshot-heavy chats.");
  expect(HISTORY_COMPACTION_INFO).toContain('a chat that is still running is never touched');
});
