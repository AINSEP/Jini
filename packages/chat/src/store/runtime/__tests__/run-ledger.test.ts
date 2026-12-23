import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { sql } from 'kysely';
import { scopeToSchema } from '@jini-ai/db/kernel';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import type { ChatDatabase } from '../kernel.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../core/index.js';
import type { ChatRunLedger, CheckpointState, InterruptedChatTurn, RunProgress } from '../../../core/durable-runs/ledger-contracts.js';
import { createChatHistoryStore } from '../chat-history-store.js';
import { createChatRunLedger } from '../run-ledger.js';
import { RUN_DDL, runtimeFixture, type RuntimeFixture } from './runtime-fixture.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

/**
 * @file `createChatRunLedger` over a real in-memory SQLite kernel: checkpoint/settle/reconcile
 * semantics, plus the memory bounds of a checkpoint (memory cause 3: a multi-MB `events_json`
 * re-parsed twice and rewritten every second).
 */

const scope = { scopeId: 'ws', ownerKind: 'user', ownerId: 'alice' } as const;
const isDaemonRunId = ({ runId }: { runId: string }) => runId.startsWith('daemon-');
const run = { conversationId: 'c', messageId: 'a1', runId: 'daemon-1' } as const;
let f: RuntimeFixture;
afterEach(() => { vi.restoreAllMocks(); f?.close(); });

async function setup(message: Partial<ChatMessage> = {}, { dropRunId = false }: { dropRunId?: boolean } = {}): Promise<ChatRunLedger> {
  f = runtimeFixture();
  const history = createChatHistoryStore({ kernel: f.kernel, scope, isDaemonRunId }, { now: () => 1 });
  await history.create({ id: 'c' });
  const seeded: ChatMessage = { id: 'a1', role: 'assistant', content: 'saved', runId: 'daemon-1', runStatus: 'running', createdAt: 50,
    events: [{ kind: 'text', text: 'saved' }], ...message };
  if (dropRunId) delete seeded.runId;
  await history.appendMessage({ conversationId: 'c', message: seeded });
  f.sql(`INSERT INTO assistant_run_attempts (message_id, engine, accepted_json, recovery_count, recovery_elapsed_ms,
    attempt_started_at, last_progress_at, session_confirmed, attempt_base_json) VALUES ('a1', 'daemon', '{}', 3, 9, 1, 1, 0, '[]')`);
  return createChatRunLedger({ kernel: f.kernel, isDaemonRunId });
}
interface Row { content: string; events_json: string | null; run_status: string | null; ended_at: number | null; run_id: string | null }
const row = (): Row => f.rows<Row>('SELECT * FROM ai_chat_messages WHERE id = ?', 'a1')[0]!;
const events = (): AgentEvent[] => JSON.parse(row().events_json ?? 'null');
const recoveryCount = () => f.rows<{ recovery_count: number }>('SELECT recovery_count FROM assistant_run_attempts')[0]!.recovery_count;
/** Rows changed by INSERT/UPDATE/DELETE on this connection so far: the write counter. */
const writes = () => f.rows<{ n: number }>('SELECT total_changes() AS n')[0]!.n;
const progress = (over: Partial<RunProgress> = {}): RunProgress => ({ ...run, content: 'saved more', events: [{ kind: 'text', text: 'saved more' }], ...over });
const toolUse = (id: string, input: Record<string, unknown> = {}): AgentEvent => ({ kind: 'tool_use', id, name: 'Read', input });
const toolResult = (toolUseId: string): AgentEvent => ({ kind: 'tool_result', toolUseId, content: 'ok', isError: false });
/** Records every query node and every row a query returns into JS, by wrapping each `kernel.run`. */
function captureQueries(): { queries: string[]; reads: string[] } {
  const queries: string[] = [];
  const reads: string[] = [];
  const original = f.kernel.run.bind(f.kernel);
  vi.spyOn(f.kernel, 'run').mockImplementation(work => original(db => work(db.withPlugin({
    transformQuery(args) { queries.push(JSON.stringify(args.node)); return args.node; },
    async transformResult(args) { reads.push(JSON.stringify(args.result.rows)); return args.result; },
  }))));
  return { queries, reads };
}
/** Makes the kernel's next UPDATE of `ai_chat_messages` report zero matched rows, as a lost race would. */
function missNextMessageUpdate(): void {
  const original = f.kernel.run.bind(f.kernel);
  let missed = false;
  vi.spyOn(f.kernel, 'run').mockImplementation(async (work) => {
    if (!missed && work.toString().includes('updateTable("ai_chat_messages")')) {
      missed = true;
      return (work.toString().includes('.returning(') ? undefined : { numUpdatedRows: 0n }) as never;
    }
    return original(work);
  });
}

it('redacts checkpoints and a terminal reply restored from an older checkpoint', async () => {
  await setup();
  const redactAssistantReply = ({ text }: { text: string }) => text.replaceAll('private value', '[hidden]');
  const openLedger = () => createChatRunLedger({ kernel: f.kernel, isDaemonRunId }, { redactAssistantReply });
  const input = progress({ content: 'A private value.', events: [
    { kind: 'text', text: 'A private ' }, { kind: 'thinking', text: 'private ' },
    { kind: 'text', text: 'value.' }, { kind: 'thinking', text: 'value' },
  ] });
  expect(await openLedger().checkpoint(input)).toBe(true);
  expect(row().content).toBe('A [hidden].');
  expect(events()).toEqual([{ kind: 'text', text: 'A [hidden].' }, { kind: 'thinking', text: '[hidden]' }]);

  // A checkpoint saved before the policy was installed must also be safe at terminal recovery.
  const oldLedger = createChatRunLedger({ kernel: f.kernel, isDaemonRunId });
  expect(await oldLedger.checkpoint(input)).toBe(true);
  const recovered = await openLedger().durable!.load({ messageId: run.messageId }, {});
  expect(recovered?.message.content).toBe(input.content);
  expect(await openLedger().settle({ ...input, content: recovered!.message.content,
    events: recovered!.message.events!, status: 'failed', endedAt: 42 })).toBe(true);
  expect(row().content).toBe('A [hidden].');
  expect(events()).toEqual([{ kind: 'text', text: 'A [hidden].' }, { kind: 'thinking', text: '[hidden]' }]);
});

it('keeps terminal text after a checkpoint expands a redaction marker', async () => {
  await setup({ content: '', events: [] });
  const ledger = createChatRunLedger({ kernel: f.kernel, isDaemonRunId }, {
    redactAssistantReply: ({ text }) => text.replaceAll('mask', '[value removed]'),
  });
  const checkpoint = progress({ content: 'mask', events: [{ kind: 'text', text: 'mask' }] });
  expect(await ledger.checkpoint(checkpoint)).toBe(true);
  expect(row().content).toBe('[value removed]');
  expect(await ledger.settle({ ...checkpoint, content: 'mask done', status: 'succeeded', endedAt: 42,
    events: [{ kind: 'text', text: 'mask done' }] })).toBe(true);
  expect(row().content).toBe('[value removed] done');
  expect(events()).toEqual([{ kind: 'text', text: '[value removed] done' }]);
});

it('keeps the complete reply when redaction shortens it and the final text is cut off', async () => {
  await setup({ content: '', events: [] });
  const secret = `secret-${'x'.repeat(60)}`;
  const ledger = createChatRunLedger({ kernel: f.kernel, isDaemonRunId }, {
    redactAssistantReply: ({ text }) => text.replaceAll(secret, '[hidden]'),
  });
  const complete = `Key ${secret} is set. Here is the rest of the answer.`;
  expect(await ledger.checkpoint(progress({ content: complete, events: [{ kind: 'text', text: complete }] }))).toBe(true);
  const cut = `Key ${secret} is`;
  expect(await ledger.settle({ ...progress({ content: cut, events: [{ kind: 'text', text: cut }] }), status: 'failed', endedAt: 42 })).toBe(true);
  expect(row().content).toBe('Key [hidden] is set. Here is the rest of the answer.');
});

describe('checkpoint memory bound (cause 3)', () => {
  it('never parses the saved events_json, even while only tools progress', async () => {
    const ledger = await setup({ events: [{ kind: 'text', text: 'saved' }, toolUse('t1')] });
    const parse = vi.spyOn(JSON, 'parse');
    // Equal text, a new tool result: the tool-heavy phase where the progress check needs the saved tool keys.
    expect(await ledger.checkpoint(progress({ content: 'saved', events: [{ kind: 'text', text: 'saved' }, toolUse('t1'), toolResult('t1')] }))).toBe(true);
    // Before the fix: 2 (readEvents for the merge, and again for hasNewToolProgress). After: 1.
    // #119: 0. SQL returns the saved tool keys, and the replay already holds t1, so no body is read.
    expect(parse).not.toHaveBeenCalled();
    expect(recoveryCount()).toBe(0);
    expect(events()).toEqual([{ kind: 'text', text: 'saved' }, toolUse('t1'), toolResult('t1')]);
  });

  it('does not rewrite the row for an identical checkpoint, and still accepts it', async () => {
    const ledger = await setup();
    expect(await ledger.checkpoint(progress())).toBe(true);
    const before = writes();
    expect(await ledger.checkpoint(progress())).toBe(true);
    // Before the fix: 1 changed row (the same multi-MB column written again). After: 0.
    expect(writes() - before).toBe(0);
    expect(row()).toMatchObject({ content: 'saved more', run_status: 'running' });
    expect(events()).toEqual([{ kind: 'text', text: 'saved more' }]);
  });

  it('still writes an identical projection that moves a queued row to running', async () => {
    const ledger = await setup({ runStatus: 'queued', content: 'saved more', events: [{ kind: 'text', text: 'saved more' }] });
    const before = writes();
    expect(await ledger.checkpoint(progress())).toBe(true);
    expect(writes() - before).toBe(1);
    expect(row().run_status).toBe('running');
    expect(recoveryCount()).toBe(3);
  });
});

// #119: the full checkpoint (no receipt, a stale one, or a lost CAS) reads only what it merges.
describe('full checkpoint reads only the new part (#119)', () => {
  /** A string only the saved prefix holds; seeing it in a query result means the prefix reached JS. */
  const MARKER = 'saved-prefix-marker';
  const legacyEvents = '["x",5,null,{"kind":"tool_use","id":7,"name":"Read","input":{}},{"kind":"tool_result","toolUseId":"t0","content":"ok","isError":false}]';
  const replayOfLegacy = [{ kind: 'text', text: 'saved more' }, toolUse('7')] as AgentEvent[];
  const mergedLegacy = [...replayOfLegacy, toolResult('t0')];

  it('returns no saved prefix to JS and parses only the saved-only barrier', async () => {
    const ledger = await setup({ events: [{ kind: 'text', text: 'saved' }, toolUse('t1', { path: MARKER }), toolResult('t1'), toolUse('kept')] });
    const { reads } = captureQueries();
    const parse = vi.spyOn(JSON, 'parse');
    const replay = [{ kind: 'text', text: 'saved more' }, toolUse('t1', { path: MARKER }), toolResult('t1')] as AgentEvent[];
    expect(await ledger.checkpoint(progress({ events: replay }))).toBe(true);
    expect(reads.filter(read => read.includes(MARKER))).toEqual([]);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(JSON.parse(parse.mock.calls[0]![0])).toEqual(toolUse('kept'));
    vi.restoreAllMocks();
    expect(events()).toEqual([...replay, toolUse('kept')]);
  });

  it('detects an identical checkpoint in SQL without loading the stored events', async () => {
    const ledger = await setup();
    const same = progress({ events: [{ kind: 'text', text: 'saved more' }, toolUse('t1', { path: MARKER })] });
    expect(await ledger.checkpoint(same)).toBe(true);
    const before = writes();
    const { reads } = captureQueries();
    let receipt: CheckpointState | undefined;
    expect(await ledger.checkpoint(same, { onPersisted: value => { receipt = value; } })).toBe(true);
    expect(reads.filter(read => read.includes(MARKER))).toEqual([]);
    vi.restoreAllMocks();
    expect(writes() - before).toBe(0);
    expect(receipt).toMatchObject({ events: same.events, length: [...row().events_json!].length });
  });

  it('ignores non-object legacy elements and keys a non-string tool id as JS does', async () => {
    const ledger = await setup();
    f.sql('UPDATE ai_chat_messages SET events_json = ?', legacyEvents);
    const parse = vi.spyOn(JSON, 'parse');
    expect(await ledger.checkpoint(progress({ events: replayOfLegacy }))).toBe(true);
    // Two bodies: the numeric id (SQL cannot key it as `'use:' + id` does), and the saved-only result.
    expect(parse.mock.calls.map(([text]) => JSON.parse(text))).toEqual([JSON.parse(legacyEvents)[3], toolResult('t0')]);
    vi.restoreAllMocks();
    expect(events()).toEqual(mergedLegacy);
  });

  /** A PGlite chat database with the run accepted (an empty running row `a1`). */
  async function pgLedger() {
    const { PGlite } = createRequire(new URL('../../../../../db/package.json', import.meta.url))('@electric-sql/pglite');
    const kernel = openPgliteKernel<ChatDatabase>({ PGlite });
    const ddl = readFileSync(new URL('../../__tests__/pg-schema.sql', import.meta.url), 'utf8') + RUN_DDL.replaceAll('INTEGER', 'BIGINT');
    for (const statement of ddl.split(';').map(text => text.trim()).filter(Boolean)) await kernel.execute(sql.raw(statement));
    await createChatHistoryStore({ kernel, scope, isDaemonRunId }).create({ id: 'c' });
    await createChatRunLedger({ kernel, isDaemonRunId }).durable!.accept({ ...run, principalId: 'alice', workspaceId: 'ws', now: 1, request: { contextRef: '{}' } }, {});
    const setEvents = (json: string) => kernel.run(db => db.updateTable('ai_chat_messages').set({ events_json: json }).where('id', '=', 'a1').execute());
    const saved = async () => (await kernel.run(db => db.selectFrom('ai_chat_messages').select('events_json').where('id', '=', 'a1').executeTakeFirstOrThrow())).events_json;
    return { kernel, setEvents, saved };
  }

  it('reads saved tools in SQL on PostgreSQL 16+, where a malformed legacy row cannot abort the transaction', async () => {
    const { kernel, setEvents, saved } = await pgLedger();
    try {
      const ledger = createChatRunLedger({ kernel, isDaemonRunId });
      await setEvents('{oops');
      expect(await ledger.checkpoint(progress({ content: 'a', events: [{ kind: 'text', text: 'a' }] }))).toBe(true);
      expect(await saved()).toBe(JSON.stringify([{ kind: 'text', text: 'a' }]));
      await setEvents(legacyEvents);
      const parse = vi.spyOn(JSON, 'parse');
      expect(await ledger.checkpoint(progress({ events: replayOfLegacy }))).toBe(true);
      expect(parse.mock.calls.map(([text]) => JSON.parse(text))).toEqual([JSON.parse(legacyEvents)[3], toolResult('t0')]);
      parse.mockRestore();
      expect(await saved()).toBe(JSON.stringify(mergedLegacy));
    } finally { await kernel.close(); }
  });

  it('merges saved tool bodies in the schema selected by a PGlite kernel', async () => {
    const { kernel } = await pgLedger();
    try {
      await kernel.execute(sql`CREATE SCHEMA owned_chat`);
      for (const table of ['ai_chats', 'ai_chat_messages', 'assistant_agent_sessions', 'assistant_run_attempts']) {
        await kernel.execute(sql`ALTER TABLE ${sql.table(table)} SET SCHEMA owned_chat`);
      }
      const scoped = scopeToSchema({ kernel, schema: 'owned_chat' });
      await scoped.run(db => db.updateTable('ai_chat_messages').set({ events_json: legacyEvents }).where('id', '=', 'a1').execute());
      const ledger = createChatRunLedger({ kernel: scoped, isDaemonRunId });
      expect(await ledger.checkpoint(progress({ events: replayOfLegacy }))).toBe(true);
      const row = await scoped.run(db => db.selectFrom('ai_chat_messages').select('events_json').where('id', '=', 'a1').executeTakeFirstOrThrow());
      expect(row.events_json).toBe(JSON.stringify(mergedLegacy));
    } finally { await kernel.close(); }
  });

  it('parses the row once on PostgreSQL 14/15, and retries a failed version probe', async () => {
    const { kernel, setEvents, saved } = await pgLedger();
    try {
      const original = kernel.run.bind(kernel);
      let probes = 0;
      vi.spyOn(kernel, 'run').mockImplementation(async work => {
        if (!work.toString().includes('server_version_num')) return original(work);
        probes += 1;
        if (probes === 1) throw new Error('probe failed');
        return { rows: [{ version: '150000' }] } as never;
      });
      const ledger = createChatRunLedger({ kernel, isDaemonRunId });
      await expect(ledger.checkpoint(progress({ content: 'a', events: [{ kind: 'text', text: 'a' }] }))).rejects.toThrow('probe failed');
      await setEvents(legacyEvents);
      const parse = vi.spyOn(JSON, 'parse');
      expect(await ledger.checkpoint(progress({ events: replayOfLegacy }))).toBe(true);
      expect(parse.mock.calls.map(([text]) => text)).toEqual([legacyEvents]);
      parse.mockRestore();
      expect(await ledger.checkpoint(progress({ content: 'saved more!', events: replayOfLegacy }))).toBe(true);
      expect(probes).toBe(2);
      expect(await saved()).toBe(JSON.stringify(mergedLegacy));
    } finally { vi.restoreAllMocks(); await kernel.close(); }
  });
});

describe('checkpoint', () => {
  it('rejects a shorter replay, a terminal row and another run', async () => {
    const ledger = await setup();
    expect(await ledger.checkpoint(progress({ content: 'sav' }))).toBe(false);
    expect(await ledger.checkpoint(progress({ runId: 'daemon-2' }))).toBe(false);
    f.sql("UPDATE ai_chat_messages SET run_status = 'succeeded'");
    expect(await ledger.checkpoint(progress())).toBe(false);
    expect(row().content).toBe('saved');
  });

  it('a replayed prefix of equal length is saved but earns no recovery budget', async () => {
    const ledger = await setup({ events: [{ kind: 'text', text: 'saved' }, toolUse('t1')] });
    expect(await ledger.checkpoint(progress({ content: 'saved', events: [{ kind: 'text', text: 'saved' }, { kind: 'status', label: 'Continuing' }] }))).toBe(true);
    expect(recoveryCount()).toBe(3);
    // The saved tool barrier absent from the replay is kept, after the replay's events.
    expect(events()).toEqual([{ kind: 'text', text: 'saved' }, { kind: 'status', label: 'Continuing' }, toolUse('t1')]);
  });

  it('new tool progress without new text resets the recovery budget', async () => {
    const ledger = await setup();
    expect(await ledger.checkpoint(progress({ content: 'saved', events: [{ kind: 'text', text: 'saved' }, toolUse('t9')] }))).toBe(true);
    expect(recoveryCount()).toBe(0);
  });

  it('keeps one persisted use per tool id when a legacy checkpoint repeats it with other input', async () => {
    const ledger = await setup({ events: [toolUse('t1', { a: 1 }), toolUse('t1', { a: 2 }), toolResult('t1')] });
    expect(await ledger.checkpoint(progress({ events: [{ kind: 'text', text: 'saved more' }] }))).toBe(true);
    expect(events()).toEqual([{ kind: 'text', text: 'saved more' }, toolUse('t1', { a: 1 }), toolResult('t1')]);
  });

  it.each([['missing', null], ['unparseable', '{oops'], ['not an array', '{"kind":"text"}']])('treats %s saved events as none', async (_name, json) => {
    const ledger = await setup();
    f.sql('UPDATE ai_chat_messages SET events_json = ?', json);
    expect(await ledger.checkpoint(progress())).toBe(true);
    expect(events()).toEqual([{ kind: 'text', text: 'saved more' }]);
  });

  it('reports false when the guarded update matched no row', async () => {
    const ledger = await setup();
    missNextMessageUpdate();
    expect(await ledger.checkpoint(progress())).toBe(false);
    expect(recoveryCount()).toBe(3);
  });
});

describe('settle', () => {
  const settlement = { ...run, status: 'succeeded', endedAt: 500 } as const;

  it('writes the longer settlement, keeps saved tool barriers and touches the chat', async () => {
    const ledger = await setup({ events: [{ kind: 'text', text: 'saved' }, toolUse('t1')] });
    expect(await ledger.settle({ ...settlement, content: 'saved and done', events: [{ kind: 'text', text: 'saved and done' }] })).toBe(true);
    expect(row()).toMatchObject({ content: 'saved and done', run_status: 'succeeded', ended_at: 500 });
    expect(events()).toEqual([{ kind: 'text', text: 'saved and done' }, toolUse('t1')]);
    expect(f.rows<{ updated_at: number }>('SELECT updated_at FROM ai_chats')[0]!.updated_at).toBe(500);
    expect(await ledger.settle({ ...settlement, content: 'again', events: [] })).toBe(false);
  });

  it('retains a longer saved checkpoint, merging only non-text settlement events', async () => {
    const ledger = await setup({ content: 'saved long answer', events: [{ kind: 'text', text: 'saved long answer' }] });
    expect(await ledger.settle({ ...settlement, content: 'short', events: [{ kind: 'text', text: 'short' }, { kind: 'status', label: 'done' }] })).toBe(true);
    expect(row().content).toBe('saved long answer');
    expect(events()).toEqual([{ kind: 'text', text: 'saved long answer' }, { kind: 'status', label: 'done' }]);
  });

  it('stores a long raw line once when the settlement repeats it in full', async () => {
    // The saved row holds the cut copy; the settlement streams the full line. Both must compare
    // in persisted form, or the merge appends the cut line a second time.
    const raw = { kind: 'raw', line: 'r'.repeat(9_000) } as const;
    const ledger = await setup({ content: 'saved long answer', events: [{ kind: 'text', text: 'saved long answer' }, raw] });
    expect(await ledger.settle({ ...settlement, content: 'short', events: [{ kind: 'text', text: 'short' }, raw] })).toBe(true);
    expect(events().map(event => event.kind)).toEqual(['text', 'raw']);
  });

  it('restores the saved text when neither side carries a text event', async () => {
    const ledger = await setup({ content: 'saved long answer', events: [] });
    expect(await ledger.settle({ ...settlement, content: 'x', events: [{ kind: 'status', label: 'done' }] })).toBe(true);
    expect(events()).toEqual([{ kind: 'text', text: 'saved long answer' }, { kind: 'status', label: 'done' }]);
  });

  it('reports false when the guarded update matched no row', async () => {
    const ledger = await setup();
    missNextMessageUpdate();
    expect(await ledger.settle({ ...settlement, content: 'saved and done', events: [] })).toBe(false);
    expect(f.rows<{ updated_at: number }>('SELECT updated_at FROM ai_chats')[0]!.updated_at).not.toBe(500);
  });
});

describe('unlessSettled', () => {
  it('runs the write only while the row is unsettled', async () => {
    const ledger = await setup();
    expect(await ledger.unlessSettled({ run, write: async () => 7 })).toEqual({ written: true, value: 7 });
    f.sql("UPDATE ai_chat_messages SET run_status = 'canceled'");
    const write = vi.fn(async () => 8);
    expect(await ledger.unlessSettled({ run, write })).toEqual({ written: false });
    expect(write).not.toHaveBeenCalled();
  });
});

describe('reconcileInterrupted', () => {
  it('hands adoptable rows to the recovery port with the persisted owner', async () => {
    const ledger = await setup();
    const recover = vi.fn(async () => true);
    expect(await ledger.reconcileInterrupted({}, { recover })).toBe(1);
    expect(recover).toHaveBeenCalledWith({ principalId: 'alice', conversationId: 'c', message: {
      id: 'a1', role: 'assistant', content: 'saved', events: [{ kind: 'text', text: 'saved' }], runId: 'daemon-1', runStatus: 'running',
    } });
  });

  it('gives a guest row no principal and a run-less row no run id', async () => {
    const ledger = await setup({}, { dropRunId: true });
    f.sql("UPDATE ai_chats SET owner_kind = 'guest'");
    const recover = vi.fn(async (_turn: InterruptedChatTurn) => false);
    expect(await ledger.reconcileInterrupted({ now: 9 }, { recover })).toBe(1);
    expect(recover.mock.calls[0]![0]).toMatchObject({ principalId: null });
    expect(recover.mock.calls[0]![0].message).not.toHaveProperty('runId');
    expect(row()).toMatchObject({ run_status: 'canceled', ended_at: 9, run_id: null });
  });

  it('cancels rows nothing adopts, preserving saved work, at the current time by default', async () => {
    const ledger = await setup();
    vi.spyOn(Date, 'now').mockReturnValue(4242);
    expect(await ledger.reconcileInterrupted()).toBe(1);
    expect(row()).toMatchObject({ run_status: 'canceled', ended_at: 4242 });
    expect(events()).toEqual([{ kind: 'text', text: 'saved' }, { kind: 'status', label: 'Stopped. Saved work is above.' }]);
    expect(f.rows<{ updated_at: number }>('SELECT updated_at FROM ai_chats')[0]!.updated_at).toBe(4242);
  });

  it('skips a row that disappeared or was replaced before its cancellation', async () => {
    const ledger = await setup();
    const lockKey = f.kernel.lockKey.bind(f.kernel);
    vi.spyOn(f.kernel, 'lockKey').mockImplementation(async (key) => { f.sql('DELETE FROM ai_chat_messages'); return lockKey(key); });
    expect(await ledger.reconcileInterrupted({ now: 9 })).toBe(0);
  });

  it('does not count a cancellation whose guarded update matched no row', async () => {
    const ledger = await setup();
    missNextMessageUpdate();
    expect(await ledger.reconcileInterrupted({ now: 9 })).toBe(0);
    expect(row().run_status).toBe('running');
  });
});

describe('watch-owned checkpoint deltas', () => {
  let state: CheckpointState | undefined;
  function receipt(): CheckpointState | undefined { return state; }
  async function save(ledger: ChatRunLedger, next: RunProgress) {
    return ledger.checkpoint(next, { expected: state?.length, previous: state, onPersisted: value => { state = value; } });
  }

  it('extends coalesced Unicode text with one delta UPDATE and no saved JSON read/parse', async () => {
    const ledger = await setup();
    state = undefined;
    await save(ledger, progress({ content: 'saved 😀', events: [{ kind: 'text', text: 'saved 😀' }] }));
    expect(receipt()?.length).toBe([...row().events_json!].length);
    const queries: string[] = [];
    const runQuery = f.kernel.run.bind(f.kernel);
    vi.spyOn(f.kernel, 'run').mockImplementation(async work => { queries.push(work.toString()); return runQuery(work); });
    const parse = vi.spyOn(JSON, 'parse');
    await save(ledger, progress({ content: 'saved 😀 more', events: [{ kind: 'text', text: 'saved 😀 more' }] }));
    expect(parse).not.toHaveBeenCalled();
    expect(queries.filter(query => query.includes('selectFrom'))).toHaveLength(0);
    expect(queries.filter(query => query.includes('updateTable("ai_chat_messages")'))).toHaveLength(1);
    expect(row().events_json).toBe(JSON.stringify([{ kind: 'text', text: 'saved 😀 more' }]));
  });

  it('matches full rewrites through coalescing, a concurrent tool append and saved-only barriers', async () => {
    const ledger = await setup();
    state = undefined;
    const sequence = [progress(), progress({ content: 'saved more text', events: [{ kind: 'text', text: 'saved more text' }] })];
    for (const next of sequence) await save(ledger, next);
    await ledger.durable!.completeTool({ runId: run.runId, toolUseId: 'concurrent', content: 'ok' }, {});
    const afterTool = progress({ content: 'saved more text!', events: [{ kind: 'text', text: 'saved more text!' }] });
    const parse = vi.spyOn(JSON, 'parse');
    await save(ledger, afterTool);
    expect(parse).toHaveBeenCalledTimes(1); // length mismatch must read/merge the durable barrier
    // #119: and it reads that one element, never the row.
    expect(JSON.parse(parse.mock.calls[0]![0])).toMatchObject({ kind: 'tool_result', toolUseId: 'concurrent' });
    // #119: the receipt now holds the stored events, barrier included, so the next save stays a delta.
    expect(JSON.stringify(receipt()?.events)).toBe(row().events_json);
    parse.mockRestore();
    const final = progress({ content: 'saved more text!!', events: [{ kind: 'text', text: 'saved more text!!' }, toolUse('next')] });
    const { queries } = captureQueries();
    await save(ledger, final);
    expect(queries.filter(query => query.includes('SelectQueryNode') || query.includes('json_each'))).toEqual([]);
    vi.restoreAllMocks();
    const deltaJson = row().events_json;
    // The same sequence without a receipt always takes the authoritative full path.
    f.sql('UPDATE ai_chat_messages SET content = ?, events_json = ?', 'saved', JSON.stringify([{ kind: 'text', text: 'saved' }]));
    for (const next of sequence) await ledger.checkpoint(next);
    await ledger.durable!.completeTool({ runId: run.runId, toolUseId: 'concurrent', content: 'ok' }, {});
    await ledger.checkpoint(afterTool);
    await ledger.checkpoint(final);
    expect(deltaJson).toBe(row().events_json);
  });

  it('falls back on a same-length tail rewrite and preserves its barrier', async () => {
    const ledger = await setup();
    state = undefined;
    await save(ledger, progress({ events: [{ kind: 'text', text: 'saved more' }, toolUse('a')] }));
    f.sql('UPDATE ai_chat_messages SET events_json = replace(events_json, ?, ?)', '"id":"a"', '"id":"b"');
    await save(ledger, progress({ events: [{ kind: 'text', text: 'saved more' }, toolUse('a'), toolResult('a')] }));
    expect(events()).toEqual([{ kind: 'text', text: 'saved more' }, toolUse('a'), toolResult('a'), toolUse('b')]);
    // The full path's receipt holds the stored events, the rewritten barrier included.
    expect(receipt()?.events).toEqual(events());
  });
});

describe('checkpoint deltas on PostgreSQL (PGlite)', () => {
  it('uses SQL character lengths for text replacement, appends, and concurrent-barrier fallback', async () => {
    const { PGlite } = createRequire(new URL('../../../../../db/package.json', import.meta.url))('@electric-sql/pglite');
    const kernel = openPgliteKernel<ChatDatabase>({ PGlite });
    try {
      const ddl = readFileSync(new URL('../../__tests__/pg-schema.sql', import.meta.url), 'utf8') + RUN_DDL.replaceAll('INTEGER', 'BIGINT');
      for (const statement of ddl.split(';').map(text => text.trim()).filter(Boolean)) await kernel.execute(sql.raw(statement));
      const history = createChatHistoryStore({ kernel, scope, isDaemonRunId });
      await history.create({ id: 'c' });
      const ledger = createChatRunLedger({ kernel, isDaemonRunId });
      await ledger.durable!.accept({ ...run, principalId: 'alice', workspaceId: 'ws', now: 1, request: { contextRef: '{}' } }, {});
      let state: CheckpointState | undefined;
      const save = (next: RunProgress) => ledger.checkpoint(next, { expected: state?.length, previous: state, onPersisted: value => { state = value; } });
      const saved = async () => (await kernel.run(db => db.selectFrom('ai_chat_messages').select('events_json').where('id', '=', 'a1').executeTakeFirstOrThrow())).events_json;
      await save(progress({ content: '😀', events: [{ kind: 'text', text: '😀' }] }));
      const parse = vi.spyOn(JSON, 'parse');
      await save(progress({ content: '😀 é', events: [{ kind: 'text', text: '😀 é' }] }));
      expect(parse).not.toHaveBeenCalled();
      await save(progress({ content: '😀 é', events: [{ kind: 'text', text: '😀 é' }, toolUse('t1')] }));
      expect(await saved()).toBe(JSON.stringify([{ kind: 'text', text: '😀 é' }, toolUse('t1')]));
      parse.mockRestore();
      await ledger.durable!.completeTool({ runId: run.runId, toolUseId: 't1', content: 'ok' }, {});
      await save(progress({ content: '😀 é!', events: [{ kind: 'text', text: '😀 é' }, toolUse('t1'), { kind: 'text', text: '!' }] }));
      expect(await saved()).toBe(JSON.stringify([{ kind: 'text', text: '😀 é' }, toolUse('t1'), { kind: 'text', text: '!' }, toolResult('t1')]));
      // #119: the receipt holds the stored barrier, so PostgreSQL's next save is a delta too.
      expect(JSON.stringify(state?.events)).toBe(await saved());
      await save(progress({ content: '😀 é!?', events: [{ kind: 'text', text: '😀 é' }, toolUse('t1'), { kind: 'text', text: '!?' }] }));
      expect(await saved()).toBe(JSON.stringify([{ kind: 'text', text: '😀 é' }, toolUse('t1'), { kind: 'text', text: '!?' }, toolResult('t1')]));
    } finally { await kernel.close(); }
  });
});

describe('hasActiveRuns', () => {
  it.each(['queued', 'running'] as const)('blocks %s assistant rows across owners without reading payloads or writing', async status => {
    const ledger = await setup({ runStatus: status });
    f.sql("UPDATE ai_chats SET owner_id = 'another-owner'");
    const queries: string[] = [];
    const original = f.kernel.run.bind(f.kernel);
    vi.spyOn(f.kernel, 'run').mockImplementation(work => original(db => work(db.withPlugin({
      transformQuery(args) { queries.push(JSON.stringify(args.node)); return args.node; },
      async transformResult(args) { return args.result; },
    }))));
    const before = writes();
    expect(await ledger.hasActiveRuns({}, {})).toBe(true);
    expect(writes()).toBe(before);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('LimitNode');
    expect(queries[0]).toContain('"value":1');
    expect(queries[0]).not.toMatch(/content|events_json|owner_id|UpdateQueryNode/);
  });

  it.each(['succeeded', 'failed', 'canceled', null])('ignores %s rows and non-assistant messages', async status => {
    const ledger = await setup();
    f.sql('UPDATE ai_chat_messages SET run_status = ?', status);
    expect(await ledger.hasActiveRuns()).toBe(false);
    f.sql("UPDATE ai_chat_messages SET role = 'user', run_status = 'running'");
    expect(await ledger.hasActiveRuns()).toBe(false);
    f.sql('DELETE FROM ai_chat_messages');
    expect(await ledger.hasActiveRuns()).toBe(false);
  });
});

describe('bounded delta receipts and commit ordering', () => {
  it('keeps only a bounded suffix and SQL character lengths for a multi-MB tool tail', async () => {
    const ledger = await setup();
    const text = '😀'.repeat(600_000);
    const next = progress({ content: 'saved 😀', events: [{ kind: 'tool_result', toolUseId: 'huge', content: text, isError: false }] });
    let receipt: CheckpointState | undefined;
    await ledger.checkpoint(next, { onPersisted: state => { receipt = state; } });
    expect(receipt!.tail.length).toBeLessThanOrEqual(256);
    expect(receipt!.contentLength).toBe(7);
    expect(receipt!.tailLength).toBe([...JSON.stringify(next.events[0]) + ']'].length);
  });

  it('never publishes a receipt from a rolled-back transaction', async () => {
    const ledger = await setup();
    const transaction = f.kernel.transaction.bind(f.kernel);
    vi.spyOn(f.kernel, 'transaction').mockImplementation(work => transaction(async () => {
      await work();
      throw new Error('commit refused');
    }));
    const persisted = vi.fn();
    await expect(ledger.checkpoint(progress(), { onPersisted: persisted })).rejects.toThrow('commit refused');
    expect(persisted).not.toHaveBeenCalled();
    expect(row().content).toBe('saved');
  });

  it('idle existence reads use the covering partial index', async () => {
    await setup();
    const plan = f.rows<{ detail: string }>("EXPLAIN QUERY PLAN SELECT id FROM ai_chat_messages WHERE role = ? AND run_status IN ('queued', 'running') LIMIT 1", 'assistant');
    expect(plan.map(row => row.detail).join(' ')).toContain('COVERING INDEX idx_ai_chat_messages_active');
  });
});

it('a same-length rewrite before a long identical suffix cannot pass the bounded delta guard', async () => {
  const ledger = await setup();
  const tail: AgentEvent = { kind: 'tool_result', toolUseId: 'a', content: 'same suffix'.repeat(1000), isError: false };
  const base = progress({ events: [{ kind: 'text', text: 'saved more' }, tail] });
  let receipt: CheckpointState | undefined;
  await ledger.checkpoint(base, { onPersisted: value => { receipt = value; } });
  const suffix = receipt!.tail;
  f.sql('UPDATE ai_chat_messages SET events_json = replace(events_json, ?, ?)', '"toolUseId":"a"', '"toolUseId":"b"');
  expect(row().events_json!.endsWith(suffix)).toBe(true);
  const parse = vi.spyOn(JSON, 'parse');
  await ledger.checkpoint({ ...base, events: [...base.events, toolUse('next')] },
    { previous: receipt, expected: receipt!.length });
  expect(parse).toHaveBeenCalledTimes(1);
  expect(events()).toContainEqual({ ...tail, toolUseId: 'b' });
});

describe('settling a claimed rendered surface', () => {
  const call: AgentEvent = {
    kind: 'tool_use', id: 'render', name: 'mcp__jini__execute_delegated_tool',
    input: { toolId: 'assistant_render_ui' },
  };
  const surface: AgentEvent = {
    kind: 'ext', name: 'a2ui', data: { version: 'v1.0', createSurface: { surfaceId: 'chart' } },
  };
  const placement = { runId: run.runId, toolUseId: 'render', surfaceId: 'chart' };

  it.each([
    { evidence: 'no call', used: false, rendered: false, receipts: [placement], expected: 'failed' },
    { evidence: 'render refused', used: true, rendered: false, receipts: [placement], expected: 'failed' },
    { evidence: 'prior run placement', used: true, rendered: true, receipts: [{ ...placement, runId: 'previous' }], expected: 'failed' },
    { evidence: 'no placement', used: true, rendered: true, receipts: [], expected: 'failed' },
    { evidence: 'placed successful render', used: true, rendered: true, receipts: [placement], expected: 'succeeded' },
    { evidence: 'placed unconfirmed render', used: true, rendered: undefined, receipts: [placement], expected: 'succeeded' },
  ] as const)('settles with $expected for $evidence', async ({ used, rendered, receipts, expected }) => {
    const ledger = await setup();
    const content = 'Here are the charts.';
    const receipt: AgentEvent = { kind: 'tool_result', toolUseId: 'render', isError: false, content: JSON.stringify(rendered === undefined ? { delivered: true, renderStatus: 'unconfirmed' } : { rendered }) };
    const finalEvents: AgentEvent[] = used ? [call, surface, receipt] : [surface];
    finalEvents.push({ kind: 'text', text: content });
    expect(await ledger.settle({
      ...progress({ content, events: finalEvents }), status: 'succeeded', endedAt: 73, surfacePlacements: receipts,
    })).toBe(true);
    expect(row()).toMatchObject({ run_status: expected, content, ended_at: 73 });
    const failures = events().filter(event => event.kind === 'status' && event.code === 'claimed_surface_incomplete');
    expect(failures).toEqual(expected === 'failed' ? [{
      kind: 'status', code: 'claimed_surface_incomplete', label: 'The assistant claimed a surface that was not confirmed on screen.',
    }] : []);
  });
});
