/**
 * Measures how many bytes of screenshot media the live event log retains for a run, through the real
 * stdout -> agent-runtime parser -> daemon translation -> `RunLifecycle.emit` -> in-memory `EventLog`
 * path. It exists because months of "memory fixes" reduced idle overhead while the expensive path, a
 * long screenshot-heavy run, was never measured (the CMS host's desktop app, 1.5 GB RSS, 2026-12).
 *
 * "Retained bytes" is the sum of each retained entry's serialized `data`, which is what the log holds
 * live and what a reconnecting client replays. Each fixture image starts with a unique tag, so the
 * number of copies of each screenshot is counted exactly rather than estimated.
 */
import { wireChildLifecycle } from '../child-lifecycle.js';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import type { EventLogEntry } from '@jini-ai/protocol';
import { createInMemoryEventLog, SUGGESTED_MAX_EVENT_LOG_BYTES, SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createDelegatedToolBridge } from '../../delegated-tool-bridge.js';
import { createDelegatedResultCorrelation } from '../../delegated-result-correlation.js';
import type { DelegatedResultCorrelation } from '../../delegated-result-correlation.js';
import { delegatedResultMarker } from '@jini-ai/protocol';
import type { ToolExecutor } from '../../tool-executor-types.js';
import { createFakeChild, createDef, stopResult } from './r8a-rig.js';
import { agentRuntimeFixture } from './runtime-fixture.js';

/** A base64 PNG-looking payload of exactly `size` characters, tagged so its copies can be counted. */
function screenshot(index: number, size: number): { tag: string; data: string } {
  const tag = `iVBORw0KGgoTAG${String(index).padStart(5, '0')}X`;
  return { tag, data: tag + 'A'.repeat(size - tag.length) };
}

interface Measurement { readonly bytes: number; readonly byKind: Record<string, number>; readonly copies: number; readonly entries: number }

function measure(entries: readonly EventLogEntry[], tags: readonly string[]): Measurement {
  const byKind: Record<string, number> = {};
  let bytes = 0;
  let copies = 0;
  for (const entry of entries) {
    const text = JSON.stringify(entry.data) ?? '';
    const size = Buffer.byteLength(text);
    bytes += size;
    const payload = entry.data as { type?: unknown } | undefined;
    const kind = entry.event === 'agent' && typeof payload?.type === 'string' ? `agent:${payload.type}` : entry.event;
    byKind[kind] = (byKind[kind] ?? 0) + size;
    for (const tag of tags) for (let at = text.indexOf(tag); at !== -1; at = text.indexOf(tag, at + 1)) copies += 1;
  }
  return { bytes, byKind, copies, entries: entries.length };
}

const PIPE_READ_CHARS = 65_536;
const MB = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/**
 * The log's byte budget is off by default; the copy-counting fixtures say so explicitly, because they
 * measure what the pipeline stores, not the budget's slimming. The budget fixture at the end opts in.
 */
const NO_BUDGET = { maxBytesPerRun: null, maxTotalBytes: null } as const;

async function rig(streamFormat: 'json-event-stream' | 'claude-stream-json', delegatedResultCorrelation?: DelegatedResultCorrelation, budget: { maxBytesPerRun?: number | null; maxTotalBytes?: number | null } = NO_BUDGET) {
  const eventLog = createInMemoryEventLog({}, { terminalRetentionMs: null, ...budget });
  const lifecycle = createRunLifecycle({ eventLog });
  const { run } = await lifecycle.start({ contextRef: 'memory' });
  const child = createFakeChild(7300);
  const def = streamFormat === 'json-event-stream'
    ? createDef({ eventParser: 'codex', streamFormat })
    : createDef({ streamFormat, promptInputFormat: 'stream-json' });
  const runtime = agentRuntimeFixture();
  wireChildLifecycle({
    runId: run.id, lifecycle, child: child as unknown as ChildProcess,
    streams: runtime.streams, strategies: runtime.strategies, identityKind: runtime.models.identityKind,
    def, streamFormat, onCleanupFailure: vi.fn(), cleanupStagedFiles: async () => {},
    journal: undefined, continuation: undefined, classifyFailure: undefined,
    bufferedStdoutMaxBytes: 1024, expectsJiniBridge: false, bridgeProbeEntry: undefined,
    probeMcpBridge: vi.fn(), listProcessSnapshots: async () => [],
    collectProcessTreePids: () => [], stopProcesses: async () => stopResult,
    ...(delegatedResultCorrelation ? { delegatedResultCorrelation } : {}),
  });
  let reads = 0;
  // The OS hands a child's stdout over in pipe-sized reads of at most 64 KiB, whatever the line length.
  const write = (frame: unknown) => {
    const line = `${JSON.stringify(frame)}\n`;
    for (let at = 0; at < line.length; at += PIPE_READ_CHARS) { child.stdout.emit('data', line.slice(at, at + PIPE_READ_CHARS)); reads += 1; }
  };
  const replayAll = async () => {
    const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
    if (replay.kind !== 'ok') throw new Error(`replay failed: ${replay.kind}`);
    return replay.entries;
  };
  const close = async () => {
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    return replayAll();
  };
  return { lifecycle, runId: run.id, write, close, replayAll, reads: () => reads };
}

/** Entries of one kind whose serialized data contains any of the tags. */
function withTags(entries: readonly EventLogEntry[], tags: readonly string[], kind: (entry: EventLogEntry) => boolean): number {
  return entries.filter(entry => kind(entry) && tags.some(tag => JSON.stringify(entry.data).includes(tag))).length;
}
const isRaw = (entry: EventLogEntry) => entry.event === 'agent' && (entry.data as { type?: unknown }).type === 'raw';
const isStdout = (entry: EventLogEntry) => entry.event === 'stdout';
const isToolResult = (entry: EventLogEntry) => entry.event === 'agent' && (entry.data as { type?: unknown }).type === 'tool_result';

it('Codex: a 400 KB screenshot frame read as seven 64 KiB pieces is one tool_result, with no raw or stdout slices', async () => {
  const { write, close, reads } = await rig('json-event-stream');
  const shot = screenshot(0, 400_000);
  const item = { id: 'item_0', type: 'mcp_tool_call', server: 'playwright', tool: 'browser_take_screenshot', arguments: {} };
  write({ type: 'item.started', item: { ...item, status: 'in_progress' } });
  const before = reads();
  write({ type: 'item.completed', item: { ...item, status: 'completed', error: null, result: { content: [{ type: 'image', data: shot.data, mimeType: 'image/jpeg' }], structured_content: null } } });
  expect(reads() - before).toBe(7);
  const entries = await close();
  const m = measure(entries, [shot.tag]);
  console.log(`[memory] codex 7-piece frame: ${entries.filter(isStdout).length} stdout entries (${withTags(entries, [shot.tag], isStdout)} with base64), ${m.entries} entries, ${MB(m.bytes)} retained, ${m.copies} copies`, JSON.stringify(Object.fromEntries(Object.entries(m.byKind).map(([k, v]) => [k, MB(v)]))));
  expect(entries.filter(isToolResult).length).toBe(1);
  expect(withTags(entries, [shot.tag], isToolResult)).toBe(1);
  expect(entries.filter(isRaw)).toEqual([]);
  // One stdout event for the read that completed the line, with the pixels summarized.
  expect(withTags(entries, [shot.tag], isStdout)).toBe(0);
  expect(entries.filter(isStdout).map(entry => (entry.data as { chunk: string }).chunk).join('')).toContain('[image image/jpeg; 400000 base64 characters]');
  expect(m.copies).toBe(1);
});

// Shape of the CMS host's measured Codex chat (2026-12-15, one assistant message): 82 Playwright MCP results
// with images, whose frames arrived as 343 pipe reads carrying base64, among 1,237 saved stdout pieces.
const CODEX_CALLS = 82;
const CODEX_IMAGE_CHARS = 270_000; // ~4.2 pipe reads per frame, as measured (343 / 82)
const CODEX_READS = 1237;

it('Codex: screenshots in long MCP frames are retained once, in the tool_result', async () => {
  const { write, close, reads } = await rig('json-event-stream');
  const shots = Array.from({ length: CODEX_CALLS }, (_, i) => screenshot(i, CODEX_IMAGE_CHARS));
  write({ type: 'thread.started', thread_id: 'thread-1' });
  write({ type: 'turn.started' });
  for (let call = 0; call < CODEX_CALLS; call += 1) {
    const base = { id: `item_${call}`, type: 'mcp_tool_call', server: 'playwright', tool: 'browser_take_screenshot', arguments: { fullPage: false } };
    const result = { content: [{ type: 'image', data: shots[call]!.data, mimeType: 'image/jpeg' }, { type: 'text', text: 'ok' }], structured_content: null };
    write({ type: 'item.started', item: { ...base, status: 'in_progress' } });
    write({ type: 'item.updated', item: { ...base, status: 'in_progress' } });
    write({ type: 'item.completed', item: { ...base, status: 'completed', error: null, result } });
  }
  // The rest of the reads are small frames (reasoning progress and the like).
  for (let r = 0; reads() < CODEX_READS - 1; r += 1) write({ type: 'item.updated', item: { id: `r${r}`, type: 'reasoning', text: 'thinking about the page' } });
  write({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  const entries = await close();
  const tags = shots.map(shot => shot.tag);
  const m = measure(entries, tags);
  console.log(`[memory] codex: ${reads()} pipe reads, ${entries.filter(isStdout).length} stdout entries (${withTags(entries, tags, isStdout)} with base64), ${m.entries} entries, ${MB(m.bytes)} retained, ${m.copies} screenshot copies for ${CODEX_CALLS} screenshots`, JSON.stringify(Object.fromEntries(Object.entries(m.byKind).map(([k, v]) => [k, MB(v)]))));
  expect(reads()).toBe(CODEX_READS);
  expect(withTags(entries, tags, isToolResult)).toBe(CODEX_CALLS);
  expect(withTags(entries, tags, isRaw)).toBe(0);
  expect(withTags(entries, tags, isStdout)).toBe(0);
  expect(m.copies).toBe(CODEX_CALLS);
});

const CLAUDE_CALLS = 200;
const CLAUDE_IMAGE_CHARS = 500_000;

it('Claude: a delegated screenshot is not copied again into stdout diagnostics', async () => {
  const { lifecycle, runId, write, close } = await rig('claude-stream-json');
  const shots = Array.from({ length: CLAUDE_CALLS }, (_, i) => screenshot(i, CLAUDE_IMAGE_CHARS));
  let current = 0;
  const toolExecutor = {
    execute: async () => ({ status: 'completed', output: { content: [{ type: 'image', data: shots[current]!.data, mimeType: 'image/png' }, { type: 'text', text: 'Captured.' }] } }),
  } as unknown as ToolExecutor;
  const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
  write({ type: 'system', subtype: 'init', model: 'claude', session_id: 's1' });
  for (current = 0; current < CLAUDE_CALLS; current += 1) {
    const cliId = `toolu_${current}`;
    write({ type: 'assistant', message: { content: [{ type: 'tool_use', id: cliId, name: 'mcp__jini__execute_delegated_tool', input: { toolId: 'page.screenshot' } }] } });
    // The MCP server calls the bridge while the CLI waits; the CLI then echoes what it received.
    await bridge.execute({ runId, toolUseId: `bridge_${current}`, toolId: 'page.screenshot', principal: { kind: 'agent', id: 'a' } as never, input: {} });
    write({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: cliId, content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: shots[current]!.data } },
      { type: 'text', text: 'Captured.' },
    ] }] } });
  }
  write({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
  const entries = await close();
  const m = measure(entries, shots.map(shot => shot.tag));
  console.log(`[memory] claude: ${m.entries} entries, ${MB(m.bytes)} retained, ${m.copies} screenshot copies for ${CLAUDE_CALLS} screenshots`, JSON.stringify(Object.fromEntries(Object.entries(m.byKind).map(([k, v]) => [k, MB(v)]))));
  const tags = shots.map(shot => shot.tag);
  expect(withTags(entries, tags, isStdout)).toBe(0);
  // Still two copies per screenshot: the bridge's tool_result media and the CLI's echo of it.
  expect(m.copies).toBe(2 * CLAUDE_CALLS);
});

// The fix for the second copy above, measured: the host opts in to result markers
// (JINI_DELEGATED_RESULT_MARKERS=1 on the MCP server) and shares one correlation with the bridge
// and the executor. The daemon then verifies each echo and keeps a note in its place.
const correlation = () => createDelegatedResultCorrelation({ crypto: { digest: ({ token }: { token: string }) => token.length + ':' + token.slice(0, 64) + token.slice(-64) } as never });

it('Claude with result markers and correlation: each delegated screenshot is retained once', async () => {
  const shared = correlation();
  const { lifecycle, runId, write, close } = await rig('claude-stream-json', shared);
  const shots = Array.from({ length: CLAUDE_CALLS }, (_, i) => screenshot(i, CLAUDE_IMAGE_CHARS));
  let current = 0;
  const toolExecutor = {
    execute: async () => ({ status: 'completed', output: { content: [{ type: 'image', data: shots[current]!.data, mimeType: 'image/png' }, { type: 'text', text: 'Captured.' }] } }),
  } as unknown as ToolExecutor;
  const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor }, { delegatedResultCorrelation: shared });
  write({ type: 'system', subtype: 'init', model: 'claude', session_id: 's1' });
  for (current = 0; current < CLAUDE_CALLS; current += 1) {
    const cliId = `toolu_${current}`;
    write({ type: 'assistant', message: { content: [{ type: 'tool_use', id: cliId, name: 'mcp__jini__execute_delegated_tool', input: { toolId: 'page.screenshot' } }] } });
    await bridge.execute({ runId, toolUseId: `bridge_${current}`, toolId: 'page.screenshot', principal: { kind: 'agent', id: 'a' } as never, input: {} });
    write({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: cliId, content: [
      delegatedResultMarker({ toolUseId: `bridge_${current}` }),
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: shots[current]!.data } },
      { type: 'text', text: 'Captured.' },
    ] }] } });
  }
  write({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
  const entries = await close();
  const tags = shots.map(shot => shot.tag);
  const m = measure(entries, tags);
  console.log(`[memory] claude + correlation: ${m.entries} entries, ${MB(m.bytes)} retained, ${m.copies} screenshot copies for ${CLAUDE_CALLS} screenshots`);
  expect(m.copies).toBe(CLAUDE_CALLS);
});

it('Codex with result markers and correlation: each delegated screenshot is retained once', async () => {
  const shared = correlation();
  const { lifecycle, runId, write, close } = await rig('json-event-stream', shared);
  const shots = Array.from({ length: CODEX_CALLS }, (_, i) => screenshot(i, CODEX_IMAGE_CHARS));
  let current = 0;
  const toolExecutor = {
    execute: async () => ({ status: 'completed', output: { content: [{ type: 'image', data: shots[current]!.data, mimeType: 'image/png' }, { type: 'text', text: 'Captured.' }] } }),
  } as unknown as ToolExecutor;
  const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor }, { delegatedResultCorrelation: shared });
  write({ type: 'thread.started', thread_id: 'thread-1' });
  for (current = 0; current < CODEX_CALLS; current += 1) {
    const base = { id: `item_${current}`, type: 'mcp_tool_call', server: 'jini', tool: 'execute_delegated_tool', arguments: { toolId: 'page.screenshot', input: {} } };
    write({ type: 'item.started', item: { ...base, status: 'in_progress' } });
    await bridge.execute({ runId, toolUseId: `bridge_${current}`, toolId: 'page.screenshot', principal: { kind: 'agent', id: 'a' } as never, input: {} });
    write({ type: 'item.completed', item: { ...base, status: 'completed', error: null, result: { content: [
      delegatedResultMarker({ toolUseId: `bridge_${current}` }),
      { type: 'image', data: shots[current]!.data, mimeType: 'image/png' },
      { type: 'text', text: 'Captured.' },
    ], structured_content: null } } });
  }
  write({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  const entries = await close();
  const tags = shots.map(shot => shot.tag);
  const m = measure(entries, tags);
  console.log(`[memory] codex + correlation: ${m.entries} entries, ${MB(m.bytes)} retained, ${m.copies} screenshot copies for ${CODEX_CALLS} screenshots`);
  expect(m.copies).toBe(CODEX_CALLS);
});

// A Playwright `browser_snapshot` result is the page's whole accessibility tree as text; on a large
// page that is hundreds of KB per call, and nothing summarizes text the way images are summarized.
const SNAPSHOT_CALLS = 82;
const SNAPSHOT_CHARS = 600_000;

it('Codex: result text past 64 KiB is cut in the run log, with a marker naming the kept and total bytes', async () => {
  const { write, close } = await rig('json-event-stream');
  write({ type: 'thread.started', thread_id: 'thread-1' });
  for (let call = 0; call < SNAPSHOT_CALLS; call += 1) {
    const base = { id: `snap_${call}`, type: 'mcp_tool_call', server: 'playwright', tool: 'browser_snapshot', arguments: {} };
    write({ type: 'item.started', item: { ...base, status: 'in_progress' } });
    write({ type: 'item.completed', item: { ...base, status: 'completed', error: null, result: { content: [{ type: 'text', text: '- link "Home" [ref=e1]\n'.repeat(SNAPSHOT_CHARS / 24) }], structured_content: null } } });
  }
  write({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  const entries = await close();
  const m = measure(entries, []);
  console.log(`[memory] codex snapshots: ${m.entries} entries, ${MB(m.bytes)} retained`, JSON.stringify(Object.fromEntries(Object.entries(m.byKind).map(([k, v]) => [k, MB(v)]))));
  const results = entries.filter(isToolResult).map(entry => (entry.data as { content: string }).content);
  expect(results).toHaveLength(SNAPSHOT_CALLS);
  for (const content of results) expect(content).toMatch(/\[jini: tool text truncated in the run log, kept 65536 of \d+ bytes; the agent received all of it\]$/);
});

it('Claude, byte budget opted in: a cursor-less replay mid-run has every image; once the run ends it is slimmed near 32 MiB', async () => {
  const { lifecycle, runId, write, close, replayAll } = await rig('claude-stream-json', undefined, { maxBytesPerRun: SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN, maxTotalBytes: SUGGESTED_MAX_EVENT_LOG_BYTES });
  const shots = Array.from({ length: CLAUDE_CALLS }, (_, i) => screenshot(i, CLAUDE_IMAGE_CHARS));
  let current = 0;
  const toolExecutor = {
    execute: async () => ({ status: 'completed', output: { content: [{ type: 'image', data: shots[current]!.data, mimeType: 'image/png' }, { type: 'text', text: 'Captured.' }] } }),
  } as unknown as ToolExecutor;
  const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor });
  write({ type: 'system', subtype: 'init', model: 'claude', session_id: 's1' });
  for (current = 0; current < CLAUDE_CALLS; current += 1) {
    const cliId = `toolu_${current}`;
    write({ type: 'assistant', message: { content: [{ type: 'text', text: `Step ${current}.` }, { type: 'tool_use', id: cliId, name: 'mcp__jini__execute_delegated_tool', input: { toolId: 'page.screenshot' } }] } });
    await bridge.execute({ runId, toolUseId: `bridge_${current}`, toolId: 'page.screenshot', principal: { kind: 'agent', id: 'a' } as never, input: {} });
    write({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: cliId, content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: shots[current]!.data } },
      { type: 'text', text: 'Captured.' },
    ] }] } });
  }
  write({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
  // A finalizer or a reloaded page replaying from no cursor while the run is live gets all of it.
  // Emits drain asynchronously; wait until every copy streamed so far is in the log. A slimmed live
  // run would never get there, and would carry markers.
  const tags = shots.map(shot => shot.tag);
  const live = await vi.waitFor(async () => {
    const now = measure(await replayAll(), tags);
    expect(now.copies).toBe(2 * CLAUDE_CALLS);
    return now;
  }, { timeout: 30_000, interval: 50 });
  console.log(`[memory] claude, budget opted in, live: ${MB(live.bytes)} retained, ${live.copies} copies`);
  expect((await replayAll()).filter(entry => JSON.stringify(entry.data).includes("removed from this ended run's log"))).toHaveLength(0);
  const entries = await close();
  const m = measure(entries, shots.map(shot => shot.tag));
  console.log(`[memory] claude, budget opted in, ended: ${m.entries} entries, ${MB(m.bytes)} retained, ${m.copies} tagged copies (whole or cut) for ${CLAUDE_CALLS} screenshots`);
  expect(m.bytes).toBeLessThan(34_000_000);
  const results = entries.filter(isToolResult).map(entry => entry.data as { toolUseId: string; content: string });
  expect(results).toHaveLength(2 * CLAUDE_CALLS);
  const text = entries.filter(entry => entry.event === 'agent' && (entry.data as { type?: unknown }).type === 'text_delta');
  expect(text.map(entry => (entry.data as { delta: string }).delta).join('')).toContain(`Step ${CLAUDE_CALLS - 1}.`);
  expect(results.filter(result => result.content.includes("removed from this ended run's log")).length).toBeGreaterThan(0);
});
