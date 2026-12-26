import { randomBytes } from 'node:crypto';
import { wireChildLifecycle } from '../child-lifecycle.js';
import type { ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { createToolGapCollector } from '../../core/tool-gaps.js';
import { delegatedResultMarker } from '@jini-ai/protocol';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import type { ToolExecutionResult } from '../../tool-executor-types.js';
import { createFakeChild, createDef, stopResult, flush } from './r8a-rig.js';
import { agentRuntimeFixture } from './runtime-fixture.js';
import type { LiveTurn } from '../live-chat/session.js';
import type { AgentStreamSink } from '../../ports/agent-runtime.js';
import type { ObjectStore } from '@jini-ai/core/object-store';

const codexTimingLogger = vi.hoisted(() => {
  const state = { enabled: false };
  const log = vi.fn();
  Object.defineProperty(log, 'enabled', {
    configurable: true,
    get: () => state.enabled,
    set: (value: boolean) => { state.enabled = value; },
  });
  return {
    log,
    enable: () => { state.enabled = true; },
    reset: () => { state.enabled = false; log.mockClear(); },
  };
});

vi.mock('node:util', async importOriginal => {
  const actual = await importOriginal<typeof import('node:util')>();
  return {
    ...actual,
    debuglog: (section: string) => section === 'jini-codex'
      ? codexTimingLogger.log as unknown as ReturnType<typeof actual.debuglog>
      : actual.debuglog(section),
  };
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function fixture(overrides: Partial<Parameters<typeof wireChildLifecycle>[0]> = {}, lifecycleOptions: Parameters<typeof createRunLifecycle>[1] = {}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, lifecycleOptions);
  const { run } = await lifecycle.start({ contextRef: 'child-events' });
  const child = createFakeChild(7100);
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => { events.push(event); } });
  const ctx: Parameters<typeof wireChildLifecycle>[0] = {
    runId: run.id, lifecycle, child: child as unknown as ChildProcess,
    streams: agentRuntimeFixture().streams, strategies: agentRuntimeFixture().strategies, identityKind: agentRuntimeFixture().models.identityKind,
    def: createDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' }),
    streamFormat: 'claude-stream-json', onCleanupFailure: vi.fn(), cleanupStagedFiles: async () => {},
    journal: undefined, continuation: undefined, classifyFailure: undefined,
    bufferedStdoutMaxBytes: 1024, expectsJiniBridge: false, bridgeProbeEntry: undefined,
    probeMcpBridge: vi.fn(), listProcessSnapshots: async () => [],
    collectProcessTreePids: () => [], stopProcesses: async () => stopResult, ...overrides,
  };
  return { ctx, child, lifecycle, runId: run.id, events };
}

it.each([true, false])('publishes a live turn session only for a persistent home (scratch: %s)', async scratchSession => {
  const sessionId = 'live-thread';
  const attach = vi.fn<LiveTurn['attach']>();
  const rig = await fixture({
    scratchSession,
    def: createDef({ id: 'codex', eventParser: 'codex', streamFormat: 'json-event-stream' }),
    streamFormat: 'json-event-stream',
    warm: { sessionId, ownerMessageId: 'turn', attach, complete() {}, peer() {}, stop: async () => {} },
  });
  wireChildLifecycle(rig.ctx);
  const [sink] = attach.mock.calls[0]!;
  // The live turn already knows its thread ID before the stream reports it.
  for (const frame of [
    { type: 'thread.started', thread_id: sessionId },
    ...['call-1', 'call-2'].map(id => ({ type: 'item.completed',
      item: { type: 'mcp_tool_call', id, server: 'fixture', tool: 'read', status: 'failed', error: { message: 'Try another input.' } } })),
    { type: 'item.completed', item: { type: 'agent_message', text: 'Reply after tool refusals.' } },
  ]) {
    sink.stdout(JSON.stringify(frame) + '\n');
  }
  await sink.finish(0, null);
  const checkpoint = rig.events.find(event => event.kind === 'agent' && event.payload.type === 'status');
  const end = rig.events.find(event => event.kind === 'end');
  expect(rig.events.filter(event => event.kind === 'agent' && event.payload.type === 'tool_result' && event.payload.isError)).toHaveLength(2);
  expect(checkpoint).toMatchObject({ payload: { label: 'initializing' } });
  expect(end).toMatchObject({ payload: { status: 'succeeded', resumable: false } });
  if (scratchSession) {
    expect(checkpoint?.payload).not.toHaveProperty('sessionId');
    expect(end?.payload).not.toHaveProperty('sessionRef');
  } else {
    expect(checkpoint).toMatchObject({ payload: { sessionId } });
    expect(end).toMatchObject({ payload: { sessionRef: sessionId } });
  }
});

it.each([true, false])('keeps OpenCode requested and observed models distinct (receipt: %s)', async hasReceipt => {
  const model = 'opencode/free-model';
  const rig = await fixture({
    def: createDef({ id: 'opencode', eventParser: 'opencode', streamFormat: 'json-event-stream' }),
    streamFormat: 'json-event-stream',
    startingModel: model,
  });
  wireChildLifecycle(rig.ctx);
  const frames = [{ type: 'text', part: { text: 'reply' } }];
  const receipt = { type: 'message.updated', properties: { info: { role: 'assistant', providerID: 'opencode', modelID: 'free-model' } } };
  for (const frame of hasReceipt ? [receipt, receipt, ...frames] : frames) {
    rig.child.stdout.emit('data', JSON.stringify(frame) + '\n');
  }
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('succeeded');
  const statuses = rig.events.flatMap(event => event.kind === 'agent' && event.payload.type === 'status' ? [event.payload] : []);
  expect(statuses.filter(status => status.label === 'starting_model')).toEqual([{ type: 'status', label: 'starting_model', model }]);
  expect(statuses.filter(status => status.label === 'observed_model')).toEqual(hasReceipt ? [{ type: 'status', label: 'observed_model', model }] : []);
  expect(statuses.filter(status => status.label === 'model_switch')).toEqual([]);
});

it('audits OpenCode native lookalikes and suppresses only verified bridge echoes', async () => {
  const content = 'canonical scoped result';
  const evidence = { toolUseId: 'proved-call', content: [{ type: 'text', text: content }], isError: false };
  const matches = vi.fn(({ runId, ...result }: { runId: string; toolUseId: string; content: readonly unknown[]; isError: boolean }): boolean => runId === rig.runId && JSON.stringify(result) === JSON.stringify(evidence));
  const rig = await fixture({
    def: createDef({ id: 'opencode', eventParser: 'opencode', streamFormat: 'json-event-stream' }),
    streamFormat: 'json-event-stream',
    delegatedResultCorrelation: { record: vi.fn(), clearRun: vi.fn(), matches },
  });
  const rows: string[] = [];
  const audit = createToolGapCollector({
    runId: rig.runId, site: 'site', chatId: 'chat', provider: 'opencode',
    principalId: 'owner', workspaceId: 'workspace', redact: text => text,
    sink: { append: async (_event, options) => { rows.push(options?.detail ?? ''); } },
  }, { catalogNamesRequireEvidence: true });
  await rig.lifecycle.stream({ runId: rig.runId, onEvent: event => audit.observe({ event }) });
  wireChildLifecycle(rig.ctx);
  const marker = delegatedResultMarker({ toolUseId: evidence.toolUseId }).text;
  for (const [callID, tool, output] of [
    ['verified', 'jini_execute_delegated_tool', marker + '\n\n' + content],
    ['unverified', 'jini_execute_delegated_tool', marker + '\n\nunrelated output'],
    ['native', 'execute_delegated_tool', 'native output'],
  ]) {
    rig.child.stdout.emit('data', JSON.stringify({ type: 'tool_use', sessionID: 'session',
      part: { callID, tool, state: { status: 'completed', output } },
    }) + '\n');
  }
  rig.child.emit('close', 0, null);
  await rig.lifecycle.waitForTerminal({ runId: rig.runId });
  await audit.flush();
  expect(rig.events.find(event => event.kind === 'agent' && event.payload.type === 'tool_use' && event.payload.id === 'verified'))
    .toMatchObject({ payload: { delegatedToolUseId: evidence.toolUseId } });
  expect(rows.map(row => JSON.parse(row))).toEqual([
    expect.objectContaining({ id: `${rig.runId}:native:unverified`, toolUsed: 'jini_execute_delegated_tool' }),
    expect.objectContaining({ id: `${rig.runId}:native:native`, toolUsed: 'execute_delegated_tool' }),
  ]);
});

const codexEventSequence: Record<string, unknown>[] = [
  { type: 'text_delta', delta: 'before-spawn' },
  { type: 'raw', line: 'raw-before-first' },
  { type: 'text_delta', raw: '', delta: 'empty-raw' },
  { type: 'text_delta', delta: 'first-eligible' },
  { type: 'text_delta', delta: 'second-eligible' },
];

const expectedCodexPayloads = [
  { type: 'text_delta', delta: 'before-spawn' },
  { type: 'raw', line: 'raw-before-first' },
  { type: 'text_delta', delta: 'empty-raw' },
  { type: 'text_delta', delta: 'first-eligible' },
  { type: 'text_delta', delta: 'second-eligible' },
];

async function codexTimingRig() {
  const captured: { kind?: string; onEvent?: AgentStreamSink } = {};
  const jsonEvents = ({ kind, onEvent }: { kind: string; onEvent: AgentStreamSink }) => {
    captured.kind = kind;
    captured.onEvent = onEvent;
    return { feed: () => {}, flush: () => {} };
  };
  const rig = await fixture({
    def: createDef({ eventParser: 'codex', streamFormat: 'json-event-stream' }),
    streamFormat: 'json-event-stream',
    streams: { ...agentRuntimeFixture().streams, jsonEvents },
  });
  return { rig, captured };
}

const structuredFormats = ['claude-stream-json', 'qoder-stream-json', 'json-event-stream'] as const;
const stdoutPolicies = ['live', 'line', 'until-close'] as const;
const malformedCases = structuredFormats.flatMap(streamFormat => stdoutPolicies.map(buffering => ({ streamFormat, buffering })));

it.each(malformedCases)('contains malformed $streamFormat stdout with $buffering buffering', async ({ streamFormat, buffering }) => {
  const parser = ({ onEvent }: { onEvent: AgentStreamSink }) => ({
    feed: ({ chunk }: { chunk: string }) => {
      if (chunk.includes('bad')) throw new Error('parser exception with private-token');
      onEvent({ type: 'text_delta', delta: chunk });
    }, flush: () => {},
  });
  const streams = { ...agentRuntimeFixture().streams, claude: parser, qoder: parser, jsonEvents: parser };
  const stdoutPolicy = buffering === 'live' ? undefined : { buffering, sanitize: ({ fullText }: { fullText: string }) => fullText };
  const rig = await fixture({ streams, streamFormat, def: createDef({
    streamFormat, ...(stdoutPolicy === undefined ? {} : { stdoutPolicy }),
  }) });
  wireChildLifecycle(rig.ctx);
  expect(() => rig.child.stdout.emit('data', 'bad\n')).not.toThrow();
  if (buffering !== 'until-close') rig.child.stdout.emit('data', 'kept\n');
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('failed');
  expect(rig.events.filter(event => event.kind === 'error').map(event => event.payload.message)).toEqual([
    `Agent output could not be parsed (${streamFormat}); an output chunk was discarded.`,
  ]);
  expect(JSON.stringify(rig.events.filter(event => event.kind === 'error'))).not.toContain('private-token');
  if (buffering !== 'until-close') expect(rig.events).toContainEqual(expect.objectContaining({
    kind: 'agent', payload: { type: 'text_delta', delta: 'kept\n' },
  }));
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'failed' } });
});

it.each(structuredFormats)('contains a %s parser failure while flushing at child close', async streamFormat => {
  const parser = () => ({ feed: () => {}, flush: () => { throw new Error('flush exception with private-token'); } });
  const streams = { ...agentRuntimeFixture().streams, claude: parser, qoder: parser, jsonEvents: parser };
  const rig = await fixture({ streams, streamFormat, def: createDef({ streamFormat }) });
  wireChildLifecycle(rig.ctx);
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('failed');
  expect(rig.events.filter(event => event.kind === 'error').map(event => event.payload.message)).toEqual([
    `Agent output could not be parsed (${streamFormat}); the final output tail was discarded.`,
  ]);
  expect(JSON.stringify(rig.events)).not.toContain('private-token');
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'failed' } });
});

// Mutation: snapshot cancelRequested when close fires instead of reading the live state after drain.
it('child: cancel during close drain cancels the run and pairs unresolved tools', async () => {
  const rig = await fixture({ startingModel: 'held-model' });
  const gate = deferred();
  const entered = deferred();
  const emit = rig.lifecycle.emit.bind(rig.lifecycle);
  vi.spyOn(rig.lifecycle, 'emit').mockImplementation(async args => {
    if (args.input.event === 'agent' && args.input.data.type === 'status' && args.input.data.label === 'starting_model') {
      entered.resolve(); await gate.promise;
    }
    return emit(args);
  });
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'assistant', message: {
    id: 'm', content: [{ type: 'tool_use', id: 'unresolved', name: 'Bash', input: {} }],
  } }) + '\n');
  await entered.promise;
  rig.child.emit('close', 0, null);
  await rig.lifecycle.cancel({ runId: rig.runId });
  gate.resolve();
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('cancelled');
  expect(rig.events).toContainEqual(expect.objectContaining({ kind: 'agent', payload: {
    type: 'tool_result', toolUseId: 'unresolved', content: 'Tool execution cancelled.', isError: true,
  } }));
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'canceled' } });
});

// Mutation: drop the settleEmits wait in cancelUnresolvedToolCalls.
it('child: a delegated result still saving its screenshot at cancel is not paired with a cancelled result too', async () => {
  const gate = deferred();
  const objects = new Map<string, Uint8Array>();
  const store: ObjectStore = {
    put: async ({ key, bytes }) => { await gate.promise; objects.set(key, bytes); return { written: true }; },
    get: async ({ key }) => objects.get(key) ?? null,
    head: async ({ key }) => (objects.has(key) ? { size: objects.get(key)!.byteLength } : null),
    delete: async ({ key }) => { objects.delete(key); },
  };
  const rig = await fixture({}, { toolResultMedia: { store, putTimeoutMs: 5_000 } });
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'assistant', message: {
    id: 'm', content: [{ type: 'tool_use', id: 'delegated-1', name: 'screenshot', input: {} }],
  } }) + '\n');
  await vi.waitFor(() => { expect(rig.events.some(event => event.kind === 'agent' && event.payload.type === 'tool_use')).toBe(true); });
  // What the delegated-tool bridge emits for a screenshot tool: its save waits on `gate`.
  const delegated = rig.lifecycle.emit({ runId: rig.runId, input: { event: 'agent', data: {
    type: 'tool_result', toolUseId: 'delegated-1', content: 'Screenshot taken',
    media: [{ type: 'image', mimeType: 'image/png', data: randomBytes(8192).toString('base64') }],
  } } });
  await rig.lifecycle.cancel({ runId: rig.runId });
  rig.child.emit('close', 0, null);
  setTimeout(() => { gate.resolve(); }, 20);
  await delegated;
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('cancelled');
  const results = rig.events.filter(event => event.kind === 'agent' && event.payload.type === 'tool_result');
  expect(results).toHaveLength(1);
  expect(results[0]!.payload).toMatchObject({ toolUseId: 'delegated-1', content: 'Screenshot taken', media: [{ type: 'image', mimeType: 'image/png', byteLength: 8192 }] });
  expect(objects.size).toBe(1);
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'canceled' } });
});

// Mutation: let a rejecting settleEmits abort the cancellation pairing.
it('child: a failed wait for pending emits is reported and the unresolved tool is still paired', async () => {
  const rig = await fixture();
  const failure = new Error('settle failed');
  rig.lifecycle.settleEmits = vi.fn(async () => { throw failure; });
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'assistant', message: {
    id: 'm', content: [{ type: 'tool_use', id: 'unresolved', name: 'Bash', input: {} }],
  } }) + '\n');
  await vi.waitFor(() => { expect(rig.events.some(event => event.kind === 'agent' && event.payload.type === 'tool_use')).toBe(true); });
  await rig.lifecycle.cancel({ runId: rig.runId });
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('cancelled');
  expect(rig.ctx.onCleanupFailure).toHaveBeenCalledWith(expect.objectContaining({ phase: 'tool-cancellation', error: failure }));
  expect(rig.events).toContainEqual(expect.objectContaining({ kind: 'agent', payload: {
    type: 'tool_result', toolUseId: 'unresolved', content: 'Tool execution cancelled.', isError: true,
  } }));
});

// Mutations: read child.pid or compute projectEcho before enqueueing its task.
it('reads PID and delegated echo projection only when their FIFO tasks execute', async () => {
  let matches = false;
  const rig = await fixture({ startingModel: 'held-model', delegatedResultCorrelation: {
    record() {}, matches: () => matches, clearRun() {},
  } });
  const gate = deferred();
  const entered = deferred();
  const emit = rig.lifecycle.emit.bind(rig.lifecycle);
  vi.spyOn(rig.lifecycle, 'emit').mockImplementation(async args => {
    if (args.input.event === 'agent' && args.input.data.type === 'status' && args.input.data.label === 'starting_model') {
      entered.resolve(); await gate.promise;
    }
    return emit(args);
  });
  wireChildLifecycle(rig.ctx);
  await entered.promise;
  rig.child.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session' }) + '\n');
  rig.child.stdout.emit('data', JSON.stringify({ type: 'user', message: { content: [{
    type: 'tool_result', tool_use_id: 'C', content: [delegatedResultMarker({ toolUseId: 'B' }), { type: 'text', text: 'result' }],
  }] } }) + '\n');
  rig.child.pid = 7200;
  matches = true;
  rig.child.emit('close', 0, null);
  gate.resolve();
  await rig.lifecycle.waitForTerminal({ runId: rig.runId });
  const init = rig.events.findIndex(event => event.kind === 'agent' && event.payload.type === 'status' && event.payload.label === 'initializing');
  const echo = rig.events.findIndex(event => event.kind === 'agent' && event.payload.type === 'tool_result');
  expect(rig.events[init]).toMatchObject({ payload: { childPid: 7200 } });
  expect(rig.events[echo]).toMatchObject({ payload: { content: 'Result shown by delegated call B.' } });
  expect(init).toBeGreaterThan(-1);
  expect(echo).toBeGreaterThan(init);
  expect(rig.events.at(-1)?.kind).toBe('end');
});

// Mutation: capture the queue tail before flushBufferedStdout.
it('journals raw bytes and flushes sanitized stdout before reading the close FIFO tail', async () => {
  const record = vi.fn(async () => {});
  const rig = await fixture({ streamFormat: 'plain', def: createDef({ stdoutPolicy: {
    buffering: 'until-close', sanitize: ({ fullText }) => fullText.replace('private', 'safe'),
  } }), journal: { record, read: async () => [] } });
  const gate = deferred();
  const entered = deferred();
  const emit = rig.lifecycle.emit.bind(rig.lifecycle);
  vi.spyOn(rig.lifecycle, 'emit').mockImplementation(async args => {
    if (args.input.event === 'stdout') { entered.resolve(); await gate.promise; }
    return emit(args);
  });
  const finish = vi.spyOn(rig.lifecycle, 'finish');
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', 'private');
  rig.child.emit('close', 0, null);
  await entered.promise;
  await flush();
  expect(record).toHaveBeenCalledWith({ runId: rig.runId, entry: {
    content: 'private', provenance: { source: 'agent', channel: 'stdout' }, trust: 'untrusted',
  } });
  expect(finish).not.toHaveBeenCalled();
  gate.resolve();
  await rig.lifecycle.waitForTerminal({ runId: rig.runId });
  expect(rig.events.filter(event => ['stdout', 'agent', 'end'].includes(event.kind))).toMatchObject([
    { kind: 'stdout', payload: { chunk: 'safe' } },
    { kind: 'agent', payload: { type: 'text_delta', delta: 'safe' } },
    { kind: 'end' },
  ]);
});

// Mutations: remove finally/resume or inject stdin before awaiting the result append.
it('resumes the watchdog after tool rejection and persists the error before injecting stdin', async () => {
  const tool = deferred<ToolExecutionResult>();
  const entered = deferred();
  const gate = deferred();
  const order: string[] = [];
  const rig = await fixture({ continuation: { principal: { id: 'test' }, autonomousToolNames: new Set(['Bash']),
    toolExecutor: {
      execute: async () => { order.push('execute'); return tool.promise; },
      resumeConfirmation() {}, cancel() {}, getAuditRecord: () => null,
    },
  } });
  vi.spyOn(rig.lifecycle, 'suspendSlowRunNotice').mockImplementation(() => { order.push('suspend'); });
  vi.spyOn(rig.lifecycle, 'resumeSlowRunNotice').mockImplementation(() => { order.push('resume'); });
  const emit = rig.lifecycle.emit.bind(rig.lifecycle);
  vi.spyOn(rig.lifecycle, 'emit').mockImplementation(async args => {
    if (args.input.event === 'agent' && args.input.data.type === 'tool_result') {
      order.push('append'); entered.resolve(); await gate.promise;
    }
    return emit(args);
  });
  const write = vi.fn((_line: string) => { order.push('write'); return true; });
  Object.assign(rig.child.stdin, { write });
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'assistant', message: {
    id: 'm1', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'ls' } }], stop_reason: 'tool_use',
  } }) + '\n');
  await flush();
  expect(order).toEqual(['suspend', 'execute']);
  tool.reject(new Error('tool rejected'));
  await entered.promise;
  expect(order).toEqual(['suspend', 'execute', 'resume', 'append']);
  expect(write).not.toHaveBeenCalled();
  gate.resolve();
  await flush();
  expect(order).toEqual(['suspend', 'execute', 'resume', 'append', 'write']);
  expect(write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(write.mock.calls[0]![0])).toMatchObject({ type: 'user', message: {
    content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'tool rejected', is_error: true }],
  } });
  rig.child.emit('close', 0, null);
  await rig.lifecycle.waitForTerminal({ runId: rig.runId });
});

it('parses the final complete Claude event even without a newline before process close', async () => {
  const rig = await fixture({ def: createDef({
    streamFormat: 'claude-stream-json', promptViaStdin: true, promptInputFormat: 'stream-json',
  }) });
  wireChildLifecycle(rig.ctx);
  const text = 'whole final reply';
  const packet = JSON.stringify({ type: 'assistant', message: { id: 'last', content: [{ type: 'text', text }] } });
  rig.child.stdout.emit('data', packet.slice(0, 17));
  rig.child.stdout.emit('data', packet.slice(17));
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('succeeded');
  expect(rig.events.filter(event => event.kind === 'agent' && event.payload.type === 'text_delta').map(event => event.payload))
    .toEqual([{ type: 'text_delta', delta: text }]);
  expect(rig.events.at(-1)?.kind).toBe('end');
});

it('reports structured stdout truncation even if the sanitizer produces no parser output', async () => {
  const rig = await fixture({ bufferedStdoutMaxBytes: 4, def: createDef({
    streamFormat: 'claude-stream-json', stdoutPolicy: { buffering: 'until-close', sanitize: () => '' },
  }) });
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', '1234');
  rig.child.stdout.emit('data', 'discarded');
  rig.child.emit('close', 0, null);
  await rig.lifecycle.waitForTerminal({ runId: rig.runId });
  const message = '[jini] agent stdout truncated: 9 byte(s) dropped after the 4-byte buffer limit was reached.';
  expect(rig.events.filter(event => event.kind === 'error').map(event => event.payload)).toContainEqual({
    message, failure: { code: 'AGENT_EXECUTION_FAILED', vendorMessage: message, runId: rig.runId },
  });
  expect(rig.events.filter(event => event.kind === 'stdout')).toEqual([]);
});

it('reports a failed tool-event subscription without stranding the child lifecycle', async () => {
  const rig = await fixture();
  const failure = new Error('event replay failed');
  const realStream = rig.lifecycle.stream.bind(rig.lifecycle);
  // wireChildLifecycle subscribes twice, in order: the run-output observer, then the tool-event
  // subscription. Only the second (the tool subscription) fails here.
  const stream = vi.spyOn(rig.lifecycle, 'stream').mockImplementationOnce(realStream).mockRejectedValueOnce(failure);
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'done' }] } }) + '\n');
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('succeeded');
  expect(stream.mock.calls.map(([args]) => args)).toEqual([
    { runId: rig.runId, onEvent: expect.any(Function) }, { runId: rig.runId, onEvent: expect.any(Function) },
  ]);
  expect(rig.ctx.onCleanupFailure).toHaveBeenCalledExactlyOnceWith({ runId: rig.runId, phase: 'tool-cancellation', pid: 7100, error: failure });
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'succeeded' } });
});

it('logs the first timing-eligible codex event once, after spawn', async () => {
  codexTimingLogger.reset();
  codexTimingLogger.enable();
  try {
    const { rig, captured } = await codexTimingRig();
    wireChildLifecycle(rig.ctx);
    expect(captured.kind).toBe('codex');
    expect(captured.onEvent).toBeDefined();
    const onEvent = captured.onEvent!;

    onEvent(codexEventSequence[0]!);
    expect(codexTimingLogger.log).not.toHaveBeenCalled();

    rig.child.emit('spawn');
    expect(codexTimingLogger.log).not.toHaveBeenCalled();

    onEvent(codexEventSequence[1]!);
    expect(codexTimingLogger.log).not.toHaveBeenCalled();

    onEvent(codexEventSequence[2]!);
    expect(codexTimingLogger.log).not.toHaveBeenCalled();

    onEvent(codexEventSequence[3]!);
    expect(codexTimingLogger.log).toHaveBeenCalledTimes(1);
    const call = codexTimingLogger.log.mock.calls[0]!;
    expect(call[0]).toBe('runId=%s spawnToFirstEventMs=%d');
    expect(call[1]).toBe(rig.runId);
    const elapsedMs: unknown = call[2];
    expect(typeof elapsedMs).toBe('number');
    expect(Number.isFinite(elapsedMs)).toBe(true);
    expect(Number.isInteger(elapsedMs)).toBe(true);
    expect(elapsedMs).toBeGreaterThanOrEqual(0);

    onEvent(codexEventSequence[4]!);
    expect(codexTimingLogger.log).toHaveBeenCalledTimes(1);

    rig.child.emit('close', 0, null);
    await rig.lifecycle.waitForTerminal({ runId: rig.runId });
    await flush();
    expect(rig.events.filter(event => event.kind === 'agent').map(event => event.payload)).toMatchObject(expectedCodexPayloads);
    expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'succeeded' } });
  } finally {
    codexTimingLogger.reset();
  }
});

it('forwards codex events without timing when jini-codex logging is disabled', async () => {
  codexTimingLogger.reset();
  try {
    const { rig, captured } = await codexTimingRig();
    wireChildLifecycle(rig.ctx);
    expect(captured.kind).toBe('codex');
    expect(captured.onEvent).toBeDefined();
    const onEvent = captured.onEvent!;

    onEvent(codexEventSequence[0]!);
    rig.child.emit('spawn');
    for (const event of codexEventSequence.slice(1)) onEvent(event);
    expect(codexTimingLogger.log).not.toHaveBeenCalled();

    rig.child.emit('close', 0, null);
    await rig.lifecycle.waitForTerminal({ runId: rig.runId });
    await flush();
    expect(rig.events.filter(event => event.kind === 'agent').map(event => event.payload)).toMatchObject(expectedCodexPayloads);
    expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'succeeded' } });
  } finally {
    codexTimingLogger.reset();
  }
});

// Mutation: drop the turn-cap case from keepsOutcome.
it('child: a run that reaches its turn cap with no output ends as capped, not as an empty reply', async () => {
  const rig = await fixture();
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'error_max_turns' }) + '\n');
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('succeeded');
  expect(rig.events.filter(event => event.kind === 'error')).toEqual([]);
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { reason: 'max_tool_turns' } });
});

// Mutation: pass the cap reason to finish whatever the status.
it('child: a cancel after the turn cap ends the run as cancelled, without the cap reason', async () => {
  const rig = await fixture();
  wireChildLifecycle(rig.ctx);
  rig.child.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'error_max_turns' }) + '\n');
  await rig.lifecycle.cancel({ runId: rig.runId });
  rig.child.emit('close', 0, null);
  expect((await rig.lifecycle.waitForTerminal({ runId: rig.runId })).state).toBe('cancelled');
  expect(rig.events.at(-1)).toMatchObject({ kind: 'end', payload: { status: 'canceled' } });
  expect(rig.events.at(-1)?.payload).not.toHaveProperty('reason');
});
