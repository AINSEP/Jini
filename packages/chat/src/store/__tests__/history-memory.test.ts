/**
 * @file Memory measurement for the paths that restarted the CMS host's site server: a long, screenshot-heavy
 * chat's history load, and the run ledger's checkpoint fallback and settlement of one huge turn.
 *
 * The fixture mirrors the owner's real chat.db (measured 2026-12-15, read-only): 46 messages and
 * ~182 MB of events_json. One Codex + Playwright assistant turn is ~86 MB across ~1,958 events:
 * 1,237 `raw` events (49 MB: 467 whole frames, the rest 65,536-char chunks of over-long frames that
 * repeat tool_results' base64 screenshots),
 * 348 tool_results (19 MB, 82 with screenshots) and 349 tool_uses (17 MB, two 6 MB inputs).
 * A second turn is the same shape at 78% scale (~67 MB).
 *
 * Numbers are printed as `[chat-memory] {...}` lines. Measure one scenario per process
 * (`vitest run <this file> -t history`) so an earlier scenario's freed pages do not hide RSS growth.
 * - `livePeakMiB`: max post-GC heapUsed+external at every await point of the history stream. This
 *   is retention, and deterministic: it is what one in-flight history response pins.
 * - `rssPeakMiB`: max process RSS sampled every 2 ms from a worker thread, minus the post-GC
 *   baseline. RSS is what that host's guard reads; it under-reports when freed pages get reused.
 * - `jsonMiB`: characters passed through JSON.parse plus characters JSON.stringify produced.
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { ensureChatHistoryTables } from '../sqlite/index.js';
import type { ChatDatabase } from '../runtime/kernel.js';
import { createChatHistoryStore } from '../runtime/chat-history-store.js';
import { createChatRunLedger } from '../runtime/run-ledger.js';
import { compactChatEvents } from '../runtime/compact-events.js';
import { RUN_DDL } from '../runtime/__tests__/runtime-fixture.js';

const require = createRequire(new URL('../../../../db/package.json', import.meta.url));
const Database = require('better-sqlite3');

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;
const MiB = 1024 * 1024;
const mib = (bytes: number) => Math.round(bytes / MiB * 100) / 100;
const live = () => { gc(); gc(); const m = process.memoryUsage(); return m.heapUsed + m.external; };

const scope = { scopeId: 'ws', ownerKind: 'user', ownerId: 'alice' } as const;
const isDaemonRunId = ({ runId }: { runId: string }) => runId.startsWith('daemon-');
const HEAVY = [{ id: 'a1', scale: 1 }, { id: 'a21', scale: 0.78 }] as const;

/** The runtime's over-long line fallback: a JSONL line over 64 KiB reaches `raw` as 65,536-char chunks. */
const CHUNK = 65_536;
function chunked(line: string): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (let at = 0; at < line.length; at += CHUNK) out.push({ kind: 'raw', line: line.slice(at, at + CHUNK) });
  return out;
}

/**
 * One Codex + Playwright turn shaped like the owner's 86 MB message (position 37 breakdown in
 * `.artifacts/memory/raw-frame-samples.json`): 467 whole raw frames (~2.8 MB) and 108 chunk runs
 * of an `item.completed` mcp_tool_call frame carrying screenshot copies, each ~6 chunks of exactly
 * 65,536 chars plus a ~44 K tail (~46 MB). A short whole frame follows some runs directly, so the
 * strict tail rule is exercised. 349 tool_uses (two 6 MB inputs) and 349 tool_results (82 images).
 */
function heavyTurn(scale: number, { onlyCopy = false }: { onlyCopy?: boolean } = {}): AgentEvent[] {
  const n = (count: number) => Math.round(count * scale);
  const uses = n(349), imageCount = n(82), runs = n(108), whole = n(467);
  const images = Array.from({ length: imageCount }, () => randomBytes(97_000).toString('base64'));
  const bigInputs = new Set([n(100), n(250)]);
  const events: AgentEvent[] = [{ kind: 'text', text: 'Working on the page.' }];
  let frames = 0, run = 0, image = 0;
  for (let i = 0; i < uses; i++) {
    events.push({ kind: 'tool_use', id: `t${i}`, name: 'mcp__playwright__browser_run_code_unsafe',
      input: { code: (bigInputs.has(i) ? 'x'.repeat(6_000_000) : 'y'.repeat(15_000)) } });
    for (; run < (i + 1) * runs / uses; run++) {
      const copies = [0, 1, 2].map(k => ({ type: 'image', mimeType: 'image/png', data: images[(run + k) % imageCount] }));
      // On the real chat every chunked frame's item id is a stored tool_result's toolUseId (71 of
      // 71 runs); `onlyCopy` gives the frame an id nothing else holds, so it is the only copy.
      const frame = JSON.stringify({ type: 'item.completed', item: { id: onlyCopy ? `item_${run}` : `t${i}`, type: 'mcp_tool_call',
        server: 'playwright', tool: 'browser_run_code_unsafe', status: 'completed', result: { content: copies }, pad: 'p'.repeat(49_000) } });
      events.push(...chunked(frame));
    }
    for (; frames < (i + 1) * whole / uses; frames++) {
      events.push({ kind: 'raw', line: JSON.stringify({ type: 'item.updated', n: frames, delta: 'z'.repeat(5_900) }) });
    }
    const data = i % Math.floor(uses / imageCount) === 0 && image < imageCount ? images[image++] : undefined;
    events.push({ kind: 'tool_result', toolUseId: `t${i}`, content: 'r'.repeat(24_000), isError: false,
      ...(data ? { media: [{ type: 'image' as const, mimeType: 'image/png', data }] } : {}) });
  }
  events.push({ kind: 'text', text: ' Done.' });
  return events;
}

/** A temp-file SQLite chat.db with the run tables, like the host's. */
function openDb() {
  const dir = mkdtempSync(join(tmpdir(), 'chat-memory-'));
  const db = new Database(join(dir, 'chat.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureChatHistoryTables({ db });
  db.exec(RUN_DDL);
  const kernel = sqliteKernel<ChatDatabase>({ source: db });
  return { db, kernel, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
let opened: ReturnType<typeof openDb> | undefined;
afterEach(() => { opened?.close(); opened = undefined; });

/** Insert the 46-message chat exactly as pre-fix writers stored it (whole events, raw frames and all). */
async function seedLegacyChat({ running = false, onlyCopy = false }: { running?: boolean; onlyCopy?: boolean } = {}) {
  opened = openDb();
  const store = createChatHistoryStore({ kernel: opened.kernel, scope, isDaemonRunId }, { now: () => 1 });
  await store.create({ id: 'c' });
  const insert = opened.db.prepare(`INSERT INTO ai_chat_messages (id, conversation_id, role, content, events_json, run_id,
    run_status, position, created_at) VALUES (?, 'c', ?, ?, ?, ?, ?, ?, ?)`);
  for (let position = 0; position < 46; position++) {
    const role = position % 2 === 0 ? 'user' : 'assistant';
    const id = (role === 'user' ? 'u' : 'a') + position;
    const heavy = HEAVY.find(entry => entry.id === id);
    const events = heavy ? heavyTurn(heavy.scale, { onlyCopy }) : role === 'assistant' ? [{ kind: 'text', text: `answer ${position}` }] : null;
    const status = role === 'user' ? null : running && id === 'a1' ? 'running' : 'succeeded';
    insert.run(id, role, `${role} ${position}`, events ? JSON.stringify(events) : null, role === 'user' ? null : `daemon-${id}`,
      status, position, position);
  }
  return store;
}

function largestRow(): number {
  return Number(opened!.db.prepare('SELECT max(length(events_json)) AS n FROM ai_chat_messages').get().n);
}

function storedBytes(): number {
  return Number(opened!.db.prepare('SELECT sum(length(events_json)) AS n FROM ai_chat_messages').get().n);
}

/** Peak RSS growth over the post-GC baseline, sampled from a worker so synchronous parses are seen. */
async function rssPeak(operation: () => Promise<void>): Promise<number> {
  const shared = new BigInt64Array(new SharedArrayBuffer(16));
  const worker = new Worker(`const { workerData } = require('node:worker_threads');
    const v = new BigInt64Array(workerData), pause = new Int32Array(new SharedArrayBuffer(4));
    while (Atomics.load(v, 1) === 0n) {
      const rss = BigInt(process.memoryUsage.rss());
      if (rss > Atomics.load(v, 0)) Atomics.store(v, 0, rss);
      Atomics.wait(pause, 0, 0, 2);
    }`, { eval: true, workerData: shared.buffer });
  while (Atomics.load(shared, 0) === 0n) await new Promise(resolve => setTimeout(resolve, 5));
  live();
  const base = process.memoryUsage.rss();
  Atomics.store(shared, 0, BigInt(base));
  try { await operation(); } finally {
    Atomics.store(shared, 1, 1n);
    await new Promise(resolve => worker.once('exit', resolve));
  }
  return Number(Atomics.load(shared, 0)) - base;
}

/** Characters through JSON.parse plus characters JSON.stringify returned while `operation` ran. */
async function jsonTraffic(operation: () => Promise<void>): Promise<number> {
  const { parse, stringify } = JSON;
  let chars = 0;
  JSON.parse = ((text: string, reviver?: never) => { chars += String(text).length; return parse(text, reviver); }) as typeof JSON.parse;
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    const out = stringify(...args); chars += out?.length ?? 0; return out;
  }) as typeof JSON.stringify;
  try { await operation(); } finally { JSON.parse = parse; JSON.stringify = stringify; }
  return chars;
}

/** Vitest may swallow console output; `CHAT_MEMORY_REPORT=<file>` appends each line there too. */
function report(scenario: string, values: Record<string, number>) {
  const line = `[chat-memory] ${JSON.stringify({ scenario, ...values })}`;
  console.log(line);
  if (process.env.CHAT_MEMORY_REPORT) appendFileSync(process.env.CHAT_MEMORY_REPORT, line + '\n');
}

/** Drain the history stream, discarding chunks as a socket write would, and count its bytes. */
async function drain(chunks: AsyncIterable<string>, onChunk: () => void = () => {}): Promise<number> {
  let length = 0;
  for await (const chunk of chunks) { length += chunk.length; onChunk(); }
  return length;
}

describe('heavy chat memory (46 messages, ~182 MB legacy events_json)', () => {
  it('history: one messagesJson response over the legacy rows', async () => {
    const store = await seedLegacyChat();
    const bytes = storedBytes();
    const base = live();
    let peak = 0;
    const length = await drain(await store.messagesJson!({ conversationId: 'c' }), () => { peak = Math.max(peak, live() - base); });
    const rss = await rssPeak(async () => { await drain(await store.messagesJson!({ conversationId: 'c' })); });
    report('history', { storedMiB: mib(bytes), responseMiB: mib(length), livePeakMiB: mib(peak), rssPeakMiB: mib(rss) });
    expect(length).toBeGreaterThan(bytes);
    // Payloads are read one row at a time, so the live peak is bounded by the largest row (it
    // was the whole chat, 1.8x the largest row here, when every row was read up front).
    expect(peak).toBeLessThan(largestRow() * 1.25);
  }, 300_000);

  it('ledger: full checkpoint fallback, then settlement, of the 86 MB running turn', async () => {
    await seedLegacyChat({ running: true });
    const ledger = createChatRunLedger({ kernel: opened!.kernel, isDaemonRunId });
    const run = { conversationId: 'c', messageId: 'a1', runId: 'daemon-a1' };
    const events = heavyTurn(1);
    let checkpointRss = 0, settleRss = 0;
    const checkpointJson = await jsonTraffic(async () => {
      checkpointRss = await rssPeak(async () => { expect(await ledger.checkpoint({ ...run, content: 'assistant 1 more', events })).toBe(true); });
    });
    const settleJson = await jsonTraffic(async () => {
      settleRss = await rssPeak(async () => {
        expect(await ledger.settle({ ...run, content: 'assistant 1 done', events, status: 'succeeded', endedAt: 9 })).toBe(true);
      });
    });
    const saved = Number(opened!.db.prepare("SELECT length(events_json) AS n FROM ai_chat_messages WHERE id = 'a1'").get().n);
    report('ledger', { checkpointJsonMiB: mib(checkpointJson), checkpointRssPeakMiB: mib(checkpointRss),
      settleJsonMiB: mib(settleJson), settleRssPeakMiB: mib(settleRss), settledEventsMiB: mib(saved) });
  }, 300_000);

  it('compact: one-time rewrite of the legacy rows, then a history load over them', async () => {
    const store = await seedLegacyChat();
    const before = storedBytes();
    let result: Awaited<ReturnType<typeof compactChatEvents>> | undefined;
    const json = await jsonTraffic(async () => {
      const rss = await rssPeak(async () => { result = await compactChatEvents({ kernel: opened!.kernel }, { batchSize: 8 }); });
      report('compact', { storedBeforeMiB: mib(before), storedAfterMiB: mib(storedBytes()), rssPeakMiB: mib(rss),
        rewritten: result!.rewritten, scanned: result!.scanned });
    });
    expect(result!.rewritten).toBe(2);
    expect(storedBytes()).toBeLessThan(before / 3);
    const again = await compactChatEvents({ kernel: opened!.kernel });
    expect(again).toEqual({ scanned: 2, rewritten: 0, skipped: 0, charsBefore: 0, charsAfter: 0 });
    const base = live();
    let peak = 0;
    await drain(await store.messagesJson!({ conversationId: 'c' }), () => { peak = Math.max(peak, live() - base); });
    report('compact-history', { compactJsonMiB: mib(json), storedMiB: mib(storedBytes()), livePeakMiB: mib(peak) });
    expect(peak).toBeLessThan(largestRow() * 1.25);
  }, 300_000);

  it('only-copy: compaction keeps a chunk run\'s tool output when the run is its only copy', async () => {
    const store = await seedLegacyChat({ onlyCopy: true });
    const before = storedBytes();
    const result = await compactChatEvents({ kernel: opened!.kernel }, { batchSize: 8 });
    expect(result.rewritten).toBe(2);
    let response = '';
    for await (const chunk of await store.messagesJson!({ conversationId: 'c' })) response += chunk;
    const { messages } = JSON.parse(response) as { messages: Array<{ id: string; events?: AgentEvent[] }> };
    const events = messages.find(message => message.id === 'a1')!.events!;
    const rebuilt = events.filter((event): event is Extract<AgentEvent, { kind: 'tool_result' }> => event.kind === 'tool_result' && event.toolUseId.startsWith('item_'));
    report('only-copy', { storedBeforeMiB: mib(before), storedAfterMiB: mib(storedBytes()), rebuiltResults: rebuilt.length });
    // Every chunked frame's result survives, with its three screenshots as media.
    expect(rebuilt).toHaveLength(108);
    expect(rebuilt.every(event => event.media?.length === 3 && !event.isError)).toBe(true);
    expect(events.some(event => event.kind === 'raw' && event.line.length === 65_536)).toBe(false);
  }, 300_000);

  it('list: the chat list counts mid-run user messages over the legacy rows', async () => {
    const store = await seedLegacyChat();
    let conversations: Awaited<ReturnType<typeof store.list>> = [];
    const started = performance.now();
    for (let round = 0; round < 5; round++) conversations = await store.list();
    const ms = (performance.now() - started) / 5;
    const rss = await rssPeak(async () => { conversations = await store.list(); });
    report('list', { msPerList: Math.round(ms * 10) / 10, rssPeakMiB: mib(rss) });
    expect(conversations.map(conversation => conversation.messageCount)).toEqual([46]);
  }, 300_000);

  it('writes: storing the chat through the public append path', async () => {
    opened = openDb();
    const store = createChatHistoryStore({ kernel: opened.kernel, scope, isDaemonRunId }, { now: () => 1 });
    await store.create({ id: 'c' });
    for (let position = 0; position < 46; position++) {
      const role = position % 2 === 0 ? 'user' : 'assistant';
      const id = (role === 'user' ? 'u' : 'a') + position;
      const heavy = HEAVY.find(entry => entry.id === id);
      await store.appendMessage({ conversationId: 'c', message: { id, role, content: `${role} ${position}`,
        ...(heavy ? { events: heavyTurn(heavy.scale) } : {}) } });
    }
    const heavy = opened.db.prepare(`SELECT length(events_json) AS bytes, json_array_length(events_json) AS events,
      (SELECT count(*) FROM json_each(events_json) WHERE value ->> '$.kind' = 'raw') AS raw
      FROM ai_chat_messages WHERE id = 'a1'`).get();
    report('writes', { storedMiB: mib(storedBytes()), heavyMiB: mib(heavy.bytes), heavyEvents: heavy.events, heavyRawEvents: heavy.raw });
    expect(storedBytes()).toBeGreaterThan(0);
  }, 300_000);
});
