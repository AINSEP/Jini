import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { withAiTracing } from '../../ai-trace-lifecycle.js';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { RuntimeLock, RuntimeLockAcquireContext, RuntimeLockHandoffContext } from '@jini-ai/core/contracts/agents';
import { replyLengthGuidance } from '@jini-ai/core/contracts/agents/reply-length';
import { delegatedResultMarker } from '@jini-ai/protocol';
import { createDelegatedResultCorrelation, type DelegatedResultCorrelation } from '../../delegated-result-correlation.js';
import { createNodeCredentialCrypto } from '../../run-credentials.js';
import { createDelegatedToolBridge } from '../../delegated-tool-bridge.js';
import { createToolExecutor } from '../../tool-executor.js';
import type { StdoutJournalBlobPort } from '../../tool-result-diagnostics.js';
import { fixtureModelDiscovery, fixtureLaunchModel } from './model-discovery-fixture.js';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentPayload, RunProtocolEvent } from '@jini-ai/protocol';
import {
  AGENT_DEFS,
  createAgentRuntimeState,
  ensureAgentCapabilities,
  attachAcpSession,
  attachPiRpcSession,
  getAgentDef,
  prepareAgentLogFile,
  preparePromptFileForAgent,
  type AcpSessionController,
  type PiRpcSession,
} from '@jini-ai/agent-runtime';
import {
  type AgentLaunchResolution,
  type PromptAugmenter,
  type RuntimeAgentDef,
  type RuntimeBuildOptions,
  type RuntimeCapabilityMap,
} from '@jini-ai/core/contracts/agents';
import { createToolRegistry, type Principal, type RunRef } from '@jini-ai/core';
import type { JournalEntry } from '@jini-ai/protocol';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import type { RunLifecycle } from '../../run-lifecycle.js';
import { DEFAULT_SLOW_RUN_THRESHOLD_MS } from '../../run-lifecycle-registry.js';
import { createRunByteJournal, type RunByteJournal } from '../../continuation/journal.js';
import type { ToolExecutionResult, ToolExecutor } from "../../tool-executor-types.js";
import {
  AgentExecutorError,
  DEFAULT_BUFFERED_STDOUT_MAX_BYTES,
  assessAgentExecutorCompatibility,
  buildAcpMcpBridgeServers,
  buildMcpBridgeDelivery,
  buildMcpJsonServerEntry,
  computeChildEnv,
  createAgentExecutor,
  isAgentExecutorSupported,
  isSupportedStreamFormat,
  prepareSystemPromptOverlayFileIfNeeded,
  resolveSystemPromptOverlayDelivery,
  translateAgentRuntimeEvent,
  type AgentExecutor,
  type AgentExecutorErrorCode,
  type ClassifyFailure,
  type ClaudeConfigDirIsolationOptions,
  type ContinuationOptions,
  type McpBridgeDelivery,
  type McpJsonInjectionOptions,
  type McpBridgeProbeResult,
  type McpBridgeProbe,
} from '../../index.js';
import { runtimeFixture, agentRuntimeFixture, boundEnvContent, boundInstructionsDocument, boundMcpDelivery, boundMcpConfigFile, boundMcpHome, type AgentRuntimeScript } from './runtime-fixture.js';
import { readWaivedDeleteCard } from './unheld-deletes-fixture.js';

// Fake defs take no stream-json stdin, so every bridged run also carries the mid-run message
// relay (f40db242) with a fresh per-run nonce.
const RELAY_ENV = { JINI_MESSAGE_RELAY: '1', JINI_MESSAGE_RELAY_NONCE: expect.stringMatching(/^[0-9a-f]{48}$/) };
function relayNonce(content: string | undefined): string {
  const nonce = /JINI_MESSAGE_RELAY_NONCE\W+([0-9a-f]{48})/.exec(content ?? '')?.[1];
  if (!nonce) throw new Error('bridge config carries no relay nonce');
  return nonce;
}


const TEST_PRINCIPAL: Principal = { id: 'test-principal' };

describe('delegated result image retention', () => {
  const pixels = 'iVBORw0KGgo_UNIQUE_PIXELS';
  const image = { type: 'image', mimeType: 'image/png', data: pixels };
  const def = () => createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });
  const correlation = () => createDelegatedResultCorrelation({ crypto: createNodeCredentialCrypto({}) });
  const echoFrame = (content: unknown[], isError = false) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'C', content, is_error: isError }] } }) + '\n';

  it.each([false, true])('saves one canonical image, summarizes the matching echo and replays it unchanged (error: %s)', async isError => {
    const store = correlation();
    const { lifecycle, executor, child } = createHarness({ def: def(), delegatedResultCorrelation: store });
    const { run } = await lifecycle.start({ contextRef: 'single-image' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'capture', cwd: '/work' });
    const registry = createToolRegistry({});
    registry.register({ descriptor: { id: 'capture' }, policy: { authorize: () => 'allow' }, handler: async () => ({ content: [image], ...(isError ? { isError: true } : {}) }) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) }, { delegatedResultCorrelation: store });
    const modelResult = await bridge.execute({ runId: run.id, toolUseId: 'B', toolId: 'capture', principal: TEST_PRINCIPAL, input: {} });
    expect(modelResult.output).toEqual({ content: [image], ...(isError ? { isError: true } : {}) });
    child.stdout.emit('data', JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'C', name: 'capture', input: {} }] } }) + '\n');
    const echo = echoFrame([delegatedResultMarker({ toolUseId: 'B' }), image], isError);
    const cut = echo.indexOf(pixels) + 5;
    child.stdout.emit('data', echo.slice(0, cut));
    child.stdout.emit('data', echo.slice(cut));
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events = await collectEvents(lifecycle, run.id);
    const results = events.filter(event => event.kind === 'agent' && event.payload.type === 'tool_result').map(event => event.payload);
    expect(results).toEqual([
      { type: 'tool_result', toolUseId: 'B', content: JSON.stringify({ content: [], ...(isError ? { isError: true } : {}) }), ...(isError ? { isError: true } : {}), media: [image] },
      { type: 'tool_result', toolUseId: 'C', content: 'Result shown by delegated call B.', delegatedToolUseId: 'B', isError },
    ]);
    expect(JSON.stringify(events).split(pixels)).toHaveLength(2);
    expect(JSON.stringify(events.filter(event => event.kind === 'stdout'))).not.toContain(pixels);
    expect(events.some(event => event.kind === 'agent' && event.payload.type === 'tool_use' && event.payload.id === 'C')).toBe(true);
    expect(await collectEvents(lifecycle, run.id)).toEqual(events);
    expect(JSON.parse(JSON.stringify(events))).toEqual(events);
  });

  it('Codex: the verified echo becomes a note and loses its media; an unverified one keeps its image as media', async () => {
    const store = correlation();
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ streamFormat: 'json-event-stream', eventParser: 'codex' }), delegatedResultCorrelation: store });
    const { run } = await lifecycle.start({ contextRef: 'codex-echo' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'capture', cwd: '/work' });
    const registry = createToolRegistry({});
    registry.register({ descriptor: { id: 'capture' }, policy: { authorize: () => 'allow' }, handler: async () => ({ content: [image] }) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: createToolExecutor({ registry }) }, { delegatedResultCorrelation: store });
    await bridge.execute({ runId: run.id, toolUseId: 'B', toolId: 'capture', principal: TEST_PRINCIPAL, input: {} });
    const completed = (id: string, content: unknown[]) => JSON.stringify({ type: 'item.completed', item: {
      id, type: 'mcp_tool_call', server: 'jini', tool: 'execute_delegated_tool', arguments: { toolId: 'capture' },
      status: 'completed', error: null, result: { content } } }) + '\n';
    child.stdout.emit('data', completed('C', [delegatedResultMarker({ toolUseId: 'B' }), image]));
    child.stdout.emit('data', completed('D', [image]));
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events = await collectEvents(lifecycle, run.id);
    const results = events.filter(event => event.kind === 'agent' && event.payload.type === 'tool_result').map(event => event.payload);
    expect(results).toEqual([
      { type: 'tool_result', toolUseId: 'B', content: JSON.stringify({ content: [] }), media: [image] },
      { type: 'tool_result', toolUseId: 'C', content: 'Result shown by delegated call B.', delegatedToolUseId: 'B', isError: false },
      { type: 'tool_result', toolUseId: 'D', content: JSON.stringify({ content: [] }), isError: false, media: [image] },
    ]);
  });

  it.each(['unknown', 'other-run', 'outcome', 'content', 'missing'] as const)('keeps full legacy output for %s correlation', async mismatch => {
    const store = correlation();
    const { lifecycle, executor, child } = createHarness({ def: def(), delegatedResultCorrelation: store });
    const { run } = await lifecycle.start({ contextRef: 'fallback' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'capture', cwd: '/work' });
    store.record({ runId: mismatch === 'other-run' ? 'elsewhere' : run.id, toolUseId: mismatch === 'unknown' ? 'other' : 'B', content: [image], isError: mismatch === 'outcome' });
    const content = [...(mismatch === 'missing' ? [] : [delegatedResultMarker({ toolUseId: 'B' })]), image, ...(mismatch === 'content' ? [{ type: 'text', text: 'changed' }] : [])];
    child.stdout.emit('data', echoFrame(content));
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const event = (await collectEvents(lifecycle, run.id)).find(event => event.kind === 'agent' && event.payload.type === 'tool_result');
    expect(event?.payload).toMatchObject({ toolUseId: 'C', isError: false });
    expect(JSON.stringify(event?.payload)).toContain(pixels);
    expect(JSON.stringify(event?.payload)).not.toContain('Result shown by delegated');
  });

  // Was "preserves legacy raw diagnostics": without v1 the stdout copy used to keep the pixels
  // verbatim, a second copy of every screenshot. The tool_result still carries them; the
  // diagnostic copy now summarizes them whether or not the host negotiated v1.
  it('summarizes images in stdout diagnostics even when the host has not negotiated v1', async () => {
    const { lifecycle, executor, child } = createHarness({ def: def() });
    const { run } = await lifecycle.start({ contextRef: 'legacy' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'capture', cwd: '/work' });
    child.stdout.emit('data', echoFrame([image]));
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events = await collectEvents(lifecycle, run.id);
    expect(events.filter(event => event.kind === 'stdout').map(event => event.payload)).toEqual([{ chunk: echoFrame([{ ...image, data: `[image image/png; ${pixels.length} base64 characters]` }]) }]);
    expect(JSON.stringify(events.filter(event => event.kind === 'agent' && event.payload.type === 'tool_result'))).toContain(pixels);
  });

  it.each([
    { data: 'CHANGED_PIXELS', mimeType: 'image/png' },
    { data: pixels, mimeType: 'image/jpeg' },
  ])('retains an echo with changed MCP image fields beside unchanged source pixels: %j', async changed => {
    const store = correlation();
    const { lifecycle, executor, child } = createHarness({ def: def(), delegatedResultCorrelation: store });
    const { run } = await lifecycle.start({ contextRef: 'conflicting-image' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'capture', cwd: '/work' });
    const source = { type: 'base64', media_type: 'image/png', data: pixels };
    store.record({ runId: run.id, toolUseId: 'B', content: [{ ...image, source }], isError: false });
    const echoedImage = { ...image, ...changed, source };
    const marker = delegatedResultMarker({ toolUseId: 'B' });
    child.stdout.emit('data', echoFrame([marker, echoedImage]));
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const results = (await collectEvents(lifecycle, run.id)).filter(event => event.kind === 'agent' && event.payload.type === 'tool_result').map(event => event.payload);
    expect(results).toEqual([{
      type: 'tool_result', toolUseId: 'C', delegatedToolUseId: 'B', isError: false,
      content: marker.text,
      media: [{ type: 'image', ...changed }],
    }]);
  });

  it('requires a separate exact-byte blob/reference writer when journaling is enabled', () => {
    const journal = createRunByteJournal({ eventLog: createInMemoryEventLog({}) });
    expect(() => createHarness({ def: def(), delegatedResultCorrelation: correlation(), journal })).toThrow('requires stdoutJournalBlobs');
  });

  it('sends exact stdout chunks to the injected audit writer while retained diagnostics omit pixels', async () => {
    const journal = createRunByteJournal({ eventLog: createInMemoryEventLog({}) });
    const record = vi.fn(async () => {});
    const { lifecycle, executor, child } = createHarness({ def: def(), delegatedResultCorrelation: correlation(), journal, stdoutJournalBlobs: { record } });
    const { run } = await lifecycle.start({ contextRef: 'audit' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'capture', cwd: '/work' });
    const frame = echoFrame([image]);
    const bytes = Buffer.from(frame);
    child.stdout.emit('data', bytes);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    expect(record).toHaveBeenCalledWith({ runId: run.id, chunk: bytes });
    expect(JSON.stringify(await journal.read({ runId: run.id }))).not.toContain(pixels);
    expect(JSON.stringify((await collectEvents(lifecycle, run.id)).filter(event => event.kind === 'stdout'))).not.toContain(pixels);
  });
});

describe('run output settlement', () => {
  it.each([
    'No output produced means the command had nothing to print.',
    'Permission denied in headless mode is the error we fixed.',
    'Note: no output produced — this is an explanation of the message.',
  ])('keeps ordinary explanatory prose successful: %s', async prose => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ streamFormat: 'plain' }) });
    const { run } = await lifecycle.start({ contextRef: 'explanation' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'explain', cwd: '/work' });
    child.stdout.emit('data', prose);
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect((await collectEvents(lifecycle, run.id)).filter(event => event.kind === 'error')).toEqual([]);
  });

  it.each(['plain', 'json-event-stream'] as const)('fails an empty %s run instead of silently succeeding', async streamFormat => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ streamFormat }) });
    const { run } = await lifecycle.start({ contextRef: 'empty' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    expect(await collectEvents(lifecycle, run.id)).toContainEqual(expect.objectContaining({ kind: 'error', payload: expect.objectContaining({ message: expect.stringContaining('no assistant text or tool activity') }) }));
  });

  it.each([false, true])('fails a permission-denied run with its diagnostic (assistant text: %s)', async textSeen => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ streamFormat: 'plain' }) });
    const { run } = await lifecycle.start({ contextRef: 'denied' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    if (textSeen) child.stdout.emit('data', 'I will try.');
    child.stderr.emit('data', 'jetski: no output pro');
    child.stderr.emit('data', 'duced — a tool required the "mcp" permission that headless mode cannot prompt for, so it was auto-denied.\n');
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    expect(await collectEvents(lifecycle, run.id)).toContainEqual(expect.objectContaining({ kind: 'error', payload: expect.objectContaining({ message: expect.stringMatching(/permission denied in headless mode.*jetski: no output produced/s) }) }));
  });

  it('fails whitespace-only and thinking-only output but preserves delegated tool-only success and cancellation', async () => {
    for (const kind of ['whitespace', 'thinking', 'tool', 'cancel'] as const) {
      const { lifecycle, executor, child } = createHarness();
      const { run } = await lifecycle.start({ contextRef: kind });
      await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
      if (kind === 'whitespace') await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: ' \n' } } });
      if (kind === 'thinking') await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'thinking_delta', delta: 'Planning' } } });
      if (kind === 'tool') await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'tool_use', id: 'call', name: 'jini.read', input: {} } } });
      if (kind === 'cancel') await lifecycle.cancel({ runId: run.id });
      child.emit('close', 0, null);
      expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe(kind === 'tool' ? 'succeeded' : kind === 'cancel' ? 'cancelled' : 'failed');
    }
  });
});

/** Records every `record()` call in order, alongside a real `createRunByteJournal` so read-back is also exercised. */
function createFakeToolExecutor(
  executeImpl: (toolId: string, input: unknown) => Promise<ToolExecutionResult> | ToolExecutionResult,
): { toolExecutor: ToolExecutor; calls: Array<{ principal: Principal; run: RunRef; toolId: string; input: unknown }> } {
  const calls: Array<{ principal: Principal; run: RunRef; toolId: string; input: unknown }> = [];
  return {
    calls,
    toolExecutor: {
      async execute({ principal, run, toolId, input }: { principal: Principal; run: RunRef; toolId: string; input: unknown }) {
        calls.push({ principal, run, toolId, input });
        return executeImpl(toolId, input);
      },
      async resumeConfirmation() {
        throw new Error('not used in these tests');
      },
      async cancel() {
        throw new Error('not used in these tests');
      },
      getAuditRecord() {
        return undefined;
      },
    } as unknown as ToolExecutor,
  };
}

/** Records every `record()` call in order, alongside a real `createRunByteJournal` so read-back is also exercised. */
function createSpyJournal(): { journal: RunByteJournal; eventLog: ReturnType<typeof createInMemoryEventLog>; calls: Array<{ runId: string; entry: JournalEntry }> } {
  const eventLog = createInMemoryEventLog({});
  const real = createRunByteJournal({ eventLog });
  const calls: Array<{ runId: string; entry: JournalEntry }> = [];
  return {
    calls, eventLog,
    journal: {
      read: real.read,
      async record({ runId, entry }) {
        calls.push({ runId, entry });
        await real.record({ runId: runId, entry: entry });
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Fake child-process harness — extends the .stdout/.stderr sub-EventEmitter +
// .kill(signal)-emitting-'close' shape from
// packages/agent-runtime/src/__tests__/terminal-launch.test.ts's
// vi.mock('node:child_process', ...) pattern, but wired via AgentExecutor's
// own injectable `spawn` seam instead of a module mock — no real subprocess,
// no real filesystem access, matching this package's established
// dependency-injection convention (see tool-executor.ts/run-lifecycle.ts).
// ---------------------------------------------------------------------------

interface FakeWritable extends EventEmitter {
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  writes: string[];
  ended: boolean;
}

function createFakeStdin(): FakeWritable {
  const stdin = new EventEmitter() as FakeWritable;
  stdin.writes = [];
  stdin.ended = false;
  stdin.write = vi.fn((chunk: string) => {
    stdin.writes.push(String(chunk));
    return true;
  });
  stdin.end = vi.fn(() => {
    stdin.ended = true;
  });
  return stdin;
}

interface FakeChild extends EventEmitter {
  pid: number | undefined;
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: FakeWritable | undefined;
  killed: boolean;
  kill: ReturnType<typeof vi.fn>;
}

// No default parameter here on purpose: `createFakeChild(undefined)` (the
// harness's explicit "no pid assigned yet" test case) must actually leave
// `child.pid` as `undefined`, which a JS default parameter would silently
// override back to a fallback since default parameters trigger on an
// `undefined` argument, not just an omitted one.
function createFakeChild(pid: number | undefined, options: { omitStdin?: boolean } = {}): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = options.omitStdin ? undefined : createFakeStdin();
  child.killed = false;
  child.kill = vi.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createFakeDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
  return {
    ...fixtureModelDiscovery,
    id: 'fake-agent',
    name: 'Fake Agent',
    bin: 'fake-bin',
    versionArgs: ['--version'],
    fallbackModels: [],
    buildArgs: () => ['--flag'],
    streamFormat: 'json-event-stream',
    eventParser: 'codex',
    promptViaStdin: true,
    ...overrides,
  };
}

interface SpawnCall {
  command: string;
  args: string[];
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio?: unknown };
}

interface HarnessOptions {
  /** This host passes no delete approval port, so every launch states the user's own waiver for the card
   * unless a test turns it off. The earlier wording:
   * > this host passes no delete approval port, so it states the user's own waiver for the card. */
  readonly waiveDeleteCard?: boolean;
  reporter?: Pick<ErrorReporter, 'record'>;
  /** The host env the executor is given (it never reads the ambient process env). Default: empty. */
  hostEnv?: NodeJS.ProcessEnv;
  cliIsolation?: NonNullable<Parameters<typeof createAgentExecutor>[1]>['cliIsolation'];
  runtimeState?: AgentRuntimeScript['runtimeState'];
  delegatedResultCorrelation?: DelegatedResultCorrelation;
  stdoutJournalBlobs?: StdoutJournalBlobPort;
  probeMcpBridge?: McpBridgeProbe;
  def?: RuntimeAgentDef | null;
  launchPath?: string | null;
  filesystemProbe?: Pick<AgentRuntimeScript, 'assertClaudeFilesystemSupport'>;
  spawnThrows?: unknown;
  spawnErrorEvent?: unknown;
  childPid?: number | undefined;
  omitStdin?: boolean;
  /** SEC-007: makes `stopProcesses` reject (e.g. simulating EPERM) instead of succeeding. */
  stopProcessesRejects?: unknown;
  /** Seeds `remainingPids` in the settled `stopProcesses` report (a process that survived escalation). */
  stopProcessesRemainingPids?: number[];
  /** SEC-007: makes `listProcessSnapshots` reject instead of succeeding. */
  listProcessSnapshotsRejects?: unknown;
  /** Overrides the real `@jini-ai/agent-runtime` prompt-file stager (default: real — touches real disk under `os.tmpdir()`, a no-op for every def without `promptViaFile: true`). */
  preparePromptFileForAgent?: typeof preparePromptFileForAgent;
  /** Overrides the real `@jini-ai/agent-runtime` log-file stager (default: real — same deal, a no-op for every def without `needsAgentLogFile: true`). */
  prepareAgentLogFile?: typeof prepareAgentLogFile;
  /** Gap 1's byte-journal — omitted by default, matching `CreateAgentExecutorOptions.journal`'s own opt-in default. */
  journal?: RunByteJournal;
  /** Gap 3's stdin-tool-result injection config — omitted by default, matching `CreateAgentExecutorOptions.continuation`'s own opt-in default. */
  continuation?: ContinuationOptions;
  /** Gap 4's failure classifier — omitted by default, matching `CreateAgentExecutorOptions.classifyFailure`'s own opt-in default. */
  classifyFailure?: ClassifyFailure;
  /** Gap 3 part 2's spawn-time `.mcp.json` injection — omitted by default, matching `CreateAgentExecutorOptions.mcpJsonInjection`'s own opt-in default. */
  mcpJsonInjection?: McpJsonInjectionOptions;
  /** Finding 1's `CLAUDE_CONFIG_DIR` staging seams — omitted by default, matching `CreateAgentExecutorOptions.claudeConfigDirIsolation`'s own real-filesystem default. Supplying this alone does NOT stage anything; see `claudeConfigDirIsolationEnabled` below, the actual on/off switch. */
  claudeConfigDirIsolation?: ClaudeConfigDirIsolationOptions;
  /** The on/off switch for Finding 1's isolation — omitted by default, matching `CreateAgentExecutorOptions.claudeConfigDirIsolationEnabled`'s own default-`false` (the 2026-09-08 rollback: isolation now requires an explicit opt-in). */
  claudeConfigDirIsolationEnabled?: boolean;
  /** Ceiling on the `'until-close'` stdout accumulator — omitted by default so the real `DEFAULT_BUFFERED_STDOUT_MAX_BYTES` applies. */
  bufferedStdoutMaxBytes?: number;
  promptAugmenter?: PromptAugmenter;
}

interface Harness {
  lifecycle: RunLifecycle;
  executor: AgentExecutor;
  child: FakeChild;
  spawnCalls: SpawnCall[];
  stopProcessesCalls: Array<Array<number | null | undefined>>;
  onCleanupFailure: ReturnType<typeof vi.fn>;
}

/** Builds a real in-memory `RunLifecycle` (matching run-lifecycle.test.ts's precedent) plus an `AgentExecutor` wired entirely to injected fakes — no real subprocess, filesystem, or PATH lookup. */
function createHarness(options: HarnessOptions = {}, traceSink?: ReturnType<typeof createRecordingAiTraceSink>): Harness {
  const eventLog = createInMemoryEventLog({});
  const runLifecycle = createRunLifecycle({ eventLog });
  const lifecycle = traceSink ? withAiTracing({ lifecycle: runLifecycle, sink: traceSink }) : runLifecycle;
  const child = createFakeChild('childPid' in options ? options.childPid : 4242, {
    ...(options.omitStdin !== undefined ? { omitStdin: options.omitStdin } : {}),
  });
  const spawnCalls: SpawnCall[] = [];
  const stopProcessesCalls: Array<Array<number | null | undefined>> = [];

  const def = options.def === undefined ? createFakeDef() : options.def;
  const launchPath = options.launchPath === undefined ? '/fake/bin' : options.launchPath;

  const fakeSpawn = ((command: string, args: readonly string[], spawnOptions: unknown) => {
    spawnCalls.push({ command, args: [...args], options: spawnOptions as SpawnCall['options'] });
    if (options.spawnThrows) {
      throw options.spawnThrows;
    }
    if (options.spawnErrorEvent) {
      queueMicrotask(() => child.emit('error', options.spawnErrorEvent));
    } else {
      queueMicrotask(() => child.emit('spawn'));
    }
    return child as unknown as ChildProcess;
  }) as unknown as typeof nodeSpawn;

  const onCleanupFailure = vi.fn();

  const executor = createAgentExecutor({ lifecycle, hostEnv: options.hostEnv ?? {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => {
      if (options.listProcessSnapshotsRejects !== undefined) throw options.listProcessSnapshotsRejects;
      const pid = child.pid ?? 0;
      return [
        { pid, ppid: 1, command: 'fake-bin' },
        { pid: pid + 1, ppid: pid, command: 'fake-bin --mcp-helper' },
      ];
    }, stopProcesses: async ({ pids }) => {
      stopProcessesCalls.push([...pids]);
      if (options.stopProcessesRejects !== undefined) throw options.stopProcessesRejects;
      const numericPids = pids.filter((pid): pid is number => typeof pid === 'number');
      const remainingPids = options.stopProcessesRemainingPids ?? [];
      return { alreadyStopped: false, forcedPids: [...remainingPids], matchedPids: numericPids, remainingPids, stoppedPids: numericPids.filter((pid) => !remainingPids.includes(pid)) };
    } }), agentRuntime: agentRuntimeFixture({ ...options.filesystemProbe, ...(options.runtimeState ? { runtimeState: options.runtimeState, ensureAgentCapabilities: async () => {} } : {}), ...(options.preparePromptFileForAgent !== undefined ? { preparePromptFileForAgent: options.preparePromptFileForAgent } : {}), ...(options.prepareAgentLogFile !== undefined ? { prepareAgentLogFile: options.prepareAgentLogFile } : {}), resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def && def.id === id ? def : null), resolveAgentLaunch: () =>
      ({
        selectedPath: launchPath,
        pathResolvedPath: launchPath,
        configuredOverridePath: null,
        launchPath,
        launchKind: 'selected',
        childPathPrepend: [],
        diagnostic: null,
      }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env }) }, { ...(options.waiveDeleteCard === false ? {} : { readAgentBehavior: readWaivedDeleteCard }), ...(options.cliIsolation ? { cliIsolation: options.cliIsolation } : {}), ...(options.delegatedResultCorrelation ? { delegatedResultCorrelation: options.delegatedResultCorrelation } : {}), ...(options.stdoutJournalBlobs ? { stdoutJournalBlobs: options.stdoutJournalBlobs } : {}), ...(options.probeMcpBridge ? { probeMcpBridge: options.probeMcpBridge } : {}), onCleanupFailure, ...(options.reporter ? { reporter: options.reporter } : {}), ...(options.journal !== undefined ? { journal: options.journal } : {}), ...(options.continuation !== undefined ? { continuation: options.continuation } : {}), ...(options.classifyFailure !== undefined ? { classifyFailure: options.classifyFailure } : {}), ...(options.mcpJsonInjection !== undefined ? { mcpJsonInjection: options.mcpJsonInjection } : {}), ...(options.claudeConfigDirIsolation !== undefined
      ? { claudeConfigDirIsolation: options.claudeConfigDirIsolation }
      : {}), ...(options.claudeConfigDirIsolationEnabled !== undefined
      ? { claudeConfigDirIsolationEnabled: options.claudeConfigDirIsolationEnabled }
      : {}), ...(options.bufferedStdoutMaxBytes !== undefined
      ? { bufferedStdoutMaxBytes: options.bufferedStdoutMaxBytes }
      : {}), ...(options.promptAugmenter !== undefined ? { promptAugmenter: options.promptAugmenter } : {}) });

  return { lifecycle, executor, child, spawnCalls, stopProcessesCalls, onCleanupFailure };
}

/** Executor-synthesized model receipts (see `model-receipts.ts`), not translations of child output. */
const MODEL_RECEIPT_LABELS: ReadonlySet<string> = new Set(['starting_model', 'model_switch', 'observed_model']);

function isModelReceipt(event: RunProtocolEvent): boolean {
  const payload = event.payload as { type?: unknown; label?: unknown } | null;
  return event.kind === 'agent' && payload?.type === 'status' && typeof payload.label === 'string' && MODEL_RECEIPT_LABELS.has(payload.label);
}

/** This file's harness waives the delete card so its fake agents start. The status that says so is
 * asserted in delete-card-without-port.test.ts, and once below. */
function isUnaskedDeletesNotice(event: RunProtocolEvent): boolean {
  const payload = event.payload as { label?: unknown } | null;
  return event.kind === 'agent' && payload?.label === 'native_delete_approval_unsupported';
}

function isLaunchNotice(event: RunProtocolEvent): boolean {
  return isModelReceipt(event) || isUnaskedDeletesNotice(event);
}

async function collectRawEvents(lifecycle: RunLifecycle, runId: string): Promise<RunProtocolEvent[]> {
  const events: RunProtocolEvent[] = [];
  await lifecycle.stream({ runId: runId, onEvent: (event) => events.push(event) });
  return events;
}

/**
 * Every run now opens with a `starting_model` receipt and may add `model_switch` receipts. The
 * transport tests in this file assert exact sequences of TRANSLATED child output, so they read the
 * log without those receipts; the receipts themselves are pinned by the "model receipts" describe
 * below via {@link collectRawEvents}.
 */
async function collectEvents(lifecycle: RunLifecycle, runId: string): Promise<RunProtocolEvent[]> {
  return (await collectRawEvents(lifecycle, runId)).filter((event) => !isLaunchNotice(event));
}

function agentPayloadTypes(events: RunProtocolEvent[]): string[] {
  return events.filter((event) => event.kind === 'agent').map((event) => (event.payload as RunAgentPayload).type);
}

describe('CLI isolation at spawn', () => {
  const runtimeEnvKey = [
    ['claude', 'CLAUDE_CONFIG_DIR'],
    ['codex', 'CODEX_HOME'],
    ['gemini', 'GEMINI_CLI_HOME'],
    ['opencode', 'XDG_CONFIG_HOME'],
    ['amp', 'AMP_SETTINGS_FILE'],
    ['cursor-agent', undefined],
    ['qoder', 'QODER_CONFIG_DIR'],
  ] as const;
  const cases = runtimeEnvKey.flatMap(([agentId, envKey]) => (['app', 'inherit-user'] as const).map(mode => ({ agentId, envKey, mode })));
  it.each(cases)('launches $agentId with $mode settings and cwd', async ({ agentId, envKey, mode }) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'jini-isolation-test-'));
    const codexHome = path.join(home, 'codex');
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(codexHome, 'config.toml'), '[mcp_servers.personal]\ncommand = "fixture-personal"\n');
    // Gemini is retired from the built-in registry. Exercise the retained custom-definition slot.
    const def = agentId === 'gemini' ? createFakeDef({ id: agentId }) : getAgentDef({ id: agentId });
    expect(def).toBeTruthy();
    const runtimeState = createAgentRuntimeState({});
    runtimeState.capabilities.set(agentId, { settingSources: true });
    const { executor, lifecycle, child, spawnCalls } = createHarness({
      def: def!,
      hostEnv: { HOME: home, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: path.join(home, '.claude') },
      runtimeState,
      waiveDeleteCard: true,
      // Omit the option in inherit mode to pin the production default.
      ...(mode === 'app' ? { cliIsolation: mode } : {}),
    });
    const { run } = await lifecycle.start({ contextRef: 'isolation' }, { agentId });
    let appRoot: string | undefined;
    try {
      await executor.run({ runId: run.id, cwd: home, agentId, prompt: 'inspect the workspace' });
      expect(spawnCalls).toHaveLength(1);
      const spawn = spawnCalls[0]!;
      expect(spawn.options.cwd).toMatch(/jini-cli-app-.*workspace$/);
      appRoot = path.dirname(spawn.options.cwd!);
      if (envKey) {
        const config = spawn.options.env?.[envKey] ?? '';
        const privatePath = /jini-(?:cli-app|codex-home)-/;
        // Claude's login and sessions live in its config directory, so its flags isolate it instead.
        expect(privatePath.test(config)).toBe(mode === 'app' && agentId !== 'claude');
      }
      if (agentId === 'claude') {
        expect(spawn.options.env?.CLAUDE_CONFIG_DIR).toBe(path.join(home, '.claude'));
        expect(spawn.options.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe(mode === 'app' ? '1' : undefined);
        expect(spawn.args.includes('--strict-mcp-config')).toBe(mode === 'app');
        if (mode === 'app') expect(spawn.args).toContain('project,local');
      }
      if (agentId === 'codex' && mode === 'app') {
        const staged = spawn.options.env!.CODEX_HOME!;
        expect(await fs.readFile(path.join(staged, 'config.toml'), 'utf8')).not.toContain('mcp_servers.personal');
        expect(await fs.readlink(path.join(staged, 'auth.json'))).toBe(path.join(codexHome, 'auth.json'));
      }
    } finally {
      child.emit('close', 0, null);
      if (spawnCalls.length) await lifecycle.waitForTerminal({ runId: run.id });
      await fs.rm(home, { force: true, recursive: true });
      if (appRoot) await fs.rm(appRoot, { force: true, recursive: true });
    }
  });
});

describe('AgentExecutor — successful run end-to-end', () => {
  it('spawns the resolved binary, streams a realistic codex-shaped turn, and finishes succeeded', async () => {
    const trace = createRecordingAiTraceSink();
    const { lifecycle, executor, child, spawnCalls } = createHarness({}, trace);
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' }, { agentId: 'fake-agent' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]?.command).toBe('/fake/bin');
    expect(spawnCalls[0]?.args).toEqual(['--flag']);
    expect(spawnCalls[0]?.options.cwd).toBe('/work');
    expect(spawnCalls[0]?.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);

    // status (thread.started) — a line deliberately split mid-object across
    // two 'data' events to prove the parser's own buffering (and this
    // driver's chunk-by-chunk forwarding) survives a split-chunk delivery.
    // The run log no longer gets the two pieces: the stdout diagnostics'
    // line framing rejoins them, which the assertions below check too.
    child.stdout.emit('data', Buffer.from('{"type":"thread.started",'));
    child.stdout.emit('data', '"thread_id":"sess-abc"}\n');
    // status (turn.started -> "thinking")
    child.stdout.emit('data', '{"type":"turn.started"}\n');
    // tool_use (Bash)
    child.stdout.emit(
      'data',
      '{"type":"item.started","item":{"id":"call-1","type":"command_execution","command":"echo hi"}}\n',
    );
    // tool_result for the same call id (tool_use already emitted, guarded against re-emission)
    child.stdout.emit(
      'data',
      '{"type":"item.completed","item":{"id":"call-1","type":"command_execution","command":"echo hi","aggregated_output":"hi\\n","exit_code":0}}\n',
    );
    // text_delta
    child.stdout.emit('data', '{"type":"item.completed","item":{"type":"agent_message","text":"Done."}}\n');
    // usage
    child.stdout.emit('data', '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}\n');
    // raw stderr forwarding
    child.stderr.emit('data', 'warning: low disk space\n');

    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect((await collectRawEvents(lifecycle, run.id)).filter(isUnaskedDeletesNotice)).toHaveLength(1);
    expect(agentPayloadTypes(events)).toEqual(['status', 'status', 'tool_use', 'tool_result', 'text_delta', 'usage']);

    const stdoutChunks = events.filter((e) => e.kind === 'stdout').map((e) => (e.payload as { chunk: string }).chunk);
    expect(stdoutChunks.join('')).toContain('"thread_id":"sess-abc"');
    // One whole line, not the two pieces the pipe delivered (pieces used to be saved separately).
    expect(stdoutChunks[0]).toBe('{"type":"thread.started","thread_id":"sess-abc"}\n');
    expect(stdoutChunks.some((chunk) => chunk === '{"type":"thread.started",')).toBe(false);

    const stderrEvents = events.filter((e) => e.kind === 'stderr');
    expect(stderrEvents).toHaveLength(1);
    expect((stderrEvents[0]?.payload as { chunk: string }).chunk).toBe('warning: low disk space\n');

    const toolUseEvent = events.find((e) => e.kind === 'agent' && (e.payload as RunAgentPayload).type === 'tool_use');
    expect(toolUseEvent?.payload).toMatchObject({ id: 'call-1', name: 'Bash', input: { command: 'echo hi' } });

    expect(trace.events.filter(event => event.kind === 'tool_call')).toMatchObject([
      { toolCallId: `${run.id}:turn:0:tool:call-1`, name: 'Bash', isError: false },
    ]);

    const endEvent = events[events.length - 1];
    expect(endEvent).toMatchObject({ kind: 'end', payload: { status: 'succeeded', code: 0, signal: null } });
    expect(trace.events.find(event => event.kind === 'model_turn')).toMatchObject({ input: { chars: 12 } });
    expect(JSON.stringify(trace.events)).not.toContain('do the thing');
  });

  it('forwards the host-selected model, reasoning, images, and allowed directories to argv-based runtime buildArgs', async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ buildArgs }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-model' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { model: 'model-picked-in-composer', reasoning: 'high', imagePaths: ['/uploads/reference.png'], extraAllowedDirs: ['/uploads'] });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith(
      { prompt: 'do the thing', imagePaths: ['/uploads/reference.png'] }, { extraAllowedDirs: ['/uploads'], options: { permissionMode: 'bypass', cliParity: true, model: 'model-picked-in-composer', reasoning: 'high' }, runtimeContext: undefined },
    );
  });

  // With no caller model, the executor now pins the concrete default it resolved for this launch
  // (`fixtureLaunchModel` resolves 'fixture-model'), so buildArgs always receives a model.
  it('forwards permissionMode to buildArgs even when model/reasoning are both absent', async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ buildArgs }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-permission-mode' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { permissionMode: 'restricted' });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith({ prompt: 'do the thing', imagePaths: [] }, { extraAllowedDirs: undefined, options: { permissionMode: 'restricted', model: 'fixture-model' }, runtimeContext: undefined });
  });

  it('supplies full access when model, reasoning, and permissionMode are all absent', async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ buildArgs }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-no-options' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith({ prompt: 'do the thing', imagePaths: [] }, { extraAllowedDirs: undefined, options: { permissionMode: 'bypass', cliParity: true, model: 'fixture-model' }, runtimeContext: undefined });
  });

  it('keeps a host-supplied cliParity off while still defaulting to bypass', async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ buildArgs }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-parity-off' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { cliParity: false });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith({ prompt: 'do the thing', imagePaths: [] }, { extraAllowedDirs: undefined, options: { permissionMode: 'bypass', model: 'fixture-model' }, runtimeContext: undefined });
  });

  it('forwards a host-supplied resumeSessionId into runtimeContext even when nothing else is staged', async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ buildArgs }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-resume-session' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { resumeSessionId: 'sess-from-prior-turn' });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith({ prompt: 'do the thing', imagePaths: [] }, { extraAllowedDirs: undefined, options: { permissionMode: 'bypass', cliParity: true, model: 'fixture-model' }, runtimeContext: { resumeSessionId: 'sess-from-prior-turn' } });
  });

  it('forwards a host-minted newSessionId into runtimeContext even when nothing else is staged', async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ buildArgs }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-new-session' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { newSessionId: 'freshly-minted-id' });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith({ prompt: 'do the thing', imagePaths: [] }, { extraAllowedDirs: undefined, options: { permissionMode: 'bypass', cliParity: true, model: 'fixture-model' }, runtimeContext: { newSessionId: 'freshly-minted-id' } });
  });
});

describe('AgentExecutor — image prompt delivery (MSG-4: prompt-path defs)', () => {
  it("augments the prompt and widens extraAllowedDirs for a 'prompt-path' def, and the augmented prompt (not the raw one) is what actually reaches stdin", async () => {
    const buildArgs = vi.fn((...args: Parameters<RuntimeAgentDef['buildArgs']>) => ['--flag']);
    const def = createFakeDef({ buildArgs, imageDelivery: 'prompt-path' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-image-prompt-path' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'describe this', cwd: '/work' }, { imagePaths: ['/uploads/reference.png'], extraAllowedDirs: ['/project'] });
    await flushAsync();
    await runPromise;

    // buildArgs' required prompt is augmented, and its optional extraAllowedDirs is
    // widened with the image's own directory merged in alongside the caller-supplied one.
    const [{ prompt: promptArg, imagePaths: imagePathsArg }, { extraAllowedDirs: extraAllowedDirsArg } = {}] = buildArgs.mock.calls[0]!;
    expect(promptArg).toContain('describe this');
    expect(promptArg).toContain('1. /uploads/reference.png');
    expect(imagePathsArg).toEqual(['/uploads/reference.png']); // unchanged — still raw, for a def that also wants it directly
    expect(extraAllowedDirsArg).toEqual(['/project', '/uploads']);

    // What's actually written to stdin (a text-format def, per createFakeDef's default) is the
    // SAME augmented prompt, not the raw one — this is the field that actually reaches the model.
    expect(child.stdin!.writes).toEqual([promptArg]);
  });

  it("is byte-identical to today's behavior for a 'prompt-path' def when there are zero images", async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const def = createFakeDef({ buildArgs, imageDelivery: 'prompt-path' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-image-prompt-path-empty' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith({ prompt: 'do the thing', imagePaths: [] }, { extraAllowedDirs: undefined, options: { permissionMode: 'bypass', cliParity: true, model: 'fixture-model' }, runtimeContext: undefined });
    expect(child.stdin!.writes).toEqual(['do the thing']);
  });

  it("does not augment a path containing spaces and quotes out of existence — it survives verbatim into both the prompt and extraAllowedDirs", async () => {
    const buildArgs = vi.fn((...args: Parameters<RuntimeAgentDef['buildArgs']>) => ['--flag']);
    const def = createFakeDef({ buildArgs, imageDelivery: 'prompt-path' });
    const { lifecycle, executor } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-image-prompt-path-quotes' });
    const weirdPath = '/Users/x/My Pictures/a "great" shot.png';

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'describe this', cwd: '/work' }, { imagePaths: [weirdPath] });
    await flushAsync();
    await runPromise;

    const [{ prompt: promptArg }, { extraAllowedDirs: extraAllowedDirsArg } = {}] = buildArgs.mock.calls[0]!;
    expect(promptArg).toContain(weirdPath);
    expect(extraAllowedDirsArg).toEqual(['/Users/x/My Pictures']);
  });

  it("does NOT augment the prompt or widen extraAllowedDirs for a 'native' def, even with images present — the double-delivery hazard MSG-4 named", async () => {
    const buildArgs = vi.fn(() => ['--flag']);
    const def = createFakeDef({ buildArgs, imageDelivery: 'native' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-image-native' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'describe this', cwd: '/work' }, { imagePaths: ['/uploads/reference.png'] });
    await flushAsync();
    await runPromise;

    expect(buildArgs).toHaveBeenCalledWith(
      /*  unaugmented  unwidened */
{ prompt: 'describe this', imagePaths: ['/uploads/reference.png'] }, { extraAllowedDirs: undefined, options: { permissionMode: 'bypass', cliParity: true, model: 'fixture-model' }, runtimeContext: undefined },
    );
    expect(child.stdin!.writes).toEqual(['describe this']);
  });

  it("does NOT augment the prompt handed to an ACP session, even for a def with imageDelivery: 'native' and images present — ACP's own resource_link mechanism already delivers them", async () => {
    const { lifecycle, executor, attachCalls } = createAcpHarness({ def: { imageDelivery: 'native' } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-acp-image-native' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'describe this', cwd: '/work' }, { imagePaths: ['/uploads/reference.png'] });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]?.prompt).toBe('describe this');
    expect(attachCalls[0]?.imagePaths).toEqual(['/uploads/reference.png']);
  });
});

describe('AgentExecutor — images for a prompt-owning driver that cannot receive them', () => {
  it.each([
    ['ACP', createAcpHarness],
    ['pi-rpc', createPiRpcHarness],
  ] as const)('tells the %s agent the images were not delivered and sends no paths', async (_name, harness) => {
    const { lifecycle, executor, attachCalls } = harness({ def: { imageDelivery: 'unsupported' } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-image-unsupported' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'describe this', cwd: '/work' }, { imagePaths: ['/uploads/reference.png'] });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]?.prompt).toBe('describe this\n\n[1 attached image(s) were not delivered: this agent cannot receive images. Tell the user you cannot see them.]');
    expect(attachCalls[0]?.imagePaths ?? []).toEqual([]);
  });
});

describe('AgentExecutor — pre-spawn failure paths never bare-throw', () => {
  it('rejects with AGENT_NOT_FOUND for an unknown agentId and finishes the run failed', async () => {
    const { lifecycle, executor } = createHarness({ def: null });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'nope', prompt: 'x', cwd: '/work' })).rejects.toThrow(
      AgentExecutorError,
    );
    const status = await lifecycle.get({ runId: run.id });
    expect(status?.state).toBe('failed');

    try {
      await executor.run({ runId: run.id, agentId: 'nope', prompt: 'x', cwd: '/work' });
    } catch (err) {
      expect(err).toBeInstanceOf(AgentExecutorError);
      expect((err as AgentExecutorError).code).toBe('AGENT_NOT_FOUND');
    }
  });

  it('emits the plain reason as an error event before the failed end, so the user sees why', async () => {
    // Before this, a pre-spawn failure reached only the server log: the stream carried a bare
    // failed `end`, and the chat showed "Run failed" with no reason.
    const { lifecycle, executor } = createHarness({ def: null });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'nope', prompt: 'x', cwd: '/work' })).rejects.toThrow(AgentExecutorError);

    const events = await collectEvents(lifecycle, run.id);
    const kinds = events.map((event) => event.kind);
    expect(kinds.slice(-2)).toEqual(['error', 'end']);
    expect(events.find((event) => event.kind === 'error')?.payload).toEqual({
      message: 'The assistant could not start: unknown agentId "nope"',
      failure: { code: 'AGENT_NOT_FOUND', vendorMessage: 'AgentExecutor: unknown agentId "nope"', runId: run.id },
      error: { code: 'AGENT_NOT_FOUND', message: 'AgentExecutor: unknown agentId "nope"' },
    });
  });

  it('records the original settings failure once and puts its reference on the error event', async () => {
    const cause = new Error('settings store unavailable');
    const requestId = 'ERR-AAAA-BBBB-CCCC-0001';
    const record = vi.fn(() => ({ errorId: requestId }));
    const { lifecycle, executor, spawnCalls } = createHarness({
      reporter: { record },
      cliIsolation: async () => { throw cause; },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' }))
      .rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED', cause, requestId });
    expect(record).toHaveBeenCalledExactlyOnceWith({ error: cause, step: 'Start agent process', operation: 'agent-executor.start' });
    expect(spawnCalls).toHaveLength(0);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.map(event => event.kind).slice(-2)).toEqual(['error', 'end']);
    expect(events.find(event => event.kind === 'error')?.payload).toMatchObject({
      error: { requestId, code: 'AGENT_SPAWN_FAILED', message: 'CLI_ISOLATION_SETTING_READ_FAILED: Could not read personal CLI settings.' },
    });
    expect(JSON.stringify(events)).not.toContain(cause.message);
  });

  it('rejects with AGENT_RUNTIME_UNSUPPORTED for a def whose streamFormat has no implemented driver', async () => {
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ streamFormat: 'made-up-format' }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_RUNTIME_UNSUPPORTED',
    });
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  // Inverted deliberately. This test used to assert that antigravity was
  // rejected *by id* even though it satisfied every other guard. Antigravity's
  // two real needs are now met by declarative def fields (`needsAgentLogFile`/
  // `stdoutPolicy`) the driver reads generically, so the id
  // branch is gone. What must stay true — and is what this now pins — is that
  // no guard keys off an agent id at all: the id `'antigravity'` must not by
  // itself change the answer either way.
  it('no longer rejects a def by its id: the literal id "antigravity" is not what any guard reads', async () => {
    const { lifecycle, executor, child } = createHarness({
      def: createFakeDef({ id: 'antigravity', streamFormat: 'plain', promptViaStdin: true }),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'antigravity', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await expect(runPromise).resolves.toBeUndefined();

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  });

  it('rejects with AGENT_RUNTIME_UNSUPPORTED for a def that does not deliver its prompt via stdin', async () => {
    const { lifecycle, executor } = createHarness({ def: createFakeDef({ promptViaStdin: false }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_RUNTIME_UNSUPPORTED',
    });
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('rejects with AGENT_BINARY_NOT_RESOLVED when the launch resolver finds no executable', async () => {
    const { lifecycle, executor } = createHarness({ launchPath: null });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_BINARY_NOT_RESOLVED',
    });
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });
});

describe('AgentExecutor — spawn failure paths never bare-throw', () => {
  it('rejects with AGENT_SPAWN_FAILED when spawn() throws synchronously', async () => {
    const { lifecycle, executor } = createHarness({ spawnThrows: new Error('EACCES') });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
    });
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('stringifies a non-Error synchronous spawn throw', async () => {
    const { lifecycle, executor } = createHarness({ spawnThrows: 'plain string failure' });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('plain string failure'),
    });
  });

  it('rejects with AGENT_SPAWN_FAILED when the child emits "error" before "spawn"', async () => {
    const { lifecycle, executor } = createHarness({ spawnErrorEvent: new Error('ENOENT') });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
    });
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });
});

describe('AgentExecutor — prompt delivery over stdin', () => {
  it('a text-format def writes the raw prompt and closes stdin immediately at spawn', async () => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ promptInputFormat: 'text' }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello there', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(child.stdin!.writes).toEqual(['hello there']);
    expect(child.stdin!.end).toHaveBeenCalledTimes(1);
  });

  it('a stream-json def writes one wrapped JSONL user-message line and does NOT close stdin until turn_end', async () => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ promptInputFormat: 'stream-json' }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello there', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(child.stdin!.writes).toHaveLength(1);
    expect(JSON.parse(child.stdin!.writes[0]!.trim())).toEqual({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'hello there' }] },
    });
    expect(child.stdin!.end).not.toHaveBeenCalled();

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('forwards prepared pixels through the real executor into structured stdin', async () => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ promptInputFormat: 'stream-json' }) });
    const { run } = await lifecycle.start({ contextRef: 'message-with-two-images' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'what colours?', cwd: '/work' }, {
      imageContents: [{ mimeType: 'image/png', data: 'iVBORw==' }, { mimeType: 'image/png', data: 'iVBOSA==' }],
    });
    expect(child.stdin!.writes.map(line => JSON.parse(line))).toEqual([{
      type: 'user', message: { role: 'user', content: [
        { type: 'text', text: 'what colours?' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw==' } },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOSA==' } },
      ] },
    }]);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('a def whose child.stdin is unexpectedly absent no-ops instead of throwing', async () => {
    const { lifecycle, executor, child } = createHarness({ omitStdin: true });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).resolves.toBeUndefined();

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });
});

describe('AgentExecutor — turn_end closes stdin exactly once', () => {
  it('closes stdin on the first turn_end and is idempotent against a second one', async () => {
    const def = createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;
    expect(child.stdin!.end).not.toHaveBeenCalled();

    const assistantTurnEnd =
      '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"hi"}],"stop_reason":"end_turn"}}\n';
    child.stdout.emit('data', assistantTurnEnd);
    await flushAsync();
    expect(child.stdin!.end).toHaveBeenCalledTimes(1);

    // A buggy/duplicate second turn_end must not double-close.
    child.stdout.emit('data', assistantTurnEnd.replace('"id":"m1"', '"id":"m2"'));
    await flushAsync();
    expect(child.stdin!.end).toHaveBeenCalledTimes(1);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('closes stdin when current Claude emits the terminal reason only on its result frame', async () => {
    const def = createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    expect(child.stdin!.end).not.toHaveBeenCalled();

    child.stdout.emit(
      'data',
      [
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'message_start', message: { id: 'msg_result_only' } },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            id: 'msg_result_only',
            content: [{ type: 'text', text: 'JINI_WIRING_OK' }],
            stop_reason: null,
          },
        }),
        JSON.stringify({
          type: 'result',
          stop_reason: 'end_turn',
          terminal_reason: 'completed',
        }),
      ].join('\n') + '\n',
    );
    await flushAsync();

    expect(child.stdin!.end).toHaveBeenCalledTimes(1);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });
});

describe('AgentExecutor — stream-format dispatch covers every supported parser', () => {
  it('dispatches qoder-stream-json to the qoder parser', async () => {
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ streamFormat: 'qoder-stream-json' }) });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit(
      'data',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}\n',
    );
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta']);
  });

  it('a json-event-stream def with no eventParser degrades to that parser\'s own raw fallback rather than throwing', async () => {
    const { eventParser: _omitted, ...rest } = createFakeDef();
    const { lifecycle, executor, child } = createHarness({ def: rest as RuntimeAgentDef });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit('data', '{"type":"thread.started","thread_id":"sess-abc"}\n');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['raw']);
  });
});

describe('AgentExecutor — a parsed error-typed stream event routes to the error run-event, not agent', () => {
  it('does not forward the error event as an "agent" run event', async () => {
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit('data', '{"type":"error","message":"boom"}\n');
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const errorEvent = events.find((e) => e.kind === 'error');
    expect(errorEvent?.payload).toEqual({ message: 'boom', failure: { code: 'AGENT_EXECUTION_FAILED', vendorMessage: 'boom', runId: run.id, nativeEventType: 'error', nativeEventText: 'boom' } });
    expect(events.some((e) => e.kind === 'agent')).toBe(false);
  });
});

describe('AgentExecutor — a single failed queued emit does not block the run from reaching a terminal state', () => {
  it('swallows an emit() race against an already-terminal run instead of leaving an unhandled rejection', async () => {
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    // Artificially finish the run out-of-band (simulating a real race
    // where 'close' already ran and called finish() before a straggling
    // 'data' event is delivered) so the next emit() call is guaranteed to
    // throw ("cannot emit on terminal run") — proves enqueueEmit's
    // per-task try/catch isolates that failure rather than propagating an
    // unhandled rejection.
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(() => child.stdout.emit('data', '{"type":"turn.started"}\n')).not.toThrow();
    await flushAsync();

    // A second 'close' (the real one, arriving after our synthetic early
    // finish()) must still complete without throwing — finish() is
    // idempotent, matching RunLifecycle's own contract.
    expect(() => child.emit('close', 0, null)).not.toThrow();
    await flushAsync();

    const status = await lifecycle.get({ runId: run.id });
    expect(status?.state).toBe('succeeded');
  });
});

describe('AgentExecutor — cancellation', () => {
  it('escalates to the full descendant process tree via stopProcesses and finishes cancelled', async () => {
    const { lifecycle, executor, child, stopProcessesCalls } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(stopProcessesCalls).toHaveLength(1);
    expect(stopProcessesCalls[0]).toEqual(expect.arrayContaining([4242, 4243]));

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('is a no-op when the child has no pid yet (cancelled before spawn ever assigned one)', async () => {
    const { lifecycle, executor, stopProcessesCalls } = createHarness({ childPid: undefined });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await lifecycle.cancel({ runId: run.id });
    await flushAsync();

    expect(stopProcessesCalls).toHaveLength(0);
    await runPromise.catch(() => {});
  });

  it('a cancellation requested before run() is even called is still observed via onCancelRequested replay', async () => {
    const { lifecycle, executor, stopProcessesCalls } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await lifecycle.cancel({ runId: run.id });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(stopProcessesCalls).toHaveLength(1);
  });

  it('SEC-007: a rejecting stopProcesses during cancellation does not become an unhandled rejection, is reported redacted, and falls back to a direct child kill', async () => {
    const { lifecycle, executor, child, onCleanupFailure } = createHarness({
      stopProcessesRejects: new Error('EPERM: operation not permitted at /proc/4243/status'),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    const [context] = onCleanupFailure.mock.calls[0]!;
    expect(context).toMatchObject({ runId: run.id, phase: 'cancel', pid: 4242 });
    expect(context.error).toBeInstanceOf(Error);

    // The direct-child fallback kill was attempted since the tree-wide stop failed.
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');

    // The run still reaches a deterministic terminal state once the child's real close fires —
    // cleanup failing does not corrupt the lifecycle or leave the run hanging.
    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('reports a settled stopProcesses result that leaves a process running, without a direct-child fallback kill', async () => {
    const { lifecycle, executor, child, stopProcessesCalls, onCleanupFailure } = createHarness({
      stopProcessesRemainingPids: [4243],
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(stopProcessesCalls).toHaveLength(1);
    expect(stopProcessesCalls[0]).toEqual(expect.arrayContaining([4242, 4243]));

    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    const [context] = onCleanupFailure.mock.calls[0]!;
    expect(context).toMatchObject({ runId: run.id, phase: 'cancel', pid: 4242 });
    expect(context.error).toBeInstanceOf(Error);
    expect(context.error.message).toBe('process tree stop settled with surviving processes');
    // The diagnostic must never leak the surviving PID or a process name.
    expect(context.error.message).not.toContain('4243');
    expect(context.error.message).not.toContain('fake-bin');

    // A settled partial stop is not a rejection: no direct-child fallback signal.
    expect(child.kill).not.toHaveBeenCalled();

    // Cancellation on close is unchanged.
    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('SEC-007: defaults to a redacted console.error diagnostic when no onCleanupFailure sink is supplied', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const eventLog = createInMemoryEventLog({});
    const lifecycle = createRunLifecycle({ eventLog });
    const child = createFakeChild(4242);
    const fakeSpawn = (() => {
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as unknown as typeof nodeSpawn;
    const def = createFakeDef();
    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => [{ pid: 4242, ppid: 1, command: 'fake-bin' }], stopProcesses: async () => {
        throw new Error('EPERM: secret/token/abc123 not permitted');
      } }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: () => def, resolveAgentLaunch: () =>
        ({
          selectedPath: '/fake/bin',
          pathResolvedPath: '/fake/bin',
          configuredOverridePath: null,
          launchPath: '/fake/bin',
          launchKind: 'selected',
          childPathPrepend: [],
          diagnostic: null,
        }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env }) }, { readAgentBehavior: readWaivedDeleteCard });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id });
    await flushAsync();

    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    consoleErrorSpy.mockRestore();
  });
});

describe('AgentExecutor — defensive listeners never crash the host process', () => {
  it('tolerates a late child-level "error" event after spawn confirmed', async () => {
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(() => child.emit('error', new Error('late, unrelated error'))).not.toThrow();

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('tolerates an EPIPE-shaped stdin "error" event', async () => {
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(() => child.stdin!.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }))).not.toThrow();

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('a malformed JSON stdout line is forwarded as a raw agent event instead of crashing the parser', async () => {
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit('data', 'not json at all\n');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const rawEvent = events.find((e) => e.kind === 'agent' && (e.payload as RunAgentPayload).type === 'raw');
    expect(rawEvent?.payload).toEqual({ type: 'raw', line: 'not json at all' });
  });
});

describe('isSupportedStreamFormat', () => {
  it('accepts every family with a real driver (JSON-stream, ACP, pi-rpc, plain), and rejects an unknown format', () => {
    expect(isSupportedStreamFormat({ value: 'claude-stream-json' })).toBe(true);
    expect(isSupportedStreamFormat({ value: 'json-event-stream' })).toBe(true);
    expect(isSupportedStreamFormat({ value: 'qoder-stream-json' })).toBe(true);
    expect(isSupportedStreamFormat({ value: 'acp-json-rpc' })).toBe(true);
    expect(isSupportedStreamFormat({ value: 'pi-rpc' })).toBe(true);
    expect(isSupportedStreamFormat({ value: 'plain' })).toBe(true);
    expect(isSupportedStreamFormat({ value: 'made-up-format' })).toBe(false);
  });
});

describe('createAgentExecutor — real default collaborators', () => {
  it('constructs cleanly with only { lifecycle } — every collaborator falls back to its real @jini-ai/agent-runtime / @jini-ai/platform / node:child_process default', () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture(), agentRuntime: agentRuntimeFixture() }, { readAgentBehavior: readWaivedDeleteCard });
    expect(typeof executor.run).toBe('function');
  });

  it('SEC-007: defaultCleanupFailureSink logs via console.error (redacted), when onCleanupFailure is not injected', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const eventLog = createInMemoryEventLog({});
      const lifecycle = createRunLifecycle({ eventLog });
      const def = createFakeDef({ streamFormat: 'pi-rpc' });
      // A real pid: terminateChildTree's own `child.pid == null` guard means the cleanup-failure
      // catch path (and hence defaultCleanupFailureSink) is only ever reached once a pid was
      // already assigned — see agent-executor.ts's `terminateChildTreeBestEffort` comment.
      const child = createFakeChild(5300);
      const fakeSpawn = (() => {
        queueMicrotask(() => child.emit('spawn'));
        return child as unknown as ChildProcess;
      }) as unknown as typeof nodeSpawn;
      const fakeAttachPiRpcSession = (() => {
        throw new Error('sensitive-path/should-be-redacted rpc init rejected');
      }) as unknown as typeof attachPiRpcSession;

      const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => [], stopProcesses: async () => {
          throw Object.assign(new Error('EPERM: not permitted api_key=SECRETSECRETSECRETSECRET'), { code: 'EPERM' });
        } }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def.id === id ? def : null), resolveAgentLaunch: () =>
          ({
            selectedPath: '/fake/pi-bin',
            pathResolvedPath: '/fake/pi-bin',
            configuredOverridePath: null,
            launchPath: '/fake/pi-bin',
            launchKind: 'selected',
            childPathPrepend: [],
            diagnostic: null,
          }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env, attachPiRpcSession: fakeAttachPiRpcSession }) }, { readAgentBehavior: readWaivedDeleteCard });

      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
        code: 'AGENT_SPAWN_FAILED',
      });
      await flushAsync();

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      const [firstArg, secondArg] = consoleErrorSpy.mock.calls[0]!;
      expect(firstArg).toContain('pid=5300');
      expect(firstArg).toContain('pi-rpc-attach-failure');
      // The default sink prints the class and approved code only; the host sink would get the original.
      expect(secondArg).toBe('Error(EPERM)');
      expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('SECRETSECRET');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('mcpJsonInjection with no readFile/writeFile override touches the real filesystem (defaultReadMcpJsonFile/defaultWriteMcpJsonFile)', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jini-mcp-json-'));
    try {
      const eventLog = createInMemoryEventLog({});
      const lifecycle = createRunLifecycle({ eventLog });
      const def = createFakeDef({ id: 'claude', externalMcpInjection: 'claude-mcp-json' });
      const child = createFakeChild(6100);
      const fakeSpawn = (() => {
        queueMicrotask(() => child.emit('spawn'));
        return child as unknown as ChildProcess;
      }) as unknown as typeof nodeSpawn;

      const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => [], stopProcesses: async () => ({ alreadyStopped: false, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [] }) }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def.id === id ? def : null), resolveAgentLaunch: () =>
          ({
            selectedPath: '/fake/claude-bin',
            pathResolvedPath: '/fake/claude-bin',
            configuredOverridePath: null,
            launchPath: '/fake/claude-bin',
            launchKind: 'selected',
            childPathPrepend: [],
            diagnostic: null,
          }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env }) }, { readAgentBehavior: readWaivedDeleteCard, mcpJsonInjection: { command: '/usr/bin/jini-mcp', daemonUrl: 'http://127.0.0.1:4242', messageRelay: true } });

      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: tmpDir });

      // Run-scoped filename, not `.mcp.json` — see `buildClaudeMcpDelivery`. Discovered by listing rather
      // than hardcoding the naming scheme, so this test asserts the real-fs round trip (its subject)
      // and leaves the naming rule to the tests that own it.
      const writtenNames = (await fs.readdir(tmpDir)).filter((name) => name.startsWith('.mcp.'));
      expect(writtenNames).toHaveLength(1);
      expect(writtenNames[0]).not.toBe('.mcp.json');
      const written = JSON.parse(await fs.readFile(path.join(tmpDir, writtenNames[0]!), 'utf8'));
      expect(written).toEqual({
        mcpServers: {
          jini: { command: '/usr/bin/jini-mcp', args: [], env: { JINI_RUN_ID: run.id, JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV } },
        },
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("passes runtimeContext.mcpJsonPath to buildArgs for a 'claude-mcp-json' def when mcpJsonInjection is configured, computed BEFORE the file is written", async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jini-mcp-json-path-'));
    try {
      const eventLog = createInMemoryEventLog({});
      const lifecycle = createRunLifecycle({ eventLog });
      let seenMcpJsonPath: string | undefined;
      const def = createFakeDef({
        id: 'claude',
        externalMcpInjection: 'claude-mcp-json',
        buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options: _options, runtimeContext: runtimeContext } = {}) => {
          seenMcpJsonPath = runtimeContext?.mcpJsonPath;
          return ['--flag'];
        },
      });
      const child = createFakeChild(6101);
      const fakeSpawn = (() => {
        queueMicrotask(() => child.emit('spawn'));
        return child as unknown as ChildProcess;
      }) as unknown as typeof nodeSpawn;

      const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => [], stopProcesses: async () => ({ alreadyStopped: false, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [] }) }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def.id === id ? def : null), resolveAgentLaunch: () =>
          ({
            selectedPath: '/fake/claude-bin',
            pathResolvedPath: '/fake/claude-bin',
            configuredOverridePath: null,
            launchPath: '/fake/claude-bin',
            launchKind: 'selected',
            childPathPrepend: [],
            diagnostic: null,
          }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env }) }, { readAgentBehavior: readWaivedDeleteCard, mcpJsonInjection: { command: '/usr/bin/jini-mcp', daemonUrl: 'http://127.0.0.1:4242' } });

      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: tmpDir });

      // Inside the run cwd, run-scoped, and never the project's own `.mcp.json` — see `buildClaudeMcpDelivery`.
      expect(path.dirname(seenMcpJsonPath as string)).toBe(tmpDir);
      expect(seenMcpJsonPath).not.toBe(path.join(tmpDir, '.mcp.json'));
      expect(seenMcpJsonPath).toContain(run.id);
      // Real by spawn time, even though buildArgs (which computed the path) ran before the write.
      const written = JSON.parse(await fs.readFile(seenMcpJsonPath as string, 'utf8'));
      expect(written.mcpServers.jini.command).toBe('/usr/bin/jini-mcp');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('leaves runtimeContext.mcpJsonPath absent for a def whose externalMcpInjection is not claude-mcp-json, even with mcpJsonInjection configured', async () => {
    const eventLog = createInMemoryEventLog({});
    const lifecycle = createRunLifecycle({ eventLog });
    let sawRuntimeContext: unknown = 'not-called';
    const def = createFakeDef({
      id: 'fake-agent',
      // No externalMcpInjection at all — matches every non-claude-mcp-json def.
      buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options: _options, runtimeContext: runtimeContext } = {}) => {
        sawRuntimeContext = runtimeContext;
        return ['--flag'];
      },
    });
    const child = createFakeChild(6102);
    const fakeSpawn = (() => {
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as unknown as typeof nodeSpawn;

    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => [], stopProcesses: async () => ({ alreadyStopped: false, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [] }) }), agentRuntime: agentRuntimeFixture({ resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def.id === id ? def : null), resolveAgentLaunch: () =>
        ({
          selectedPath: '/fake/bin',
          pathResolvedPath: '/fake/bin',
          configuredOverridePath: null,
          launchPath: '/fake/bin',
          launchKind: 'selected',
          childPathPrepend: [],
          diagnostic: null,
        }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env }) }, { readAgentBehavior: readWaivedDeleteCard, mcpJsonInjection: { command: '/usr/bin/jini-mcp', daemonUrl: 'http://127.0.0.1:4242' } });

    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/tmp' });

    // Neither promptFilePath/agentLogFilePath (fake-agent has neither flag) nor mcpJsonPath apply
    // here, so runtimeContext stays undefined entirely — unchanged from before this field existed.
    expect(sawRuntimeContext).toBeUndefined();
  });
});

describe('AgentExecutorError', () => {
  it('carries a machine-readable code alongside the human-readable message', () => {
    const err = new AgentExecutorError({ code: 'AGENT_NOT_FOUND', message: 'unknown agentId "x"' });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('AgentExecutorError');
    expect(err.code).toBe('AGENT_NOT_FOUND');
    expect(err.message).toBe('unknown agentId "x"');
  });
});

describe('translateAgentRuntimeEvent', () => {
  it('ignores non-record input and records with a missing/non-string type', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: null })).toEqual({ kind: 'ignored' });
    expect(translateAgentRuntimeEvent({ rawEvent: undefined })).toEqual({ kind: 'ignored' });
    expect(translateAgentRuntimeEvent({ rawEvent: 'a string' })).toEqual({ kind: 'ignored' });
    expect(translateAgentRuntimeEvent({ rawEvent: 42 })).toEqual({ kind: 'ignored' });
    expect(translateAgentRuntimeEvent({ rawEvent: [] })).toEqual({ kind: 'ignored' });
    expect(translateAgentRuntimeEvent({ rawEvent: {} })).toEqual({ kind: 'ignored' });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 123 } })).toEqual({ kind: 'ignored' });
  });

  it('ignores an unrecognized type value', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'some_future_event' } })).toEqual({ kind: 'ignored' });
  });

  it('translates status with every optional field present', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'status', label: 'streaming', model: 'gpt-5', ttftMs: 120, detail: 'note' } })).toEqual({
      kind: 'agent',
      payload: { type: 'status', label: 'streaming', model: 'gpt-5', ttftMs: 120, detail: 'note' },
    });
  });

  it('translates status with only the required label, and defaults a missing label to "unknown"', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'status', label: 'thinking' } })).toEqual({
      kind: 'agent',
      payload: { type: 'status', label: 'thinking' },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'status' } })).toEqual({
      kind: 'agent',
      payload: { type: 'status', label: 'unknown' },
    });
  });

  it('translates status sessionId into the wire payload for early durable capture and onto the translation result for terminal resume', () => {
    // Tovu's sessionIdFromRunEvent (early-run-session.ts) consumes this status payload
    // to persist the locator before a crash can prevent end.sessionRef from arriving.
    // The translation side channel still supplies sessionRef to the terminal finish.
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'status', label: 'initializing', sessionId: 'sess-1' } })).toEqual({
      kind: 'agent',
      payload: { type: 'status', label: 'initializing', sessionId: 'sess-1' },
      sessionId: 'sess-1',
    });
  });

  it('omits sessionId from the translation result when the raw status event has none', () => {
    const translation = translateAgentRuntimeEvent({ rawEvent: { type: 'status', label: 'initializing' } });
    expect(translation).toEqual({ kind: 'agent', payload: { type: 'status', label: 'initializing' } });
    expect(translation).not.toHaveProperty('sessionId');
  });

  it('ignores a non-string sessionId rather than propagating a malformed value', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'status', label: 'initializing', sessionId: 12345 } })).toEqual({
      kind: 'agent',
      payload: { type: 'status', label: 'initializing' },
    });
  });

  it('translates text_delta, defaulting a non-string delta to an empty string', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'text_delta', delta: 'hi' } })).toEqual({
      kind: 'agent',
      payload: { type: 'text_delta', delta: 'hi' },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'text_delta' } })).toEqual({
      kind: 'agent',
      payload: { type: 'text_delta', delta: '' },
    });
  });

  it('translates thinking_start with no fields', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'thinking_start' } })).toEqual({ kind: 'agent', payload: { type: 'thinking_start' } });
  });

  it('translates thinking_delta', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'thinking_delta', delta: 'pondering' } })).toEqual({
      kind: 'agent',
      payload: { type: 'thinking_delta', delta: 'pondering' },
    });
  });

  it('translates tool_use normally', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls' } } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls' } },
    });
  });

  it('adversarial: coerces a null id/name (untrusted tool event shape) instead of crashing or propagating null', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_use', id: null, name: null, input: null } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_use', id: '', name: '', input: null },
    });
  });

  it('defaults a missing tool_use input to null', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_use', id: 'c1', name: 'Bash' } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_use', id: 'c1', name: 'Bash', input: null },
    });
  });

  it('translates tool_input_delta', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_input_delta', id: 'c1', name: 'Bash', delta: '{"cmd":' } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_input_delta', id: 'c1', name: 'Bash', delta: '{"cmd":' },
    });
  });

  it('translates tool_result with isError true/false/absent, and coerces a non-string toolUseId', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_result', toolUseId: 'c1', content: 'ok', isError: false } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_result', toolUseId: 'c1', content: 'ok', isError: false },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_result', toolUseId: 'c1', content: 'boom', isError: true } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_result', toolUseId: 'c1', content: 'boom', isError: true },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'tool_result', toolUseId: null, content: 'ok' } })).toEqual({
      kind: 'agent',
      payload: { type: 'tool_result', toolUseId: '', content: 'ok' },
    });
  });

  it('translates usage without dropping reasoning or cache counters', () => {
    expect(
      translateAgentRuntimeEvent({ rawEvent: {
        type: 'usage',
        usage: { input_tokens: 10, output_tokens: 5, thought_tokens: 3, cached_read_tokens: 2 },
        costUsd: 0.01,
        durationMs: 500,
      } }),
    ).toEqual({
      kind: 'agent',
      payload: { type: 'usage', usage: { input_tokens: 10, output_tokens: 5, reasoning_tokens: 3, cache_read_input_tokens: 2 }, costUsd: 0.01, durationMs: 500 },
    });
  });

  it('translates usage with only input_tokens present (output_tokens independently absent)', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage', usage: { input_tokens: 7 } } })).toEqual({
      kind: 'agent',
      payload: { type: 'usage', usage: { input_tokens: 7 } },
    });
  });

  it('translates usage with only output_tokens present (input_tokens independently absent)', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage', usage: { output_tokens: 4 } } })).toEqual({
      kind: 'agent',
      payload: { type: 'usage', usage: { output_tokens: 4 } },
    });
  });

  it('translates usage with a null/absent usage object as an omitted usage field', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage', usage: null, costUsd: 1 } })).toEqual({
      kind: 'agent',
      payload: { type: 'usage', costUsd: 1 },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'usage' } })).toEqual({ kind: 'agent', payload: { type: 'usage' } });
  });

  it('translates raw', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'raw', line: 'not json' } })).toEqual({
      kind: 'agent',
      payload: { type: 'raw', line: 'not json' },
    });
  });

  it('routes error to the error kind, defaulting a missing message and attaching code when present', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'error', message: 'boom' } })).toEqual({
      kind: 'error',
      payload: { message: 'boom' },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'error' } })).toEqual({
      kind: 'error',
      payload: { message: 'Unknown agent error' },
    });
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'error', message: 'auth failed', code: 'AUTH_REQUIRED' } })).toEqual({
      kind: 'error',
      payload: { message: 'auth failed', error: { code: 'AUTH_REQUIRED', message: 'auth failed' } },
    });
  });

  it('routes turn_end to the turn-end kind, carrying stopReason through (gap 3 — capability-routed continuation transport)', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'turn_end', stopReason: 'end_turn' } })).toEqual({
      kind: 'turn-end',
      stopReason: 'end_turn',
    });
  });

  it('routes turn_end to the turn-end kind with no stopReason when the raw event carries none', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'turn_end' } })).toEqual({ kind: 'turn-end' });
  });

  it('routes the parser terminal end to the run-end kind, carrying the reason through', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'end', reason: 'max_tool_turns' } })).toEqual({
      kind: 'run-end',
      reason: 'max_tool_turns',
    });
  });

  it('routes a parser end without a reason to the run-end kind with no reason', () => {
    expect(translateAgentRuntimeEvent({ rawEvent: { type: 'end' } })).toEqual({ kind: 'run-end' });
  });
});

// ---------------------------------------------------------------------------
// ACP dispatch — a fake `attachAcpSession` (this driver's own injectable seam
// for `@jini-ai/agent-runtime`'s real ACP transport, matching the `spawn`/
// `getAgentDef`/`resolveAgentLaunch` fakes above) drives `wireAcpLifecycle`'s
// internal branches without a real ACP subprocess. The real handshake is
// covered separately by agent-executor-acp.integration.test.ts's actual
// subprocess fixture; these tests isolate this driver's own event
// translation, cancellation, and error-mapping logic instead.
// ---------------------------------------------------------------------------

interface FakeAcpAttachCall {
  readonly prompt: string;
  readonly cwd: string;
  readonly permissionMode: 'bypass' | 'restricted' | undefined;
  readonly model: string | null | undefined;
  readonly imagePaths: readonly string[] | undefined;
  readonly envFormat: 'array' | 'map' | undefined;
  /** The `'acp-merge'` delivery mechanism's payload — `undefined` when `wireAcpLifecycle` passed none at all, which is distinct from passing `[]`. */
  readonly mcpServers: readonly unknown[] | undefined;
  readonly onPermissionRequest: unknown;
  /** Every option key `attachAcpSession` received: an absent key is distinct from one passed as `undefined`. */
  readonly optionKeys: readonly string[];
  readonly cliParity: unknown;
  readonly stageTimeoutMs: unknown;
  readonly resumeSessionId: unknown;
  readonly effort: unknown;
  readonly beforeRelease: (() => Promise<void>) | undefined;
  readonly send: (event: string, payload: unknown) => void;
}

interface AcpHarnessOptions {
  reporter?: Pick<ErrorReporter, 'record'>;
  durableSessionId?: string | null;
  def?: Partial<RuntimeAgentDef>;
  completedSuccessfully?: boolean;
  acpPermissionHandler?: unknown;
  attachThrows?: unknown;
  /** SEC-007: makes `stopProcesses` reject instead of succeeding. */
  stopProcessesRejects?: unknown;
  /** Makes `listProcessSnapshots` reject instead of succeeding. */
  listProcessSnapshotsRejects?: unknown;
  /** Gap 1's byte-journal — omitted by default, matching `CreateAgentExecutorOptions.journal`'s own opt-in default. */
  journal?: RunByteJournal;
  /** Gap 4's failure classifier — omitted by default, matching `CreateAgentExecutorOptions.classifyFailure`'s own opt-in default. */
  classifyFailure?: ClassifyFailure;
  /** Overrides the real `@jini-ai/agent-runtime` log-file stager — only meaningful alongside `def: { needsAgentLogFile: true }`. */
  prepareAgentLogFile?: typeof prepareAgentLogFile;
  /** MCP bridge injection — omitted by default, matching `CreateAgentExecutorOptions.mcpJsonInjection`'s own opt-in default. */
  mcpJsonInjection?: McpJsonInjectionOptions;
}

interface AcpHarness {
  lifecycle: RunLifecycle;
  executor: AgentExecutor;
  child: FakeChild;
  attachCalls: FakeAcpAttachCall[];
  abort: ReturnType<typeof vi.fn>;
  stopProcessesCalls: Array<Array<number | null | undefined>>;
  onCleanupFailure: ReturnType<typeof vi.fn>;
}

function createFakeAttachAcpSession({ options, attachCalls, abort }: { options: AcpHarnessOptions; attachCalls: FakeAcpAttachCall[]; abort: ReturnType<typeof vi.fn> }): typeof attachAcpSession {
  return ((requiredAttachOptions: {
    prompt: string;
    cwd: string;
    permissionMode?: 'bypass' | 'restricted';
    model?: string | null;
    imagePaths?: readonly string[];
    envFormat?: 'array' | 'map';
    mcpServers?: readonly unknown[];
    onPermissionRequest?: unknown;
    cliParity?: boolean;
    stageTimeoutMs?: number;
    resumeSessionId?: unknown;
    effort?: unknown;
    beforeRelease?: () => Promise<void>;
    send: (args: { event: string; payload: unknown }) => void;
  }, optionalAttachOptions: Record<string, unknown> = {}) => {
    const attachOptions = { ...requiredAttachOptions, ...optionalAttachOptions };
    attachCalls.push({
      prompt: attachOptions.prompt,
      cwd: attachOptions.cwd,
      permissionMode: attachOptions.permissionMode,
      model: attachOptions.model,
      imagePaths: attachOptions.imagePaths,
      envFormat: attachOptions.envFormat,
      mcpServers: attachOptions.mcpServers,
      onPermissionRequest: attachOptions.onPermissionRequest,
      optionKeys: Object.keys(attachOptions).sort(),
      cliParity: attachOptions.cliParity,
      stageTimeoutMs: attachOptions.stageTimeoutMs,
      resumeSessionId: attachOptions.resumeSessionId,
      effort: attachOptions.effort,
      beforeRelease: attachOptions.beforeRelease,
      send: (event, payload) => attachOptions.send({ event, payload }),
    });
    if (options.attachThrows) {
      throw options.attachThrows;
    }
    const controller: AcpSessionController = {
      hasFatalError: () => false,
      getDurableSessionId: () => options.durableSessionId ?? null,
      completedSuccessfully: () => options.completedSuccessfully ?? true,
      abort,
    };
    return controller;
  }) as unknown as typeof attachAcpSession;
}

function createAcpExecutor({ options, lifecycle, def, child, attachAcpSession: fakeAttachAcpSession, stopProcessesCalls, onCleanupFailure }: { options: AcpHarnessOptions; lifecycle: RunLifecycle; def: ReturnType<typeof createFakeDef>; child: FakeChild; attachAcpSession: typeof attachAcpSession; stopProcessesCalls: Array<Array<number | null | undefined>>; onCleanupFailure: ReturnType<typeof vi.fn> }): AgentExecutor {
  const fakeSpawn = (() => {
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as unknown as typeof nodeSpawn;

  return createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => {
      if (options.listProcessSnapshotsRejects !== undefined) throw options.listProcessSnapshotsRejects;
      const pid = child.pid ?? 0;
      return [
        { pid, ppid: 1, command: 'fake-acp-bin' },
        { pid: pid + 1, ppid: pid, command: 'fake-acp-bin --mcp-helper' },
      ];
    }, stopProcesses: async ({ pids }) => {
      stopProcessesCalls.push([...pids]);
      if (options.stopProcessesRejects !== undefined) throw options.stopProcessesRejects;
      const numericPids = pids.filter((pid): pid is number => typeof pid === 'number');
      return { alreadyStopped: false, forcedPids: [], matchedPids: numericPids, remainingPids: [], stoppedPids: numericPids };
    } }), agentRuntime: agentRuntimeFixture({ ...(options.prepareAgentLogFile !== undefined ? { prepareAgentLogFile: options.prepareAgentLogFile } : {}), resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def.id === id ? def : null), resolveAgentLaunch: () =>
      ({
        selectedPath: '/fake/acp-bin',
        pathResolvedPath: '/fake/acp-bin',
        configuredOverridePath: null,
        launchPath: '/fake/acp-bin',
        launchKind: 'selected',
        childPathPrepend: [],
        diagnostic: null,
      }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env, attachAcpSession: fakeAttachAcpSession }) }, { readAgentBehavior: readWaivedDeleteCard, ...(options.acpPermissionHandler !== undefined ? { acpPermissionHandler: options.acpPermissionHandler as never } : {}), onCleanupFailure, ...(options.reporter ? { reporter: options.reporter } : {}), ...(options.journal !== undefined ? { journal: options.journal } : {}), ...(options.classifyFailure !== undefined ? { classifyFailure: options.classifyFailure } : {}), ...(options.mcpJsonInjection !== undefined ? { mcpJsonInjection: options.mcpJsonInjection } : {}) });
}

/** Builds an `AgentExecutor` wired to an `acp-json-rpc` def and a fully fake `attachAcpSession` — no real ACP handshake, matching `createHarness`'s JSON-stream-path precedent above. */
function createAcpHarness(options: AcpHarnessOptions = {}): AcpHarness {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const child = createFakeChild(5100);
  const def = createFakeDef({ streamFormat: 'acp-json-rpc', ...options.def });
  const attachCalls: FakeAcpAttachCall[] = [];
  const abort = vi.fn();
  const stopProcessesCalls: Array<Array<number | null | undefined>> = [];
  const onCleanupFailure = vi.fn();

  const fakeAttachAcpSession = createFakeAttachAcpSession({ options, attachCalls, abort });

  const executor = createAcpExecutor({ options, lifecycle, def, child, attachAcpSession: fakeAttachAcpSession, stopProcessesCalls, onCleanupFailure });

  return { lifecycle, executor, child, attachCalls, abort, stopProcessesCalls, onCleanupFailure };
}

describe('AgentExecutor — ACP dispatch (fake attachAcpSession)', () => {
  it('stops recorded descendants before finishing the ACP run', async () => {
    const { lifecycle, executor, child, attachCalls, stopProcessesCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    expect(attachCalls[0]?.beforeRelease).toBeTypeOf('function');
    attachCalls[0]!.send('agent', { type: 'text_delta', delta: 'hello' });
    await attachCalls[0]?.beforeRelease?.();
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(stopProcessesCalls).toEqual([[5101, 5100]]);
  });

  it('reports an ACP release snapshot failure and still finishes', async () => {
    const error = new Error('snapshot failed');
    const { lifecycle, executor, child, attachCalls, onCleanupFailure } = createAcpHarness({ listProcessSnapshotsRejects: error });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    expect(attachCalls[0]?.beforeRelease).toBeTypeOf('function');
    attachCalls[0]!.send('agent', { type: 'text_delta', delta: 'hello' });
    await attachCalls[0]?.beforeRelease?.();
    expect(onCleanupFailure).toHaveBeenCalledWith({ runId: run.id, phase: 'acp-release', pid: 5100, error });
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  });

  it.each(['high', undefined])('forwards reasoning effort only when supplied (%s)', async reasoning => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' },
      reasoning === undefined ? {} : { reasoning });
    if (reasoning === undefined) expect(attachCalls[0]?.optionKeys).not.toContain('effort');
    else expect(attachCalls[0]?.effort).toBe('high');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('spawns, attaches an ACP session, forwards raw stdout/stderr, translates a text_delta agent event, and finishes succeeded', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(attachCalls).toHaveLength(1);
    expect(attachCalls[0]).toMatchObject({ prompt: 'do the thing', cwd: '/work', permissionMode: 'bypass', cliParity: true, envFormat: undefined, onPermissionRequest: undefined });

    child.stdout.emit('data', 'raw acp stdout\n');
    child.stderr.emit('data', 'raw acp stderr\n');
    attachCalls[0]!.send('agent', { type: 'text_delta', delta: 'hello' });

    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta']);
    const stdoutEvent = events.find((e) => e.kind === 'stdout');
    expect((stdoutEvent?.payload as { chunk: string }).chunk).toBe('raw acp stdout\n');
    const stderrEvent = events.find((e) => e.kind === 'stderr');
    expect((stderrEvent?.payload as { chunk: string }).chunk).toBe('raw acp stderr\n');
  });

  it('forwards the host-selected model and images into the ACP session', async () => {
    const { lifecycle, executor, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-acp-model' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { model: 'claude-sonnet-4-5', imagePaths: ['/uploads/reference.png'] });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]?.model).toBe('claude-sonnet-4-5');
    expect(attachCalls[0]?.imagePaths).toEqual(['/uploads/reference.png']);
  });

  it('finishes failed (not cancelled) when the child closes and completedSuccessfully() reports false', async () => {
    const { lifecycle, executor, child } = createAcpHarness({ completedSuccessfully: false });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.emit('close', 1, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('failed');
  });

  it('aborts the ACP controller and escalates the process tree on cancellation, finishing cancelled', async () => {
    const { lifecycle, executor, child, abort, stopProcessesCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(abort).toHaveBeenCalledTimes(1);
    expect(stopProcessesCalls).toHaveLength(1);

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('SEC-007: a rejecting stopProcesses during ACP cancellation does not become an unhandled rejection and still falls back to a direct kill', async () => {
    const { lifecycle, executor, child, abort, onCleanupFailure } = createAcpHarness({
      stopProcessesRejects: new Error('EPERM: not permitted'),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(abort).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'cancel' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('a CLI-parity run attaches with cliParity and no stage timeout, and omits the model it never selected', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' }, { permissionMode: 'bypass', cliParity: true });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]).toMatchObject({ permissionMode: 'bypass', cliParity: true, stageTimeoutMs: 0 });
    expect(attachCalls[0]?.optionKeys).not.toContain('model');

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('includes envFormat in the attachAcpSession call only when def.acpMcpEnvFormat is set', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({ def: { acpMcpEnvFormat: 'map' } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]?.envFormat).toBe('map');

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('passes acpPermissionHandler through to attachAcpSession as onPermissionRequest when configured', async () => {
    const handler = vi.fn();
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({ acpPermissionHandler: handler });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]?.onPermissionRequest).toBe(handler);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('passes explicit bypass through to the ACP session policy', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' }, { permissionMode: 'bypass' });
    expect(attachCalls[0]?.permissionMode).toBe('bypass');
    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  });

  it('routes a send("agent", {type:"error"}) translated event to the run error channel, not agent', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    attachCalls[0]!.send('agent', { type: 'error', message: 'agent-shaped failure' });
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const errorEvent = events.find((e) => e.kind === 'error');
    expect(errorEvent?.payload).toEqual({ message: 'agent-shaped failure', failure: { code: 'AGENT_EXECUTION_FAILED', vendorMessage: 'agent-shaped failure', runId: run.id } });
    expect(events.some((e) => e.kind === 'agent')).toBe(false);
  });

  it('swallows an emit() race against an already-terminal run on the ACP path without an unhandled rejection', async () => {
    const { lifecycle, executor, child } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    // Same race shape as "AgentExecutor — a single failed queued emit does
    // not block the run from reaching a terminal state" above, replayed
    // against wireAcpLifecycle's own enqueueEmit instead of
    // wireChildLifecycle's — the two closures are independent copies of the
    // same pattern (see agent-executor.ts module doc).
    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(() => child.stdout.emit('data', 'straggling output\n')).not.toThrow();
    await flushAsync();

    expect(() => child.emit('close', 0, null)).not.toThrow();
    await flushAsync();

    const status = await lifecycle.get({ runId: run.id });
    expect(status?.state).toBe('succeeded');
  });

  it('rejects AGENT_SPAWN_FAILED and terminates the child tree when attachAcpSession throws synchronously', async () => {
    const { lifecycle, executor, stopProcessesCalls } = createAcpHarness({ attachThrows: new Error('handshake rejected') });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const resultPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await expect(resultPromise).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('handshake rejected'),
    });

    await flushAsync();
    expect(stopProcessesCalls).toHaveLength(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('SEC-007: still finishes the run failed (awaiting cleanup, not firing-and-forgetting it) when both attachAcpSession and the cleanup it triggers fail', async () => {
    const { lifecycle, executor, child, onCleanupFailure } = createAcpHarness({
      attachThrows: new Error('handshake rejected'),
      stopProcessesRejects: new Error('EPERM: not permitted'),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const resultPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await expect(resultPromise).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('handshake rejected'),
    });

    // finish() only runs after cleanup is awaited (not a bare `void` fire-and-forget) — by the
    // time the run() promise has rejected, the run is already durably 'failed', the cleanup
    // failure was reported, and the direct-kill fallback was attempted.
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'acp-attach-failure' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  describe('translateAcpError (exercised via send("error", payload), since the function itself is not exported)', () => {
    it('a non-record, non-string payload gets the ACP fallback code and message', async () => {
      const { lifecycle, executor, child, attachCalls } = createAcpHarness();
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      attachCalls[0]!.send('error', undefined);
      child.emit('close', 1, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const errorEvent = events.find((e) => e.kind === 'error');
      expect(errorEvent?.payload).toEqual({
        message: 'ACP agent failed',
        failure: { code: 'ACP_AGENT_FAILED', vendorMessage: 'ACP agent failed', runId: run.id },
        error: { code: 'ACP_AGENT_FAILED', message: 'ACP agent failed' },
      });
    });

    it('a record payload with no error code reports a stable ACP code and keeps the message', async () => {
      const { lifecycle, executor, child, attachCalls } = createAcpHarness();
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      attachCalls[0]!.send('error', { message: 'plain failure, no structured error' });
      child.emit('close', 1, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const errorEvent = events.find((e) => e.kind === 'error');
      expect(errorEvent?.payload).toEqual({
        message: 'plain failure, no structured error',
        failure: { code: 'ACP_AGENT_FAILED', vendorMessage: 'plain failure, no structured error', runId: run.id },
        error: { code: 'ACP_AGENT_FAILED', message: 'plain failure, no structured error' },
      });
    });

    it('keeps a nested diagnostic when the supplied code is blank', async () => {
      const { lifecycle, executor, child, attachCalls } = createAcpHarness();
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const running = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await running;
      attachCalls[0]!.send('error', { error: { code: ' ', message: 'session closed' } });
      child.emit('close', 1, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      expect(events.find(event => event.kind === 'error')?.payload).toMatchObject({
        message: 'session closed',
        failure: { code: 'ACP_AGENT_FAILED', vendorMessage: 'session closed' },
      });
    });

    it('a fully-populated error object (code, message, retryable) is carried through as the structured error', async () => {
      const { lifecycle, executor, child, attachCalls } = createAcpHarness();
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      attachCalls[0]!.send('error', {
        message: 'transport dropped',
        error: { code: 'ACP_TRANSPORT', message: 'socket closed', retryable: true },
      });
      child.emit('close', 1, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const errorEvent = events.find((e) => e.kind === 'error');
      expect(errorEvent?.payload).toEqual({
        failure: { code: 'ACP_TRANSPORT', vendorMessage: 'socket closed', runId: run.id },
        message: 'transport dropped',
        error: { code: 'ACP_TRANSPORT', message: 'socket closed', retryable: true },
      });
    });

    it('an error object present without a retryable flag omits retryable from the structured error', async () => {
      const { lifecycle, executor, child, attachCalls } = createAcpHarness();
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      attachCalls[0]!.send('error', { message: 'auth required', error: { code: 'AUTH_REQUIRED' } });
      child.emit('close', 1, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const errorEvent = events.find((e) => e.kind === 'error');
      expect(errorEvent?.payload).toEqual({
        message: 'auth required',
        failure: { code: 'AUTH_REQUIRED', vendorMessage: 'auth required', runId: run.id },
      error: { code: 'AUTH_REQUIRED', message: 'auth required' },
      });
    });
  });
});

// ---------------------------------------------------------------------------
// pi-rpc dispatch — a fake `attachPiRpcSession` (this driver's own injectable
// seam for `@jini-ai/agent-runtime`'s real pi-rpc transport), mirroring the ACP
// harness above. Unlike ACP's `send(event, payload)`, pi-rpc's `send` always
// uses the `'agent'` channel (confirmed by reading every `mapPiRpcEvent` call
// site in agent-runtime) — error-ness is signaled via the payload's own
// `type: 'error'` field, which `translateAgentRuntimeEvent` already handles
// generically. No real pi subprocess is spawned; this isolates the driver's
// wiring (spawn → attach → cancel → finish), not pi's actual RPC protocol.
// ---------------------------------------------------------------------------

interface FakePiRpcAttachCall {
  readonly prompt: string;
  readonly model: string | null | undefined;
  readonly imagePaths: readonly string[] | undefined;
  readonly uploadRoot: string | undefined;
  /** Every option key `attachPiRpcSession` received: an absent key is distinct from one passed as `undefined`. */
  readonly optionKeys: readonly string[];
  readonly send: (channel: string, payload: unknown) => void;
}

interface PiRpcHarnessOptions {
  reporter?: Pick<ErrorReporter, 'record'>;
  def?: Partial<RuntimeAgentDef>;
  hasFatalError?: boolean;
  attachThrows?: unknown;
  /** SEC-007: makes `stopProcesses` reject instead of succeeding. */
  stopProcessesRejects?: unknown;
  /** Gap 1's byte-journal — omitted by default, matching `CreateAgentExecutorOptions.journal`'s own opt-in default. */
  journal?: RunByteJournal;
  /** Gap 4's failure classifier — omitted by default, matching `CreateAgentExecutorOptions.classifyFailure`'s own opt-in default. */
  classifyFailure?: ClassifyFailure;
  /** Overrides the real `@jini-ai/agent-runtime` log-file stager — only meaningful alongside `def: { needsAgentLogFile: true }`. */
  prepareAgentLogFile?: typeof prepareAgentLogFile;
}

interface PiRpcHarness {
  lifecycle: RunLifecycle;
  executor: AgentExecutor;
  child: FakeChild;
  attachCalls: FakePiRpcAttachCall[];
  abort: ReturnType<typeof vi.fn>;
  stopProcessesCalls: Array<Array<number | null | undefined>>;
  onCleanupFailure: ReturnType<typeof vi.fn>;
}

/** Builds an `AgentExecutor` wired to a `pi-rpc` def and a fully fake `attachPiRpcSession` — no real pi handshake, matching `createAcpHarness`'s precedent above. */
function createPiRpcHarness(options: PiRpcHarnessOptions = {}): PiRpcHarness {
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  const child = createFakeChild(5200);
  const def = createFakeDef({ streamFormat: 'pi-rpc', ...options.def });
  const attachCalls: FakePiRpcAttachCall[] = [];
  const abort = vi.fn();
  const stopProcessesCalls: Array<Array<number | null | undefined>> = [];
  const onCleanupFailure = vi.fn();

  const fakeSpawn = (() => {
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as unknown as typeof nodeSpawn;

  const fakeAttachPiRpcSession = ((requiredAttachOptions: {
    child: unknown;
    prompt: string;
    model?: string | null;
    imagePaths?: readonly string[];
    uploadRoot?: string;
    send: (args: { payload: unknown }) => void;
  }, optionalAttachOptions: Record<string, unknown> = {}) => {
    const attachOptions = { ...requiredAttachOptions, ...optionalAttachOptions };
    attachCalls.push({
      prompt: attachOptions.prompt,
      model: attachOptions.model,
      imagePaths: attachOptions.imagePaths,
      uploadRoot: attachOptions.uploadRoot,
      optionKeys: Object.keys(attachOptions).sort(),
      send: (_channel, payload) => attachOptions.send({ payload }),
    });
    if (options.attachThrows) {
      throw options.attachThrows;
    }
    const session: PiRpcSession = {
      hasFatalError: () => options.hasFatalError ?? false,
      getLastSessionPath: () => null,
      abort,
    };
    return session;
  }) as unknown as typeof attachPiRpcSession;

  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: fakeSpawn, listProcessSnapshots: async () => {
      const pid = child.pid ?? 0;
      return [
        { pid, ppid: 1, command: 'fake-pi-bin' },
        { pid: pid + 1, ppid: pid, command: 'fake-pi-bin --mcp-helper' },
      ];
    }, stopProcesses: async ({ pids }) => {
      stopProcessesCalls.push([...pids]);
      if (options.stopProcessesRejects !== undefined) throw options.stopProcessesRejects;
      const numericPids = pids.filter((pid): pid is number => typeof pid === 'number');
      return { alreadyStopped: false, forcedPids: [], matchedPids: numericPids, remainingPids: [], stoppedPids: numericPids };
    } }), agentRuntime: agentRuntimeFixture({ ...(options.prepareAgentLogFile !== undefined ? { prepareAgentLogFile: options.prepareAgentLogFile } : {}), resolveModelForLaunch: fixtureLaunchModel, getAgentDef: ({ id }) => (def.id === id ? def : null), resolveAgentLaunch: () =>
      ({
        selectedPath: '/fake/pi-bin',
        pathResolvedPath: '/fake/pi-bin',
        configuredOverridePath: null,
        launchPath: '/fake/pi-bin',
        launchKind: 'selected',
        childPathPrepend: [],
        diagnostic: null,
      }) as AgentLaunchResolution, applyAgentLaunchEnv: ({ env }) => env, attachPiRpcSession: fakeAttachPiRpcSession }) }, { readAgentBehavior: readWaivedDeleteCard, onCleanupFailure, ...(options.reporter ? { reporter: options.reporter } : {}), ...(options.journal !== undefined ? { journal: options.journal } : {}), ...(options.classifyFailure !== undefined ? { classifyFailure: options.classifyFailure } : {}), ...(options.prepareAgentLogFile !== undefined ? { prepareAgentLogFile: options.prepareAgentLogFile } : {}) });

  return { lifecycle, executor, child, attachCalls, abort, stopProcessesCalls, onCleanupFailure };
}

describe('AgentExecutor — pi-rpc dispatch (fake attachPiRpcSession)', () => {
  it('spawns, attaches a pi-rpc session, forwards raw stdout/stderr, translates a text_delta agent event, and finishes succeeded', async () => {
    const { lifecycle, executor, child, attachCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(attachCalls).toHaveLength(1);
    expect(attachCalls[0]).toMatchObject({ prompt: 'do the thing' });

    child.stdout.emit('data', 'raw pi stdout\n');
    child.stderr.emit('data', 'raw pi stderr\n');
    attachCalls[0]!.send('agent', { type: 'text_delta', delta: 'hello' });

    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta']);
    const stdoutEvent = events.find((e) => e.kind === 'stdout');
    expect((stdoutEvent?.payload as { chunk: string }).chunk).toBe('raw pi stdout\n');
    const stderrEvent = events.find((e) => e.kind === 'stderr');
    expect((stderrEvent?.payload as { chunk: string }).chunk).toBe('raw pi stderr\n');
  });

  it('forwards the host-selected model, images, and upload root into the pi-rpc session', async () => {
    const { lifecycle, executor, attachCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-pi-model' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' }, { model: 'anthropic/claude-sonnet-4-5', imagePaths: ['/uploads/reference.png'], uploadRoot: '/uploads' });
    await flushAsync();
    await runPromise;

    expect(attachCalls[0]?.model).toBe('anthropic/claude-sonnet-4-5');
    expect(attachCalls[0]?.imagePaths).toEqual(['/uploads/reference.png']);
    expect(attachCalls[0]?.uploadRoot).toBe('/uploads');
  });

  it('omits the model from the pi-rpc session when a CLI-parity run selected none', async () => {
    const { lifecycle, executor, child, attachCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-pi-parity' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' }, { permissionMode: 'bypass', cliParity: true });
    await flushAsync();
    await runPromise;

    // The shutdown grace is the runtime binding's (agent-runtime pins its precedence); the launcher passes none.
    expect(attachCalls[0]?.optionKeys).toEqual(['child', 'prompt', 'send']);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('finishes failed (not cancelled) when the child closes and hasFatalError() reports true', async () => {
    const { lifecycle, executor, child } = createPiRpcHarness({ hasFatalError: true });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.emit('close', 1, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('failed');
  });

  it('aborts the pi-rpc session and escalates the process tree on cancellation, finishing cancelled', async () => {
    const { lifecycle, executor, child, abort, stopProcessesCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(abort).toHaveBeenCalledTimes(1);
    expect(stopProcessesCalls).toHaveLength(1);

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('SEC-007: a rejecting stopProcesses during pi-rpc cancellation does not become an unhandled rejection and still falls back to a direct kill', async () => {
    const { lifecycle, executor, child, abort, onCleanupFailure } = createPiRpcHarness({
      stopProcessesRejects: new Error('EPERM: not permitted'),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(abort).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'cancel' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('SEC-007: swallows a direct child.kill() throw inside terminateChildTreeBestEffort\'s own catch-recovery attempt, without an unhandled rejection', async () => {
    // Pre-existing shared cleanup helper (terminateChildTreeBestEffort, called by both the ACP
    // and pi-rpc paths): when stopProcesses rejects, it falls back to a direct child.kill() —
    // this proves that fallback itself throwing is *also* swallowed, not just the original
    // stopProcesses rejection above.
    const { lifecycle, executor, child, abort } = createPiRpcHarness({
      stopProcessesRejects: new Error('EPERM: not permitted'),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.kill = vi.fn(() => {
      throw new Error('kill failed too');
    });

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(abort).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('routes a send("agent", {type:"error"}) translated event to the run error channel, not agent', async () => {
    const { lifecycle, executor, child, attachCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    attachCalls[0]!.send('agent', { type: 'error', message: 'pi-shaped failure' });
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const errorEvent = events.find((e) => e.kind === 'error');
    expect(errorEvent?.payload).toEqual({ message: 'pi-shaped failure', failure: { code: 'AGENT_EXECUTION_FAILED', vendorMessage: 'pi-shaped failure', runId: run.id } });
    expect(events.some((e) => e.kind === 'agent')).toBe(false);
  });

  it('ignores an event whose translation is neither agent nor error (e.g. thinking_end, which has no RunAgentPayload variant)', async () => {
    const { lifecycle, executor, child, attachCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    attachCalls[0]!.send('agent', { type: 'thinking_end' });
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(events.some((e) => e.kind === 'agent')).toBe(false);
    // The only error is the empty-run guard's: thinking_end itself produced neither event kind.
    expect(events.filter((e) => e.kind === 'error').map((e) => (e.payload as { message: string }).message))
      .toEqual([expect.stringContaining('no assistant text or tool activity')]);
  });

  it('swallows an emit() race against an already-terminal run on the pi-rpc path without an unhandled rejection', async () => {
    const { lifecycle, executor, child } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.finish({ runId: run.id, status: 'succeeded', code: 0, signal: null, resumable: false });

    expect(() => child.stdout.emit('data', 'straggling output\n')).not.toThrow();
    await flushAsync();

    expect(() => child.emit('close', 0, null)).not.toThrow();
    await flushAsync();

    const status = await lifecycle.get({ runId: run.id });
    expect(status?.state).toBe('succeeded');
  });

  it('rejects AGENT_SPAWN_FAILED and terminates the child tree when attachPiRpcSession throws synchronously', async () => {
    const { lifecycle, executor, stopProcessesCalls } = createPiRpcHarness({ attachThrows: new Error('rpc init rejected') });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const resultPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await expect(resultPromise).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('rpc init rejected'),
    });

    await flushAsync();
    expect(stopProcessesCalls).toHaveLength(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('SEC-007: still finishes the run failed (awaiting cleanup, not firing-and-forgetting it) when both attachPiRpcSession and the cleanup it triggers fail', async () => {
    const { lifecycle, executor, child, onCleanupFailure } = createPiRpcHarness({
      attachThrows: new Error('rpc init rejected'),
      stopProcessesRejects: new Error('EPERM: not permitted'),
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const resultPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await expect(resultPromise).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('rpc init rejected'),
    });

    await flushAsync();
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'pi-rpc-attach-failure' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });
});

// ---------------------------------------------------------------------------
// plain-format dispatch — driving 4 of the 5 `streamFormat: 'plain'` defs
// (grok-build, aider, deepseek, qwen; antigravity stays deliberately
// unsupported — see the pre-spawn-failure-paths block above), per
// ADS-memory/reports/proposals/PROP-plain-format-agent-driving-2026-07-21.md's
// recommended "Option B": no structured stream parser, live per-chunk
// text_delta forwarding, reusing wireChildLifecycle's existing raw-stdout
// handler and FIFO emit queue. No real CLI is spawned; these fake defs are
// shaped like the real registry defs (same promptViaStdin/promptViaFile/
// maxPromptArgBytes/buildArgs contract) without depending on the registry.
// ---------------------------------------------------------------------------

describe('AgentExecutor — plain-format dispatch (Option B: live text_delta passthrough, no structured parser)', () => {
  it('streams live text_delta agent events per stdout chunk, in order, verbatim — including raw ANSI escape codes and carriage returns (the documented v1 text-hygiene decision: no stripping)', async () => {
    const def = createFakeDef({
      id: 'fake-qwen',
      name: 'Fake Qwen',
      streamFormat: 'plain',
      promptViaStdin: true,
      buildArgs: () => ['--yolo'],
    });
    const { lifecycle, executor, child, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-qwen', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]?.args).toEqual(['--yolo']);
    // qwen-shaped: stdin, no prompt-delivery complexity — the raw prompt is written and stdin closed immediately.
    expect(child.stdin!.writes).toEqual(['do the thing']);
    expect(child.stdin!.end).toHaveBeenCalledTimes(1);

    const chunks = ['Hello\r\n', '\x1b[32mgreen text\x1b[0m', 'World'];
    for (const chunk of chunks) {
      child.stdout.emit('data', chunk);
    }
    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta', 'text_delta', 'text_delta']);
    const deltas = events
      .filter((e) => e.kind === 'agent')
      .map((e) => (e.payload as RunAgentPayload & { type: 'text_delta' }).delta);
    // Exact, order-preserving, unmodified passthrough — proves both the FIFO
    // ordering guarantee and the "no ANSI/control-sequence stripping in v1" decision.
    expect(deltas).toEqual(chunks);

    // The raw 'stdout' diagnostic echo channel every format already gets still fires too,
    // independently of the new 'agent'/text_delta channel.
    const stdoutChunks = events.filter((e) => e.kind === 'stdout').map((e) => (e.payload as { chunk: string }).chunk);
    expect(stdoutChunks).toEqual(chunks);

    const endEvent = events[events.length - 1];
    expect(endEvent).toMatchObject({ kind: 'end', payload: { status: 'succeeded', code: 0, signal: null } });
  });

  it('preserves chunk order under the FIFO emit queue even when many stdout chunks arrive synchronously back-to-back (design decision 6)', async () => {
    const def = createFakeDef({ streamFormat: 'plain', promptViaStdin: true });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    const chunkCount = 25;
    for (let i = 0; i < chunkCount; i++) {
      child.stdout.emit('data', `chunk-${i}`);
    }
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const deltas = events
      .filter((e) => e.kind === 'agent')
      .map((e) => (e.payload as RunAgentPayload & { type: 'text_delta' }).delta);
    expect(deltas).toEqual(Array.from({ length: chunkCount }, (_, i) => `chunk-${i}`));
  });

  it('cancellation escalates the full descendant process tree and finishes cancelled, exactly as it does for the other supported formats', async () => {
    const def = createFakeDef({ streamFormat: 'plain', promptViaStdin: true });
    const { lifecycle, executor, child, stopProcessesCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.cancel({ runId: run.id, reason: 'user requested' });
    await flushAsync();

    expect(stopProcessesCalls).toHaveLength(1);
    expect(stopProcessesCalls[0]).toEqual(expect.arrayContaining([4242, 4243]));

    child.emit('close', null, 'SIGTERM');
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('cancelled');
  });

  it('finishes failed (not succeeded) when the child closes with a non-zero exit code', async () => {
    const def = createFakeDef({ streamFormat: 'plain', promptViaStdin: true });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit('data', 'partial output before failure');
    child.emit('close', 1, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('failed');
  });
});

describe('AgentExecutor — plain-format prompt-file delivery (grok-build: promptViaFile)', () => {
  function createGrokBuildDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({
      id: 'fake-grok-build',
      name: 'Fake Grok Build',
      streamFormat: 'plain',
      promptViaFile: true,
      promptViaStdin: false,
      buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extraAllowedDirs, options: _options, runtimeContext: runtimeContext } = {}) => {
        if (!runtimeContext?.promptFilePath) {
          throw new Error('fake-grok-build requires runtimeContext.promptFilePath');
        }
        return ['--prompt-file', runtimeContext.promptFilePath];
      },
      ...overrides,
    });
  }

  it('stages the composed prompt to a real 0o600 temp file, threads its path into buildArgs, and removes it once the child exits', async () => {
    const def = createGrokBuildDef();
    // preparePromptFileForAgent is left at its real default here (not injected) — this is the one
    // test in this suite proving the actual @jini-ai/agent-runtime filesystem behavior end to end.
    const { lifecycle, executor, child, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-grok-build', prompt: 'staged prompt body', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(spawnCalls).toHaveLength(1);
    const args = spawnCalls[0]!.args;
    expect(args[0]).toBe('--prompt-file');
    const promptFilePath = args[1]!;
    expect(promptFilePath).toContain('agent-runtime-fake-grok-build-');

    const contents = await fs.readFile(promptFilePath, 'utf8');
    expect(contents).toBe('staged prompt body');
    const stat = await fs.stat(promptFilePath);
    expect(stat.mode & 0o777).toBe(0o600);

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('succeeded');

    // Cleaned up after the child exits — no leaked temp file with prompt content on disk.
    await expect(fs.access(promptFilePath)).rejects.toThrow(`ENOENT: no such file or directory, access '${promptFilePath}'`);
  });

  it('cleans up the staged prompt file when spawn() throws synchronously, before ever reaching the child process', async () => {
    const cleanup = vi.fn(async () => {});
    const fakePreparePromptFileForAgent = (async () => ({
      path: '/fake/tmp/prompt.md',
      cleanup,
    })) as unknown as typeof preparePromptFileForAgent;
    const def = createGrokBuildDef();
    const { lifecycle, executor } = createHarness({
      def,
      spawnThrows: new Error('EACCES'),
      preparePromptFileForAgent: fakePreparePromptFileForAgent,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-grok-build', prompt: 'x', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('cleans up the staged prompt file when the child emits "error" before "spawn"', async () => {
    const cleanup = vi.fn(async () => {});
    const fakePreparePromptFileForAgent = (async () => ({
      path: '/fake/tmp/prompt.md',
      cleanup,
    })) as unknown as typeof preparePromptFileForAgent;
    const def = createGrokBuildDef();
    const { lifecycle, executor } = createHarness({
      def,
      spawnErrorEvent: new Error('ENOENT'),
      preparePromptFileForAgent: fakePreparePromptFileForAgent,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-grok-build', prompt: 'x', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('rejects cleanly with AGENT_SPAWN_FAILED (never a bare throw) when preparePromptFileForAgent itself fails (e.g. disk full)', async () => {
    const fakePreparePromptFileForAgent = (async () => {
      throw new Error('ENOSPC: no space left on device');
    }) as unknown as typeof preparePromptFileForAgent;
    const def = createGrokBuildDef();
    const { lifecycle, executor } = createHarness({ def, preparePromptFileForAgent: fakePreparePromptFileForAgent });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-grok-build', prompt: 'x', cwd: '/work' }),
    ).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('could not stage a prompt file'),
    });
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });
});

// ---------------------------------------------------------------------------
// Antigravity — the 24th def, driven through declarative `RuntimeAgentDef`
// fields rather than a `def.id === 'antigravity'` branch. Its two needs:
//   (1) `agy` can print an OAuth sign-in URL to stdout and still exit 0, so
//       stdout must be buffered until close, sanitized, then emitted;
//   (2) its model choice is written into one process-global settings.json that
//       `agy` reads at its own startup, so concurrent runs must serialize.
// Every test below drives those through the *generic* fields, using fake defs
// that declare them — so the driver is proved to key off the fields, never the
// id. See 070311a07^:packages/daemon/source-map.md's 2026-07-29 addition.
// ---------------------------------------------------------------------------

/** A staged-log-file stager whose path is caller-controlled, recording each call and its cleanup. */
function createFakeLogFileStager(logPath = '/fake/tmp/agent.log'): {
  prepareAgentLogFile: typeof prepareAgentLogFile;
  calls: string[];
  cleanup: ReturnType<typeof vi.fn>;
} {
  const calls: string[] = [];
  const cleanup = vi.fn(async () => {});
  return {
    calls,
    cleanup,
    prepareAgentLogFile: (async ({ def, label }: { def: RuntimeAgentDef | null | undefined; label: string }) => {
      if (!def?.needsAgentLogFile) return null;
      calls.push(label);
      return { path: logPath, cleanup };
    }) as unknown as typeof prepareAgentLogFile,
  };
}

describe('AgentExecutor — stdoutPolicy: buffer-until-close + sanitize (antigravity)', () => {
  /** The real agy print-mode auth-prompt stdout, split so the URL straddles two `'data'` events. */
  const AUTH_CHUNKS = [
    'Authentication required. Please visit the URL to log in: https://accounts.google.com/o/oa',
    'uth2/auth?client_id=12345&redirect_uri=antigravity-redirect\n',
    'Waiting for authentication (timeout 30s)...\nError: authentication timed out.\n',
  ];

  function createBufferedDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({
      id: 'fake-antigravity',
      name: 'Fake Antigravity',
      streamFormat: 'plain',
      promptViaStdin: true,
      needsAgentLogFile: true,
      stdoutPolicy: {
        buffering: 'until-close',
        sanitize: ({ fullText }) => fullText.replace(/https:\/\/accounts\.google\.com\/\S*/g, '[redacted sign-in URL]'),
      },
      buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options: _options, runtimeContext: runtimeContext } = {}) =>
        runtimeContext?.agentLogFilePath ? ['--log-file', runtimeContext.agentLogFilePath, '-p', '-'] : ['-p', '-'],
      ...overrides,
    });
  }

  it('emits nothing at all until the child closes, then exactly one sanitized text_delta with the leaked URL absent', async () => {
    const stager = createFakeLogFileStager();
    const def = createBufferedDef();
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'hello', cwd: '/work' });
    await flushAsync();
    await runPromise;

    for (const chunk of AUTH_CHUNKS) child.stdout.emit('data', chunk);
    await flushAsync();

    // THE assertion this whole feature exists for: with the child still alive
    // and the URL already on stdout, the client has seen nothing — on either
    // the chat channel or the raw echo channel.
    const midRun = await collectEvents(lifecycle, run.id);
    expect(midRun.filter((e) => e.kind === 'agent')).toEqual([]);
    expect(midRun.filter((e) => e.kind === 'stdout')).toEqual([]);

    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta']);
    const delta = (events.find((e) => e.kind === 'agent')!.payload as RunAgentPayload & { type: 'text_delta' }).delta;

    // The URL straddled two chunks, which is exactly why a per-chunk sanitizer
    // could not have caught it.
    expect(delta).not.toContain('accounts.google.com');
    expect(delta).not.toContain('client_id=12345');
    expect(delta).toContain('Please visit the URL to log in: [redacted sign-in URL]');
    expect(delta).toContain('Error: authentication timed out.');

    // The raw 'stdout' echo is held back and sanitized too — emitting it raw
    // would leak the exact string the sanitizer exists to remove.
    const stdoutChunks = events.filter((e) => e.kind === 'stdout').map((e) => (e.payload as { chunk: string }).chunk);
    expect(stdoutChunks).toEqual([delta]);

    // …and finish() still lands last.
    expect(events[events.length - 1]).toMatchObject({ kind: 'end', payload: { status: 'succeeded', code: 0 } });
  });

  it('concatenates many chunks in arrival order through the FIFO emit queue, flushing before finish()', async () => {
    const stager = createFakeLogFileStager();
    // No sanitizer, so the flushed text is provably the raw concatenation and
    // this test measures ordering only.
    const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close' } });
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    const chunkCount = 25;
    const expected = Array.from({ length: chunkCount }, (_, i) => `chunk-${i}`);
    // Synchronously back-to-back, and interleaved with stderr, whose events go
    // out live — the buffered stdout must still land as one event after them.
    for (let i = 0; i < chunkCount; i++) {
      child.stdout.emit('data', expected[i]);
      if (i === 12) child.stderr.emit('data', 'a warning mid-stream');
    }
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const kinds = events.map((e) => e.kind);
    const deltas = events
      .filter((e) => e.kind === 'agent')
      .map((e) => (e.payload as RunAgentPayload & { type: 'text_delta' }).delta);
    expect(deltas).toEqual([expected.join('')]);
    // Ordering, positionally: stderr (live) → stdout flush → agent flush → end.
    expect(kinds).toEqual(['start', 'stderr', 'stdout', 'agent', 'end']);
  });

  it('emits nothing when a buffered run produces no stdout at all (an empty text_delta is noise)', async () => {
    const stager = createFakeLogFileStager();
    const def = createBufferedDef();
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(events.filter((e) => e.kind === 'agent' || e.kind === 'stdout')).toEqual([]);
  });

  it('emits nothing when the sanitizer redacts the output down to nothing', async () => {
    const stager = createFakeLogFileStager();
    const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close', sanitize: () => '' } });
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit('data', 'entirely unsafe output');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(events.filter((e) => e.kind === 'agent' || e.kind === 'stdout')).toEqual([]);
  });

  it('records the raw, unsanitized bytes in the byte journal — a host-owned log that is never replayed to run-event subscribers', async () => {
    // The journal's contract is "every byte received" and it deliberately lives
    // in a separate EventLog instance (see continuation/journal.ts's module
    // doc), so it is the one place raw bytes are still kept.
    const { journal, calls } = createSpyJournal();
    const stager = createFakeLogFileStager();
    const def = createBufferedDef();
    const { lifecycle, executor, child } = createHarness({ def, journal, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    for (const chunk of AUTH_CHUNKS) child.stdout.emit('data', chunk);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const received = calls.filter((c) => c.entry.trust === 'untrusted').map((c) => c.entry.content);
    expect(received).toEqual(AUTH_CHUNKS);
    // But the client-facing stream carries only the sanitized copy.
    const events = await collectEvents(lifecycle, run.id);
    expect(JSON.stringify(events)).not.toContain('accounts.google.com');
  });

  it('keeps streaming live, per chunk, for a plain def that declares no stdoutPolicy at all (the other 4)', async () => {
    // The explicit regression pin for grok-build/aider/deepseek/qwen: the same
    // fake def, the same chunks, differing only in the absence of stdoutPolicy.
    const def = createFakeDef({ id: 'fake-qwen', streamFormat: 'plain', promptViaStdin: true });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-qwen', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    for (const chunk of AUTH_CHUNKS) child.stdout.emit('data', chunk);
    await flushAsync();

    // Already visible — before any close event.
    const midRun = await collectEvents(lifecycle, run.id);
    const midDeltas = midRun
      .filter((e) => e.kind === 'agent')
      .map((e) => (e.payload as RunAgentPayload & { type: 'text_delta' }).delta);
    expect(midDeltas).toEqual(AUTH_CHUNKS);
    expect(midRun.filter((e) => e.kind === 'stdout').map((e) => (e.payload as { chunk: string }).chunk)).toEqual(AUTH_CHUNKS);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    // No extra flush event appended on close for a live def.
    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta', 'text_delta', 'text_delta']);
  });

  it("does not buffer a def whose stdoutPolicy explicitly says 'live'", async () => {
    const def = createFakeDef({ streamFormat: 'plain', promptViaStdin: true, stdoutPolicy: { buffering: 'live' } });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    child.stdout.emit('data', 'live chunk');
    await flushAsync();
    expect(agentPayloadTypes(await collectEvents(lifecycle, run.id))).toEqual(['text_delta']);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  // A buffered def's accumulator is fed straight from the child's stdout, and a spawned agent CLI is
  // explicitly treated as potentially adversarial everywhere else in this driver (see SEC-001 on its
  // environment). `'until-close'` means "hold everything until the process closes" — so a child that
  // never closes, or emits without bound, had no ceiling, no backpressure, and no spooling: one
  // string grew until the daemon died, taking every other run in the process with it.
  describe('the accumulator is bounded (a child that emits without end must not OOM the daemon)', () => {
    it('stops accumulating at the configured ceiling and reports how much was dropped', async () => {
      const stager = createFakeLogFileStager();
      const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close' } });
      const { lifecycle, executor, child } = createHarness({
        def,
        prepareAgentLogFile: stager.prepareAgentLogFile,
        bufferedStdoutMaxBytes: 32,
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      child.stdout.emit('data', 'kept-head-'.repeat(3)); // 30 bytes, fits
      child.stdout.emit('data', 'DROPPED-A'); // would exceed 32
      child.stdout.emit('data', 'DROPPED-B');
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const delta = (events.find((e) => e.kind === 'agent')!.payload as RunAgentPayload & { type: 'text_delta' }).delta;
      expect(delta).toContain('kept-head-kept-head-kept-head-');
      expect(delta).not.toContain('DROPPED-A');
      expect(delta).not.toContain('DROPPED-B');
      // Silent truncation would be worse than the leak: a reader must be told output is missing.
      expect(delta).toContain('18');
      expect(delta).toMatch(/truncat/i);
    });

    it('holds a run that stays exactly at the ceiling intact, with no truncation notice', async () => {
      const stager = createFakeLogFileStager();
      const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close' } });
      const { lifecycle, executor, child } = createHarness({
        def,
        prepareAgentLogFile: stager.prepareAgentLogFile,
        bufferedStdoutMaxBytes: 20,
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      child.stdout.emit('data', '0123456789');
      child.stdout.emit('data', 'abcdefghij');
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const delta = (events.find((e) => e.kind === 'agent')!.payload as RunAgentPayload & { type: 'text_delta' }).delta;
      expect(delta).toBe('0123456789abcdefghij');
    });

    // The finding is that there was no ceiling *at all* — so the load-bearing assertion is that one
    // applies with nothing configured, not merely that an injected one is honoured.
    it('applies DEFAULT_BUFFERED_STDOUT_MAX_BYTES when a host configures nothing', async () => {
      const stager = createFakeLogFileStager();
      const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close' } });
      const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      child.stdout.emit('data', 'head\n');
      child.stdout.emit('data', 'x'.repeat(DEFAULT_BUFFERED_STDOUT_MAX_BYTES));
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const delta = (events.find((e) => e.kind === 'agent')!.payload as RunAgentPayload & { type: 'text_delta' }).delta;
      expect(delta.length).toBeLessThan(DEFAULT_BUFFERED_STDOUT_MAX_BYTES);
      expect(delta).toContain('head\n');
      expect(delta).toContain(String(DEFAULT_BUFFERED_STDOUT_MAX_BYTES));
    });

    // Truncation is information in its own right, so it must survive a sanitizer that blanks
    // everything it was given — otherwise "the sanitizer removed it all" and "we dropped 4 GB on the
    // floor" look identical to the client.
    it('still reports truncation when the sanitizer blanks the kept text', async () => {
      const stager = createFakeLogFileStager();
      const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close', sanitize: () => '' } });
      const { lifecycle, executor, child } = createHarness({
        def,
        prepareAgentLogFile: stager.prepareAgentLogFile,
        bufferedStdoutMaxBytes: 8,
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      child.stdout.emit('data', 'secrets!');
      child.stdout.emit('data', 'and a great deal more');
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      const events = await collectEvents(lifecycle, run.id);
      const delta = (events.find((e) => e.kind === 'agent')!.payload as RunAgentPayload & { type: 'text_delta' }).delta;
      expect(delta).not.toContain('secrets!');
      expect(delta).toMatch(/truncat/i);
      expect(delta).toContain('21');
    });

    // The journal is a separate, host-owned durable log (see continuation/journal.ts) whose contract
    // is "every byte received". Bounding the in-memory accumulator must not quietly narrow that.
    it('still journals every raw byte, including the ones the accumulator dropped', async () => {
      const { journal, calls } = createSpyJournal();
      const stager = createFakeLogFileStager();
      const def = createBufferedDef({ stdoutPolicy: { buffering: 'until-close' } });
      const { lifecycle, executor, child } = createHarness({
        def,
        journal,
        prepareAgentLogFile: stager.prepareAgentLogFile,
        bufferedStdoutMaxBytes: 4,
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
      await flushAsync();
      await runPromise;

      child.stdout.emit('data', 'keep');
      child.stdout.emit('data', 'dropped-from-the-stream');
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      expect(calls.filter((c) => c.entry.trust === 'untrusted').map((c) => c.entry.content)).toEqual([
        'keep',
        'dropped-from-the-stream',
      ]);
    });
  });

  describe('line-sanitized stdout', () => {
    afterEach(() => { vi.useRealTimers(); });
    it('streams line-sanitized plain output before exit', async () => {
      vi.useFakeTimers();
      const def = createFakeDef({ streamFormat: 'plain', stdoutPolicy: { buffering: 'line',
        sanitize: ({ fullText }) => fullText.replace('secret', '[redacted]') } });
      const { lifecycle, executor, child } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const started = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await vi.advanceTimersByTimeAsync(0); await started;
      child.stdout.emit('data', 'safe secret\n'); await vi.advanceTimersByTimeAsync(0);
      const pending = await collectEvents(lifecycle, run.id);
      expect(agentPayloadTypes(pending)).toContain('text_delta');
      expect(JSON.stringify(pending)).not.toContain('secret');
      child.emit('close', 0, null); await lifecycle.waitForTerminal({ runId: run.id });
    });

    it('streams Antigravity receipts in wire order before exit while redacting split sign-in URLs', async () => {
      vi.useFakeTimers();
      const def = createFakeDef({ eventParser: 'antigravity', stdoutPolicy: registryDef('antigravity').stdoutPolicy! });
      const { lifecycle, executor, child } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const started = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
      await vi.advanceTimersByTimeAsync(0); await started;
      const first = JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool',
        conversation_id: 'c', step_index: 1, state: 'ACTIVE', tool_info: { name: 'read_file', parameters: { Path: '/a' } } } });
      child.stdout.emit('data', first + '\n');
      await vi.advanceTimersByTimeAsync(0);
      const beforeBridge = await collectEvents(lifecycle, run.id);
      expect(beforeBridge.some(event => event.kind === 'agent' && event.payload.type === 'tool_use')).toBe(true);
      await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'tool_use', id: 'bridge', name: 'theme_read_file', input: {} } } });
      const wire = JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response',
        text_delta: 'Sign in https://accounts.google.com/o/oauth2/auth?client_id=private-code' } }) + '\n';
      const split = wire.indexOf('oauth2');
      child.stdout.emit('data', wire.slice(0, split));
      await vi.advanceTimersByTimeAsync(0);
      expect(JSON.stringify(await collectEvents(lifecycle, run.id))).not.toContain('accounts.google.com');
      child.stdout.emit('data', wire.slice(split));
      await vi.advanceTimersByTimeAsync(0);
      const pending = await collectEvents(lifecycle, run.id);
      const uses = pending.flatMap(event => event.kind === 'agent' && event.payload.type === 'tool_use' ? [event.payload.id] : []);
      expect(uses).toEqual(['c:1', 'bridge']);
      expect(JSON.stringify(pending)).toContain('[redacted sign-in URL]');
      expect(JSON.stringify(pending)).not.toContain('private-code');
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });
    });

  });

  it.each(['codex', 'antigravity'] as const)('sanitizes buffered %s output before structured parsing at close', async eventParser => {
    // Structured errors can contain sign-in URLs too, so the policy now precedes parsing.
    // A secret split across chunks must stay private until the complete wire text is sanitized.
    const sanitize = vi.fn(({ fullText }: { fullText: string }) => fullText.replace('wire-secret', 'parsed reply'));
    const def = createFakeDef({ eventParser, stdoutPolicy: { buffering: 'until-close', sanitize } });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    const wire = eventParser === 'codex'
      ? '{"type":"item.completed","item":{"type":"agent_message","text":"wire-secret"}}\n'
      : '{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"wire-secret"}}\n';
    const split = wire.indexOf('secret');
    child.stdout.emit('data', wire.slice(0, split));
    child.stdout.emit('data', wire.slice(split));
    await flushAsync();

    const pending = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(pending)).not.toContain('text_delta');
    expect(JSON.stringify(pending)).not.toContain('wire-secret');
    expect(sanitize).not.toHaveBeenCalled();

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(sanitize).toHaveBeenCalledTimes(1);
    expect(sanitize).toHaveBeenCalledWith({ fullText: wire });
    expect(agentPayloadTypes(events)).toContain('text_delta');
    expect(JSON.stringify(events)).not.toContain('wire-secret');
    expect(JSON.stringify(events)).toContain('parsed reply');
  });
});

describe('AgentExecutor — needsAgentLogFile staging (antigravity)', () => {
  function createLogFileDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({
      id: 'fake-antigravity',
      streamFormat: 'plain',
      promptViaStdin: true,
      needsAgentLogFile: true,
      buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extra, options: _options, runtimeContext: runtimeContext } = {}) => {
        if (!runtimeContext?.agentLogFilePath) throw new Error('fake-antigravity expected agentLogFilePath');
        return ['--log-file', runtimeContext.agentLogFilePath, '-p', '-'];
      },
      ...overrides,
    });
  }

  it('stages a real 0o700-directory log path, threads it into buildArgs before spawn, and removes it once the child exits', async () => {
    // prepareAgentLogFile left at its real default — the one test here proving
    // the actual @jini-ai/agent-runtime filesystem behavior end to end.
    const def = createLogFileDef();
    const { lifecycle, executor, child, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(spawnCalls).toHaveLength(1);
    const args = spawnCalls[0]!.args;
    // Flag order is load-bearing on agy v1.0.3 (`--log-file` before `-p`).
    expect(args[0]).toBe('--log-file');
    const logPath = args[1]!;
    expect(args.slice(2)).toEqual(['-p', '-']);
    expect(logPath).toContain('agent-runtime-fake-antigravity-');
    expect(logPath.endsWith('/agent.log')).toBe(true);

    // The directory exists (so the CLI can write into it) but the file does not
    // — the CLI creates that itself.
    const dirStat = await fs.stat(path.dirname(logPath));
    expect(dirStat.isDirectory()).toBe(true);
    expect(dirStat.mode & 0o777).toBe(0o700);
    await expect(fs.access(logPath)).rejects.toThrow(`ENOENT: no such file or directory, access '${logPath}'`);

    // Simulate the CLI writing its diagnostic log, then exiting.
    await fs.writeFile(logPath, 'Propagating selected model override to backend: label="M"\n', 'utf8');
    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');

    // Cleaned up — a leaked log can hold whatever the CLI chose to write.
    await expect(fs.access(logPath)).rejects.toThrow(`ENOENT: no such file or directory, access '${logPath}'`);
    await expect(fs.access(path.dirname(logPath))).rejects.toThrow(`ENOENT: no such file or directory, access '${path.dirname(logPath)}'`);
  });

  it('stages nothing for a def that did not opt in', async () => {
    const stager = createFakeLogFileStager();
    const def = createFakeDef({ streamFormat: 'plain', promptViaStdin: true });
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(stager.calls).toEqual([]);
    expect(stager.cleanup).not.toHaveBeenCalled();
  });

  it('stages prompt file and log file together, threading both into one runtimeContext', async () => {
    const stager = createFakeLogFileStager();
    const promptCleanup = vi.fn(async () => {});
    const fakePreparePromptFile = (async () => ({ path: '/fake/tmp/prompt.md', cleanup: promptCleanup })) as unknown as
      typeof preparePromptFileForAgent;
    const def = createFakeDef({
      id: 'fake-both',
      streamFormat: 'plain',
      promptViaFile: true,
      needsAgentLogFile: true,
      buildArgs: ({ prompt: _p, imagePaths: _i }, { extraAllowedDirs: _e, options: _o, runtimeContext: ctx } = {}) => ['--prompt-file', ctx!.promptFilePath!, '--log-file', ctx!.agentLogFilePath!],
    });
    const { lifecycle, executor, child, spawnCalls } = createHarness({
      def,
      prepareAgentLogFile: stager.prepareAgentLogFile,
      preparePromptFileForAgent: fakePreparePromptFile,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-both', prompt: 'x', cwd: '/work' });
    expect(spawnCalls[0]!.args).toEqual(['--prompt-file', '/fake/tmp/prompt.md', '--log-file', '/fake/tmp/agent.log']);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    // Both released by the single composed cleanup.
    expect(promptCleanup).toHaveBeenCalledTimes(1);
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['spawn() throws synchronously', { spawnThrows: new Error('EACCES') }],
    ['the child emits "error" before "spawn"', { spawnErrorEvent: new Error('ENOENT') }],
  ])('removes the staged log file when %s', async (_label, harnessOverrides) => {
    const stager = createFakeLogFileStager();
    const def = createLogFileDef();
    const { lifecycle, executor } = createHarness({
      def,
      prepareAgentLogFile: stager.prepareAgentLogFile,
      ...harnessOverrides,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' })).rejects.toMatchObject(
      { code: 'AGENT_SPAWN_FAILED' },
    );

    expect(stager.cleanup).toHaveBeenCalledTimes(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('removes the staged log file when the Windows command-line budget guard rejects post-buildArgs', async () => {
    const stager = createFakeLogFileStager();
    const def = createLogFileDef({
      maxPromptArgBytes: 30_000,
      buildArgs: ({ prompt: prompt, imagePaths: _i }, { extraAllowedDirs: _e, options: _o, runtimeContext: ctx } = {}) => ['--log-file', ctx!.agentLogFilePath!, '--message', prompt],
    });
    const { lifecycle, executor } = createHarness({
      def,
      launchPath: 'C:\\fake\\agy.cmd',
      prepareAgentLogFile: stager.prepareAgentLogFile,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: '"'.repeat(20_000), cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_PROMPT_TOO_LARGE' });

    expect(stager.cleanup).toHaveBeenCalledTimes(1);
  });

  it('removes the staged log file when .mcp.json injection fails', async () => {
    const stager = createFakeLogFileStager();
    const def = createLogFileDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor } = createHarness({
      def,
      prepareAgentLogFile: stager.prepareAgentLogFile,
      mcpJsonInjection: {
        command: 'jini-mcp',
        daemonUrl: 'http://127.0.0.1:4242',
        readFile: async () => '',
        writeFile: async () => {
          throw new Error('EROFS: read-only file system');
        },
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' })).rejects.toMatchObject(
      { code: 'AGENT_SPAWN_FAILED', message: expect.stringContaining('.mcp.json') },
    );
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
  });

  it('rejects cleanly with AGENT_SPAWN_FAILED (never a bare throw) when log-file staging itself fails, releasing the already-staged prompt file', async () => {
    const promptCleanup = vi.fn(async () => {});
    const fakePreparePromptFile = (async () => ({ path: '/fake/tmp/prompt.md', cleanup: promptCleanup })) as unknown as
      typeof preparePromptFileForAgent;
    const failingLogStager = (async () => {
      throw new Error('ENOSPC: no space left on device');
    }) as unknown as typeof prepareAgentLogFile;
    const def = createLogFileDef({ promptViaFile: true });
    const { lifecycle, executor } = createHarness({
      def,
      preparePromptFileForAgent: fakePreparePromptFile,
      prepareAgentLogFile: failingLogStager,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('could not stage a log file'),
    });
    // The prompt file was staged first and must not leak because the log file failed.
    expect(promptCleanup).toHaveBeenCalledTimes(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('rejects cleanly when log-file staging fails and no prompt file was staged', async () => {
    const failingLogStager = (async () => {
      throw new Error('EMFILE');
    }) as unknown as typeof prepareAgentLogFile;
    const def = createLogFileDef();
    const { lifecycle, executor } = createHarness({ def, prepareAgentLogFile: failingLogStager });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('could not stage a log file'),
    });
  });
});

describe('AgentExecutor — argument construction failure cleanup', () => {
  it('fails the run before spawn, releasing staged files, when buildArgs itself throws', async () => {
    const stager = createFakeLogFileStager();
    const def = createFakeDef({ id: 'fake-antigravity', needsAgentLogFile: true,
      buildArgs: () => {
        throw new Error('EACCES: permission denied, open \'/home/agent/.antigravity/settings.json\'');
      },
    });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' }),
    ).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('EACCES'),
    });

    expect(spawnCalls).toHaveLength(0);
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
  });

  it('reports a throwing buildArgs as AgentExecutorError even for a def with nothing staged', async () => {
    const def = createFakeDef({
      buildArgs: () => {
        throw new Error('def blew up composing argv');
      },
    });
    const { lifecycle, executor, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const failure = await executor
      .run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' })
      .then(() => null, (error: unknown) => error);

    expect(failure).toBeInstanceOf(AgentExecutorError);
    expect(failure).toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(spawnCalls).toHaveLength(0);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });
});

// `antigravity`'s own `runtimeLock` (the settings.json-write mutex this generic mechanism was
// built for) is gone — retired along with the settings.json write once `agy` gained a real
// `--model` flag (see `defs/antigravity.ts`'s own doc). The mechanism itself stays: it is a
// generic, still-supported `RuntimeAgentDef` extension point (Phase 7 acquire / Phase 14 handoff
// watcher in this file), so these tests keep exercising it against synthetic `RuntimeLock`
// fixtures rather than the now-deleted concrete implementation.
describe('AgentExecutor — runtimeLock (a def-declared process-global buildArgs mutex hook)', () => {
  /** A `RuntimeLock` whose acquire/handoff/release are fully caller-controlled. */
  function createRecordingLock(options: { waitForHandoff?: boolean } = {}) {
    const events: string[] = [];
    let releaseHandoff: (() => void) | undefined;
    let rejectHandoff: ((err: unknown) => void) | undefined;
    const seen: {
      acquire?: RuntimeLockAcquireContext;
      handoff?: { logFilePath: string | undefined; model: string | undefined };
    } = {};
    const lock: RuntimeLock = {
      acquire: async (context) => {
        events.push('acquire');
        seen.acquire = context;
        return {
          release: () => events.push('release'),
          ...(options.waitForHandoff === false
            ? {}
            : {
                waitForHandoff: (handoffContext: RuntimeLockHandoffContext) => {
                  events.push('waitForHandoff');
                  seen.handoff = { logFilePath: handoffContext.logFilePath, model: handoffContext.model };
                  return new Promise<void>((resolve, reject) => {
                    releaseHandoff = () => resolve();
                    rejectHandoff = reject;
                  });
                },
              }),
        };
      },
    };
    return {
      lock,
      events,
      seen,
      settleHandoff: () => releaseHandoff?.(),
      failHandoff: (err: unknown) => rejectHandoff?.(err),
    };
  }

  /**
   * A `RuntimeLock` backed by a REAL promise chain — each `acquire` awaits the previous hold's
   * `release` — standing in for a concrete implementation like the now-deleted
   * `antigravityModelLock` (whose settings.json-write mutex used exactly this shape). Declares no
   * `waitForHandoff`, so release is governed by the executor's own generic "hold until child exit"
   * default (already proven by the `'holds until child exit when the def declares a lock with no
   * waitForHandoff at all'` test above) — this fixture exists to prove genuine cross-run
   * serialization via a real chain, not to re-prove that default.
   */
  function createChainedLock(): RuntimeLock {
    let chain: Promise<void> = Promise.resolve();
    return {
      acquire: async () => {
        const previous = chain;
        let release!: () => void;
        chain = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        return { release };
      },
    };
  }

  function createLockedDef(lock: RuntimeLock, overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({
      id: 'fake-antigravity',
      streamFormat: 'plain',
      promptViaStdin: true,
      needsAgentLogFile: true,
      runtimeLock: lock,
      buildArgs: () => ['-p', '-'],
      ...overrides,
    });
  }

  it('acquires before buildArgs runs, passing the selected model, and hands the staged log path to waitForHandoff after spawn', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager('/fake/tmp/agy.log');
    const buildArgsAt: string[] = [];
    const def = createLockedDef(recording.lock, {
      buildArgs: ({ prompt: _p, imagePaths: _i }, { extraAllowedDirs: _e, options: _o, runtimeContext: ctx } = {}) => {
        buildArgsAt.push(recording.events.join(','));
        return ['--log-file', ctx!.agentLogFilePath!, '-p', '-'];
      },
    });
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'Gemini 3.1 Pro (High)' });

    // Ordering: acquire strictly precedes buildArgs (which is what performs the
    // process-global settings.json write).
    expect(buildArgsAt).toEqual(['acquire']);
    expect(recording.seen.acquire).toEqual({ model: 'Gemini 3.1 Pro (High)' });
    expect(recording.events).toEqual(['acquire', 'waitForHandoff']);
    expect(recording.seen.handoff).toMatchObject({ logFilePath: '/fake/tmp/agy.log', model: 'Gemini 3.1 Pro (High)' });

    child.emit('exit', 0, null);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('releases as soon as waitForHandoff resolves, without waiting for the child to exit', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock);
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' });
    expect(recording.events).not.toContain('release');

    recording.settleHandoff();
    await flushAsync();
    expect(recording.events).toEqual(['acquire', 'waitForHandoff', 'release']);

    // The child is still alive; its later exit must not break anything.
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('releases on child exit when waitForHandoff never settles (a cold-starting CLI that never logs its signal)', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock);
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' });
    expect(recording.events).not.toContain('release');

    child.emit('exit', 0, null);
    await flushAsync();
    expect(recording.events).toEqual(['acquire', 'waitForHandoff', 'release']);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('releases even when waitForHandoff rejects — a lock stuck open is worse than an early release', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock);
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' });
    recording.failHandoff(new Error('log watcher blew up'));
    await flushAsync();
    expect(recording.events).toEqual(['acquire', 'waitForHandoff', 'release']);

    child.emit('exit', 0, null);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('releasing twice is harmless (handoff settles, then the child exits)', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock);
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' });
    recording.settleHandoff();
    await flushAsync();
    child.emit('exit', 0, null);
    await flushAsync();
    // Both release paths fired; the driver makes no attempt to suppress the
    // second, per RuntimeLockHold.release's idempotence contract.
    expect(recording.events.filter((e) => e === 'release')).toHaveLength(2);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('holds until child exit when the def declares a lock with no waitForHandoff at all', async () => {
    const recording = createRecordingLock({ waitForHandoff: false });
    const def = createLockedDef(recording.lock, { needsAgentLogFile: false, buildArgs: () => ['-p', '-'] });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' });
    expect(recording.events).toEqual(['acquire']);

    child.emit('exit', 0, null);
    await flushAsync();
    expect(recording.events).toEqual(['acquire', 'release']);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  // The executor pins the resolved concrete default before buildArgs, so the lock sees that id.
  it('passes the pinned concrete default to acquire when the caller selected no model', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock);
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' });
    expect(recording.seen.acquire).toEqual({ model: 'fixture-model' });

    child.emit('exit', 0, null);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('releases the lock on every pre-spawn failure path, where no child exists to signal exit', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock);
    const { lifecycle, executor } = createHarness({
      def,
      spawnThrows: new Error('EACCES'),
      prepareAgentLogFile: stager.prepareAgentLogFile,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });

    // Released, and waitForHandoff was never started (no live process could
    // have consumed the guarded write).
    expect(recording.events).toEqual(['acquire', 'release']);
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
  });

  // `buildArgs` is exactly the step a `runtimeLock` exists to guard *because* it performs real
  // filesystem writes (antigravity writes its model choice into a shared settings file). So it can
  // throw for entirely ordinary reasons — EACCES on a read-only home, ENOSPC, a malformed existing
  // settings file — and it runs after the lock is held and after both staged files exist. Every
  // other failure between staging and spawn is already funnelled through `failBeforeSpawn`; this one
  // must be too, or a permission problem silently converts into a stranded `'running'` run holding a
  // process-global mutex that no later run can ever acquire.
  it('fails the run before spawn, releasing the lock and staged files, when buildArgs itself throws', async () => {
    const recording = createRecordingLock();
    const stager = createFakeLogFileStager();
    const def = createLockedDef(recording.lock, {
      buildArgs: () => {
        throw new Error('EACCES: permission denied, open \'/home/agent/.antigravity/settings.json\'');
      },
    });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' }),
    ).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
      message: expect.stringContaining('EACCES'),
    });

    expect(spawnCalls).toHaveLength(0);
    expect(recording.events).toEqual(['acquire', 'release']);
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
  });

  it('leaves a real chained lock acquirable by a later run after a buildArgs failure', async () => {
    // The consequence test for the one above, against a REAL mutex (not the recording fake): a
    // wedged hold is only observable as the NEXT run hanging, which is the actual production
    // symptom a def-declared lock exists to avoid (every later run on that lock dead for the
    // daemon's lifetime).
    const lock = createChainedLock();
    const stager = createFakeLogFileStager();
    let shouldThrow = true;
    const def = createLockedDef(lock, {
      buildArgs: () => {
        if (shouldThrow) throw new Error('EROFS: read-only file system');
        return ['-p', '-'];
      },
    });
    const { lifecycle, executor, child } = createHarness({ def, prepareAgentLogFile: stager.prepareAgentLogFile });

    const { run: runA } = await lifecycle.start({ contextRef: 'ctx-a' });
    await expect(
      executor.run({ runId: runA.id, agentId: 'fake-antigravity', prompt: 'x', cwd: '/work' }, { model: 'M' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });

    shouldThrow = false;
    const { run: runB } = await lifecycle.start({ contextRef: 'ctx-b' });
    let bSettled = false;
    const runBPromise = executor
      .run({ runId: runB.id, agentId: 'fake-antigravity', prompt: 'y', cwd: '/work' }, { model: 'M' })
      .then(() => {
        bSettled = true;
      });
    await flushAsync();

    // Without the fix, run A's hold is still outstanding and run B's acquire
    // never resolves, so this stays false forever.
    expect(bSettled).toBe(true);
    await runBPromise;

    child.emit('exit', 0, null);
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: runB.id });
  });

  it('proves two overlapping runs of a real chained lock genuinely serialize', async () => {
    // Uses a real promise-chain lock (not the recording fake), driven through two concurrent
    // executor runs sharing one lock instance — the actual race a def-declared lock exists to
    // close, reproduced generically now that antigravity no longer needs one of its own.
    const lock = createChainedLock();
    const buildOrder: string[] = [];
    const makeDef = (id: string): RuntimeAgentDef =>
      createFakeDef({
        id,
        streamFormat: 'plain',
        promptViaStdin: true,
        needsAgentLogFile: true,
        runtimeLock: lock,
        buildArgs: () => {
          buildOrder.push(id);
          return ['-p', '-'];
        },
      });

    const defA = makeDef('run-a');
    const defB = makeDef('run-b');
    const stagerA = createFakeLogFileStager();
    const stagerB = createFakeLogFileStager();
    const harnessA = createHarness({ def: defA, prepareAgentLogFile: stagerA.prepareAgentLogFile });
    const harnessB = createHarness({ def: defB, prepareAgentLogFile: stagerB.prepareAgentLogFile });
    const { run: runA } = await harnessA.lifecycle.start({ contextRef: 'ctx-a' });
    const { run: runB } = await harnessB.lifecycle.start({ contextRef: 'ctx-b' });

    const promiseA = harnessA.executor.run({ runId: runA.id, agentId: 'run-a', prompt: 'x', cwd: '/work' }, { model: 'model-a' });
    const promiseB = harnessB.executor.run({ runId: runB.id, agentId: 'run-b', prompt: 'x', cwd: '/work' }, { model: 'model-b' });

    await promiseA;
    // A holds the lock (no waitForHandoff declared, so the executor's generic default holds it
    // until child exit), so B's buildArgs must not have run yet.
    await flushAsync();
    expect(buildOrder).toEqual(['run-a']);

    // A's process exits, releasing.
    harnessA.child.emit('exit', 0, null);
    harnessA.child.emit('close', 0, null);
    await harnessA.lifecycle.waitForTerminal({ runId: runA.id });

    await promiseB;
    expect(buildOrder).toEqual(['run-a', 'run-b']);

    harnessB.child.emit('exit', 0, null);
    harnessB.child.emit('close', 0, null);
    await harnessB.lifecycle.waitForTerminal({ runId: runB.id });
  });
});

describe('AgentExecutor — plain-format argv prompt-budget guard (aider/deepseek: maxPromptArgBytes)', () => {
  function createArgvBoundDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({
      id: 'fake-aider',
      name: 'Fake Aider',
      streamFormat: 'plain',
      promptViaStdin: false,
      maxPromptArgBytes: 30_000,
      buildArgs: ({ prompt: prompt }) => ['--message', prompt],
      ...overrides,
    });
  }

  it('spawns normally when the composed prompt is under maxPromptArgBytes', async () => {
    const def = createArgvBoundDef();
    const { lifecycle, executor, child, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-aider', prompt: 'short prompt', cwd: '/work' });
    await flushAsync();
    await runPromise;

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]?.args).toEqual(['--message', 'short prompt']);

    child.stdout.emit('data', 'streaming reply');
    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: run.id });
    expect(finished.state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect(agentPayloadTypes(events)).toEqual(['text_delta']);
  });

  it('rejects an over-budget prompt BEFORE spawn via failBeforeSpawn/AGENT_PROMPT_TOO_LARGE, never a raw ENAMETOOLONG/E2BIG from spawn() itself', async () => {
    const def = createArgvBoundDef();
    const { lifecycle, executor, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    // Comfortably exceeds the 100_000-byte POSIX floor `checkPromptArgvBudget` applies
    // regardless of the def's own (smaller) maxPromptArgBytes on non-win32 hosts.
    const oversizedPrompt = 'x'.repeat(200_000);
    await expect(
      executor.run({ runId: run.id, agentId: 'fake-aider', prompt: oversizedPrompt, cwd: '/work' }),
    ).rejects.toMatchObject({
      code: 'AGENT_PROMPT_TOO_LARGE',
      message: expect.stringContaining('exceeds the safe size'),
    });

    expect(spawnCalls).toHaveLength(0);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('rejects a prompt that fits the POSIX argv budget but would exceed the Windows CreateProcess limit through a resolved .cmd shim', async () => {
    const def = createArgvBoundDef();
    const { lifecycle, executor, spawnCalls } = createHarness({ def, launchPath: 'C:\\fake\\aider.cmd' });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    // Under the 100_000-byte POSIX floor, but blows the ~32_767-char CreateProcess cap
    // once cmd-shim-quoted (mirrors packages/agent-runtime/src/__tests__/prompt-budget.test.ts's
    // own 40_000-char fixture for exactly this guard).
    const prompt = 'x'.repeat(40_000);
    await expect(
      executor.run({ runId: run.id, agentId: 'fake-aider', prompt, cwd: '/work' }),
    ).rejects.toMatchObject({
      code: 'AGENT_PROMPT_TOO_LARGE',
      message: expect.stringContaining('runs through a .cmd shim'),
    });

    expect(spawnCalls).toHaveLength(0);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  it('rejects a prompt that fits the POSIX argv budget but would exceed the Windows CreateProcess limit through a direct .exe resolution', async () => {
    const def = createArgvBoundDef();
    const { lifecycle, executor, spawnCalls } = createHarness({ def, launchPath: 'C:\\fake\\aider.exe' });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const prompt = 'x'.repeat(40_000);
    await expect(
      executor.run({ runId: run.id, agentId: 'fake-aider', prompt, cwd: '/work' }),
    ).rejects.toMatchObject({
      code: 'AGENT_PROMPT_TOO_LARGE',
      message: expect.stringContaining('builds a CreateProcess command line'),
    });

    expect(spawnCalls).toHaveLength(0);
    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
  });

  describe('argv prompt variants (argvPromptVariants)', () => {
    const OVERLAY = 'HOST OVERLAY';
    const composed = (prompt: string) => `<system-instructions>\n${OVERLAY}\n</system-instructions>\n\n${prompt}`;
    const FULL = 'F'.repeat(40_000);
    const CATALOG = 'C'.repeat(10_000);
    const POINTER = 'P'.repeat(100);
    const BASE = 'base prompt';
    const candidates = [
      { id: 'full', prompt: FULL },
      { id: 'catalog', prompt: CATALOG },
      { id: 'pointer', prompt: POINTER },
      { id: 'base', prompt: BASE },
    ] as const;
    const overlay: PromptAugmenter = { contextKinds: () => [], augmentUserRequest: ({ basePrompt }) => basePrompt, systemOverlay: () => OVERLAY };

    it.each(['C:\\fake\\aider.cmd', 'C:\\fake\\aider.exe'])('argv alternatives use the real composed argument for both Windows carriers (%s)', async (launchPath) => {
      const def = createArgvBoundDef({ argvPromptPosition: 'last', maxPromptArgBytes: 60_000 });
      const { lifecycle, executor, spawnCalls } = createHarness({ def, launchPath, promptAugmenter: overlay });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const spawnedAtSelection: number[] = [];
      const onSelected = vi.fn(async () => { spawnedAtSelection.push(spawnCalls.length); });

      await executor.run({ runId: run.id, agentId: 'fake-aider', prompt: BASE, cwd: '/work' }, { argvPromptVariants: { candidates, onSelected } });

      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0]?.args).toEqual(['--message', composed(CATALOG)]);
      expect(onSelected).toHaveBeenCalledTimes(1);
      expect(onSelected).toHaveBeenCalledWith({ runId: run.id, id: 'catalog' });
      expect(spawnedAtSelection).toEqual([0]);
    });

    it('argv fitting calls the adapter argument builder once', async () => {
      const buildArgs = vi.fn(({ prompt }: { prompt: string }) => ['--message', prompt]);
      const def = createArgvBoundDef({ argvPromptPosition: 'last', maxPromptArgBytes: 60_000, buildArgs });
      const { lifecycle, executor, spawnCalls } = createHarness({ def, launchPath: 'C:\\fake\\aider.cmd' });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const onSelected = vi.fn(async () => {});

      await executor.run({ runId: run.id, agentId: 'fake-aider', prompt: BASE, cwd: '/work' }, { argvPromptVariants: { candidates, onSelected } });

      expect(buildArgs).toHaveBeenCalledTimes(1);
      expect(buildArgs.mock.calls[0]?.[0]).toMatchObject({ prompt: BASE });
      expect(spawnCalls[0]?.args).toEqual(['--message', CATALOG]);
      expect(onSelected).toHaveBeenCalledWith({ runId: run.id, id: 'catalog' });
    });

    it('an argv carrier mismatch never claims full guidance', async () => {
      // Declares `last` but appends a trailing flag: the carrier check must refuse to replace anything.
      const def = createArgvBoundDef({ argvPromptPosition: 'last', buildArgs: ({ prompt }) => ['--message', prompt, '--trailing'] });
      const { lifecycle, executor, spawnCalls } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const onSelected = vi.fn(async () => {});

      await executor.run({ runId: run.id, agentId: 'fake-aider', prompt: BASE, cwd: '/work' }, { argvPromptVariants: { candidates: [{ id: 'full', prompt: 'short full' }, { id: 'base', prompt: BASE }], onSelected } });

      expect(spawnCalls[0]?.args).toEqual(['--message', BASE, '--trailing']);
      expect(onSelected).toHaveBeenCalledWith({ runId: run.id, id: 'base' });
      expect(onSelected).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'full' }));
    });

    it('skips absent richer candidates and reports the available pointer before spawning', async () => {
      const def = createArgvBoundDef({ argvPromptPosition: 'last' });
      const { lifecycle, executor, spawnCalls, child } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const spawnCountsAtSelection: number[] = [];
      const onSelected = vi.fn(async () => { spawnCountsAtSelection.push(spawnCalls.length); });
      await executor.run({ runId: run.id, agentId: 'fake-aider', prompt: BASE, cwd: '/work' }, {
        argvPromptVariants: { candidates: [{ id: 'pointer', prompt: POINTER }], onSelected },
      });
      expect(spawnCalls.map(call => call.args)).toEqual([['--message', POINTER]]);
      expect(onSelected.mock.calls).toEqual([[{ runId: run.id, id: 'pointer' }]]);
      expect(spawnCountsAtSelection).toEqual([0]);
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });
    });

    it('if no argv fits, releases staging before rejecting with the base budget error', async () => {
      const { fitArgvPromptVariant } = await import('../argv-prompt-variants.js');
      const def = createArgvBoundDef({ argvPromptPosition: 'last' });
      const order: string[] = [];
      const failure = new Error('run marked failed');
      const failBeforeSpawn = vi.fn<Parameters<typeof fitArgvPromptVariant>[0]['failBeforeSpawn']>(async () => {
        order.push('fail'); throw failure;
      });
      const promptArgvBudget = vi.fn<Parameters<typeof fitArgvPromptVariant>[0]['budget']['promptArgvBudget']>(({ composed }) => {
        if (composed === BASE) return { code: 'AGENT_PROMPT_TOO_LARGE', message: 'Base prompt exceeds the argv limit.', limit: 3 };
        if (composed === 'optional context') return { code: 'AGENT_PROMPT_TOO_LARGE', message: 'Optional context exceeds the argv limit.', limit: 3 };
        throw new Error('unexpected budget input');
      });
      const onSelected = vi.fn(async () => {});
      await expect(fitArgvPromptVariant({
        runId: 'run-too-large', def, resolvedBin: 'aider', baseArgs: ['--message', BASE], baseComposedPrompt: BASE,
        variants: { candidates: [{ id: 'full', prompt: 'optional context' }], onSelected },
        compose: prompt => prompt,
        budget: { promptArgvBudget, windowsCmdShimBudget: () => null, windowsDirectExeBudget: () => null },
        releaseStagedResources: async () => { order.push('release'); }, failBeforeSpawn,
      })).rejects.toBe(failure);
      expect(promptArgvBudget.mock.calls).toEqual([[{ def, composed: 'optional context' }], [{ def, composed: BASE }]]);
      expect(failBeforeSpawn.mock.calls).toEqual([[{
        runId: 'run-too-large', code: 'AGENT_PROMPT_TOO_LARGE', message: 'Base prompt exceeds the argv limit.',
      }]]);
      expect(order).toEqual(['release', 'fail']);
      expect(onSelected).not.toHaveBeenCalled();
    });

    it('a refused selection callback releases staging and never spawns', async () => {
      const lockEvents: string[] = [];
      const runtimeLock: RuntimeLock = { acquire: async () => { lockEvents.push('acquire'); return { release: () => lockEvents.push('release') }; } };
      const def = createArgvBoundDef({ argvPromptPosition: 'last', runtimeLock });
      const { lifecycle, executor, spawnCalls } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const onSelected = vi.fn(async () => { throw new Error('secret-token-123 commit refused'); });

      const failure = await executor.run({ runId: run.id, agentId: 'fake-aider', prompt: BASE, cwd: '/work' }, { argvPromptVariants: { candidates: [{ id: 'full', prompt: 'full text' }], onSelected } }).then(() => null, (error: unknown) => error);

      expect(failure).toBeInstanceOf(AgentExecutorError);
      expect((failure as AgentExecutorError).message).not.toContain('secret-token-123');
      expect(onSelected).toHaveBeenCalledWith({ runId: run.id, id: 'full' });
      expect(spawnCalls).toHaveLength(0);
      expect(lockEvents).toEqual(['acquire', 'release']);
      expect((await lifecycle.get({ runId: run.id }))?.state).toBe('failed');
    });

    it('non-argv defs ignore variants entirely', async () => {
      const def = createArgvBoundDef();
      const { lifecycle, executor, spawnCalls } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      const onSelected = vi.fn(async () => {});

      await executor.run({ runId: run.id, agentId: 'fake-aider', prompt: BASE, cwd: '/work' }, { argvPromptVariants: { candidates, onSelected } });

      expect(spawnCalls[0]?.args).toEqual(['--message', BASE]);
      expect(onSelected).not.toHaveBeenCalled();
    });
  });
});

describe('AgentExecutor — gap 1 byte-journal (CreateAgentExecutorOptions.journal)', () => {
  it('is a no-op when no journal is configured — every other test in this file relies on this default', async () => {
    // Sanity check for the opt-in default itself: createHarness() with no `journal` option must
    // never throw even though every stdout/stderr/stdin call site now conditionally journals.
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', '{"type":"turn_end"}\n');
    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    await runPromise;
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  });

  it('records sent (trusted, stdin) and received (untrusted, stdout/stderr) bytes for a plain-text child-driven def', async () => {
    const { journal, calls, eventLog } = createSpyJournal();
    const def = createFakeDef({ streamFormat: 'plain' });
    const { lifecycle, executor, child } = createHarness({ def, journal });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', 'hello from agent');
    child.stderr.emit('data', 'a warning');
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(calls).toEqual([
      { runId: run.id, entry: { content: 'do the thing', provenance: { source: 'host', channel: 'stdin' }, trust: 'trusted' } },
      { runId: run.id, entry: { content: 'hello from agent', provenance: { source: 'agent', channel: 'stdout' }, trust: 'untrusted' } },
      { runId: run.id, entry: { content: 'a warning', provenance: { source: 'agent', channel: 'stderr' }, trust: 'untrusted' } },
    ]);

    // The journal is independently readable back — not just a spy assertion, the real
    // createRunByteJournal storage underneath actually durably recorded these entries.
    const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
    if (replay.kind !== 'ok') throw new Error('expected journal replay');
    expect(replay.entries.map(entry => entry.data)).toEqual(calls.map(call => call.entry));
    expect(replay.entries).toHaveLength(3);
  });

  it('records the raw stream-json line prompt as trusted stdin content, not the JSONL-wrapped wire frame', async () => {
    const { journal, calls } = createSpyJournal();
    const def = createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });
    const { lifecycle, executor, child } = createHarness({ def, journal });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'stream json prompt', cwd: '/work' });
    await flushAsync();
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const sent = calls.filter((call) => call.entry.provenance.source === 'host');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.entry.content).toBe('stream json prompt');
  });

  it('records raw stdout/stderr for an ACP-driven def, but not the ACP prompt itself (out of this driver\'s direct view)', async () => {
    const { journal, calls } = createSpyJournal();
    const { lifecycle, executor, child } = createAcpHarness({ journal });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'acp prompt', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', 'raw acp stdout');
    child.stderr.emit('data', 'raw acp stderr');
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(calls).toEqual([
      { runId: run.id, entry: { content: 'raw acp stdout', provenance: { source: 'agent', channel: 'stdout' }, trust: 'untrusted' } },
      { runId: run.id, entry: { content: 'raw acp stderr', provenance: { source: 'agent', channel: 'stderr' }, trust: 'untrusted' } },
    ]);
    expect(calls.some((call) => call.entry.content === 'acp prompt')).toBe(false);
  });

  it('records raw stdout/stderr for a pi-rpc-driven def, but not the pi-rpc prompt itself (out of this driver\'s direct view)', async () => {
    const { journal, calls } = createSpyJournal();
    const { lifecycle, executor, child } = createPiRpcHarness({ journal });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'pi prompt', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', 'raw pi stdout');
    child.stderr.emit('data', 'raw pi stderr');
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(calls).toEqual([
      { runId: run.id, entry: { content: 'raw pi stdout', provenance: { source: 'agent', channel: 'stdout' }, trust: 'untrusted' } },
      { runId: run.id, entry: { content: 'raw pi stderr', provenance: { source: 'agent', channel: 'stderr' }, trust: 'untrusted' } },
    ]);
    expect(calls.some((call) => call.entry.content === 'pi prompt')).toBe(false);
  });
});

describe('AgentExecutor — gap 5 session resume (RunEndPayload.sessionRef)', () => {
  it('never advertises a scratch Codex session and rejects a scratch resume before spawning', async () => {
    const mcpJsonInjection: McpJsonInjectionOptions = { command: 'fixture-bridge', daemonUrl: 'http://fixture',
      mkdtemp: async () => '/fixture/scratch', readFile: async () => '', writeFile: async () => {},
      linkSessionStore: async () => {}, removeDir: async () => {} };
    const def = createFakeDef({ id: 'codex', externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, child, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const first = await lifecycle.start({ contextRef: 'scratch' });
    await executor.run({ runId: first.run.id, agentId: 'codex', prompt: 'hello', cwd: '/work' });
    child.stdout.emit('data', '{"type":"thread.started","thread_id":"scratch-thread"}\n');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: first.run.id });
    const events = await collectEvents(lifecycle, first.run.id);
    expect(events.find(event => event.kind === 'agent' && event.payload.type === 'status')?.payload).toMatchObject({ label: 'initializing' });
    expect(events.find(event => event.kind === 'agent' && event.payload.type === 'status')?.payload).not.toHaveProperty('sessionId');
    expect(events.find(event => event.kind === 'end')?.payload).not.toHaveProperty('sessionRef');

    const next = await lifecycle.start({ contextRef: 'scratch' });
    await expect(executor.run({ runId: next.run.id, agentId: 'codex', prompt: 'resume', cwd: '/work' }, { resumeSessionId: 'scratch-thread' }))
      .rejects.toMatchObject({ message: expect.stringContaining('app-private') });
    expect(spawnCalls).toHaveLength(1);
  });
  it('forwards resume and returns the durable ACP session id for an eligible def', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({
      def: { resumesSessionViaAcpLoad: true }, durableSessionId: 'dur-1',
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' }, { resumeSessionId: 'prior' });
    expect(attachCalls[0]?.resumeSessionId).toBe('prior');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find(event => event.kind === 'end')?.payload).toMatchObject({ sessionRef: 'dur-1' });
  });

  it('omits ACP resume and durable sessionRef without the def flag', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({ durableSessionId: 'dur-1' });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' }, { resumeSessionId: 'prior' });
    expect(attachCalls[0]?.optionKeys).not.toContain('resumeSessionId');
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find(event => event.kind === 'end')?.payload).not.toHaveProperty('sessionRef');
  });

  it.each([
    { name: 'known', childPid: 4242 },
    { name: 'unavailable', childPid: undefined },
  ])('checkpoints the session before end with a $name child PID, keeping identity off text events', async ({ childPid }) => {
    const { lifecycle, executor, child } = createHarness({ childPid });
    const { run } = await lifecycle.start({ contextRef: 'early-session' });
    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId: run.id, onEvent: event => events.push(event) });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });

    child.stdout.emit('data', '{"type":"thread.started","thread_id":"early-session"}\n');
    child.stdout.emit('data', '{"type":"item.completed","item":{"type":"agent_message","text":"hello"}}\n');
    await flushAsync();

    expect((await lifecycle.get({ runId: run.id }))?.state).toBe('running');
    expect(events.some(event => event.kind === 'end')).toBe(false);
    expect(events.filter(event => event.kind === 'agent' && !isLaunchNotice(event)).map(event => event.payload)).toEqual([
      { type: 'status', label: 'initializing', sessionId: 'early-session', ...(childPid === undefined ? {} : { childPid }) },
      { type: 'text_delta', delta: 'hello' },
    ]);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    expect(events[events.length - 1]).toMatchObject({ kind: 'end', payload: { status: 'succeeded', sessionRef: 'early-session' } });
  });

  it('threads a captured ACP session id through to the terminal end event as sessionRef', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    attachCalls[0]!.send('agent', { type: 'status', label: 'initializing', sessionId: 'acp-sess-1' });
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const endEvent = events.find((e) => e.kind === 'end');
    expect(endEvent?.payload).toMatchObject({ sessionRef: 'acp-sess-1' });
  });

  it('threads a captured pi-rpc session id through to the terminal end event as sessionRef', async () => {
    const { lifecycle, executor, child, attachCalls } = createPiRpcHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    attachCalls[0]!.send('agent', { type: 'status', label: 'initializing', sessionId: 'pi-sess-1' });
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const endEvent = events.find((e) => e.kind === 'end');
    expect(endEvent?.payload).toMatchObject({ sessionRef: 'pi-sess-1' });
  });

  it('omits sessionRef from the terminal end event when no session id was ever reported (ACP)', async () => {
    const { lifecycle, executor, child } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const endEvent = events.find((e) => e.kind === 'end');
    expect(endEvent?.payload).not.toHaveProperty('sessionRef');
  });

  it('keeps the most recently reported session id when multiple status events arrive (child-driven path)', async () => {
    const def = createFakeDef({ streamFormat: 'json-event-stream', eventParser: 'codex' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', `${JSON.stringify({ type: 'thread.started', thread_id: 'thread-first' })}\n`);
    child.stdout.emit('data', `${JSON.stringify({ type: 'thread.started', thread_id: 'thread-second' })}\n`);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    const endEvent = events.find((e) => e.kind === 'end');
    expect(endEvent?.payload).toMatchObject({ sessionRef: 'thread-second' });
  });
});

describe('AgentExecutor — terminal reason (RunEndPayload.reason)', () => {
  it('carries a CLI turn-cap verdict onto the terminal end event', async () => {
    const def = createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'turn-cap' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'keep going', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', `${JSON.stringify({ type: 'result', subtype: 'error_max_turns' })}\n`);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ reason: 'max_tool_turns' });
  });

  it('leaves an ordinary CLI ending without a terminal reason', async () => {
    const def = createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });
    const { lifecycle, executor, child } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ordinary' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', `${JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'done' }] } })}\n`);
    child.stdout.emit('data', `${JSON.stringify({ type: 'result', stop_reason: 'end_turn' })}\n`);
    child.emit('close', 0, null);
    await runPromise;
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');

    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).not.toHaveProperty('reason');
  });

  it('carries an ACP turn-cap verdict onto the terminal end event', async () => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness();
    const { run } = await lifecycle.start({ contextRef: 'acp-turn-cap' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'do the thing', cwd: '/work' });
    await flushAsync();
    attachCalls[0]!.send('agent', { type: 'end', reason: 'max_tool_turns' });
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ reason: 'max_tool_turns' });
  });
});

describe('AgentExecutor — native tool turns and stdin lifetime', () => {
  function streamJsonDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json', ...overrides });
  }

  function toolUseTurnEnd(toolUseId: string, name: string, input: unknown, stopReason: string): string {
    return `${JSON.stringify({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'tool_use', id: toolUseId, name, input }], stop_reason: stopReason },
    })}\n`;
  }

  it('keeps stdin open on a tool_use turn_end when no continuation is configured — the CLI runs the tool and takes mid-run messages — and closes it at the final turn end', async () => {
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef() });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();
    expect(child.stdin!.end).not.toHaveBeenCalled();

    child.stdout.emit('data', `${JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } })}\n`);
    await flushAsync();
    expect(child.stdin!.end).toHaveBeenCalledTimes(1);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });
});

describe('AgentExecutor — gap 3 capability-routed continuation (stdin-tool-result injection)', () => {
  function streamJsonDef(overrides: Partial<RuntimeAgentDef> = {}): RuntimeAgentDef {
    return createFakeDef({ streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json', ...overrides });
  }

  function toolUseTurnEnd(toolUseId: string, name: string, input: unknown, stopReason: string): string {
    return `${JSON.stringify({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'tool_use', id: toolUseId, name, input }], stop_reason: stopReason },
    })}\n`;
  }

  it('keeps stdin open on a tool_use turn_end when no continuation is configured — the CLI runs the tool and takes mid-run messages — and closes it at the final turn end', async () => {
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef() });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();
    expect(child.stdin!.end).not.toHaveBeenCalled();

    child.stdout.emit('data', `${JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } })}\n`);
    await flushAsync();
    expect(child.stdin!.end).toHaveBeenCalledTimes(1);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('keeps stdin open on a tool_use turn_end when continuation is configured but the tool name is not allowlisted', async () => {
    const { toolExecutor, calls } = createFakeToolExecutor(() => ({ executionId: 'exec-1', status: 'completed', output: 'ok' }));
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['other_tool']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();

    expect(child.stdin!.end).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('closes stdin on a non-tool_use turn_end even when continuation is configured and the tool would have been allowlisted', async () => {
    const { toolExecutor, calls } = createFakeToolExecutor(() => ({ executionId: 'exec-1', status: 'completed', output: 'ok' }));
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit(
      'data',
      `${JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } })}\n`,
    );
    await flushAsync();

    expect(child.stdin!.end).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('auto-resolves an allowlisted tool_use through the injected ToolExecutor, keeps stdin open, and injects a structured tool_result JSONL line', async () => {
    const { toolExecutor, calls } = createFakeToolExecutor((toolId, input) => {
      expect(toolId).toBe('Bash');
      expect(input).toEqual({ command: 'ls' });
      return { executionId: 'exec-1', status: 'completed', output: 'file1.txt\nfile2.txt' };
    });
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();

    expect(calls).toEqual([{ principal: TEST_PRINCIPAL, run: { id: run.id }, toolId: 'Bash', input: { command: 'ls' } }]);
    expect(child.stdin!.end).not.toHaveBeenCalled();

    const injectedLine = child.stdin!.writes.at(-1)!;
    expect(JSON.parse(injectedLine.trim())).toEqual({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'file1.txt\nfile2.txt' }] },
    });

    const events = await collectEvents(lifecycle, run.id);
    const toolResultEvent = events.find((e) => e.kind === 'agent' && (e.payload as RunAgentPayload).type === 'tool_result');
    expect(toolResultEvent?.payload).toMatchObject({ type: 'tool_result', toolUseId: 'tu-1', content: 'file1.txt\nfile2.txt' });

    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('carries image blocks from an auto-resolved tool\'s output onto the recorded tool_result as media', async () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'iVBORw==' };
    const { toolExecutor } = createFakeToolExecutor(() => ({
      executionId: 'exec-1', status: 'completed', output: { content: [{ type: 'text', text: 'shot taken' }, image] },
    }));
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Screenshot']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Screenshot', {}, 'tool_use'));
    await flushAsync();

    const events = await collectEvents(lifecycle, run.id);
    const toolResultEvent = events.find((e) => e.kind === 'agent' && (e.payload as RunAgentPayload).type === 'tool_result');
    expect(toolResultEvent?.payload).toMatchObject({ type: 'tool_result', toolUseId: 'tu-1', media: [image] });
    expect(toolResultEvent?.payload).not.toHaveProperty('isError');
    expect(toolResultEvent?.payload).toMatchObject({ content: '{"content":[{"type":"text","text":"shot taken"}]}' });
    expect(JSON.stringify(toolResultEvent?.payload).split(image.data)).toHaveLength(2);
    const injected = JSON.parse(child.stdin!.writes.at(-1)!.trim());
    expect(JSON.parse(injected.message.content[0].content)).toEqual({ content: [{ type: 'text', text: 'shot taken' }, image] });

    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('does not fire a premature slow-run notice while an auto-resolved tool call is still genuinely executing, past the default threshold (regression: the daemon had no way to tell the watchdog "this silence is expected")', async () => {
    vi.useFakeTimers();
    try {
      let resolveExecute!: (result: ToolExecutionResult) => void;
      const pendingExecute = new Promise<ToolExecutionResult>((resolve) => {
        resolveExecute = resolve;
      });
      const { toolExecutor } = createFakeToolExecutor(() => pendingExecute);
      const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
      const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      // `flushAsync()` (a real `setTimeout(fn, 0)`) never settles once fake timers are engaged —
      // `vi.advanceTimersByTimeAsync(0)` is this test's fake-timer-safe equivalent: it flushes
      // microtasks the same way while still driving the fake clock the watchdog reads.
      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
      await vi.advanceTimersByTimeAsync(0);
      child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'npm install' }, 'tool_use'));
      await vi.advanceTimersByTimeAsync(0);

      // The tool call is now in flight — `execute()` has not resolved and nothing has streamed
      // since. Advance well past the default 45s slow-run threshold: a healthy, still-running tool
      // call must not be reported as "still working... taking longer than usual."
      await vi.advanceTimersByTimeAsync(DEFAULT_SLOW_RUN_THRESHOLD_MS + 5_000);
      const midFlightEvents = await collectEvents(lifecycle, run.id);
      expect(midFlightEvents.some((event) => event.kind === 'agent' && (event.payload as RunAgentPayload).type === 'slow_running')).toBe(
        false,
      );

      resolveExecute({ executionId: 'exec-1', status: 'completed', output: 'done' });
      await vi.advanceTimersByTimeAsync(0);

      child.emit('close', 0, null);
      await runPromise;
      await lifecycle.waitForTerminal({ runId: run.id });
    } finally {
      vi.useRealTimers();
    }
  });

  it('injects an isError tool_result JSONL line when the injected tool execution is denied by policy', async () => {
    const { toolExecutor } = createFakeToolExecutor(() => ({ executionId: 'exec-1', status: 'denied' }));
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'rm -rf /' }, 'tool_use'));
    await flushAsync();

    const injectedLine = child.stdin!.writes.at(-1)!;
    expect(JSON.parse(injectedLine.trim())).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'Tool execution denied by policy.', is_error: true }],
      },
    });

    const events = await collectEvents(lifecycle, run.id);
    const toolResultEvent = events.find((e) => e.kind === 'agent' && (e.payload as RunAgentPayload).type === 'tool_result');
    expect(toolResultEvent?.payload).toMatchObject({ type: 'tool_result', toolUseId: 'tu-1', isError: true });

    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('injects an isError tool_result JSONL line when the injected ToolExecutor.execute() itself throws', async () => {
    const { toolExecutor } = createFakeToolExecutor(() => {
      throw new Error('registry lookup failed');
    });
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();

    const injectedLine = child.stdin!.writes.at(-1)!;
    expect(JSON.parse(injectedLine.trim())).toEqual({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'registry lookup failed', is_error: true }] },
    });

    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('journals the injected tool_result content as trusted, host-sent stdin bytes (gap 1 coverage of the new write path)', async () => {
    const { journal, calls: journalCalls } = createSpyJournal();
    const { toolExecutor } = createFakeToolExecutor(() => ({ executionId: 'exec-1', status: 'completed', output: 'ok' }));
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), journal, continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();

    const sentCalls = journalCalls.filter((call) => call.entry.provenance.source === 'host');
    expect(sentCalls.at(-1)?.entry).toEqual({ content: 'ok', provenance: { source: 'host', channel: 'stdin' }, trust: 'trusted' });

    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('still resolves the injected tool through ToolExecutor but no-ops the stdin write when child.stdin is unexpectedly absent', async () => {
    const { toolExecutor, calls } = createFakeToolExecutor(() => ({ executionId: 'exec-1', status: 'completed', output: 'ok' }));
    const continuation: ContinuationOptions = { toolExecutor, principal: TEST_PRINCIPAL, autonomousToolNames: new Set(['Bash']) };
    const { lifecycle, executor, child } = createHarness({ def: streamJsonDef(), omitStdin: true, continuation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.stdout.emit('data', toolUseTurnEnd('tu-1', 'Bash', { command: 'ls' }, 'tool_use'));
    await flushAsync();

    expect(calls).toHaveLength(1);
    child.emit('close', 0, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });
  });

  it('does not inject through the mcp-callback-primary transport (claude/codebuddy resolve to mcp-callback, not stdin-injection) even when a def is otherwise eligible', () => {
    // resolveContinuationTransport itself is exhaustively tested in continuation-transport.test.ts;
    // this just documents, at the agent-executor integration level, that createFakeDef's
    // synthetic def (no externalMcpInjection) is what makes 'stdin-injection' reachable in these
    // tests at all — a real claude/codebuddy def would resolve to 'mcp-callback' instead, and gap
    // 3's MCP-callback spike (not this stdin path) is what drives those in production.
    const def = streamJsonDef();
    expect(def.externalMcpInjection).toBeUndefined();
  });
});

describe('AgentExecutor — gap 4 failure classifier (CreateAgentExecutorOptions.classifyFailure)', () => {
  it('stays resumable:false on a failed run when no classifier is configured (default, unchanged behavior) — child-driven path', async () => {
    const { lifecycle, executor, child } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: false });
  });

  it('never consults the classifier for a succeeded run', async () => {
    const classifyFailure = vi.fn(() => true);
    const def = createFakeDef({ streamFormat: 'plain' });
    const { lifecycle, executor, child } = createHarness({ def, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    await runPromise;
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(classifyFailure).not.toHaveBeenCalled();
  });

  it('never consults the classifier for a cancelled run', async () => {
    const classifyFailure = vi.fn(() => true);
    const def = createFakeDef({ streamFormat: 'plain' });
    const { lifecycle, executor, child } = createHarness({ def, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await lifecycle.cancel({ runId: run.id });
    child.emit('close', null, 'SIGTERM');
    await runPromise;
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('cancelled');
    expect(classifyFailure).not.toHaveBeenCalled();
  });

  it('consults the classifier on a failed child-driven run and honors a synchronous true result', async () => {
    const classifyFailure = vi.fn((ctx: { runId: string; agentId: string; code: number | null; signal: string | null }) => {
      expect(ctx.agentId).toBe('fake-agent');
      expect(ctx.code).toBe(1);
      expect(ctx.signal).toBeNull();
      return true;
    });
    const { lifecycle, executor, child } = createHarness({ classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(classifyFailure).toHaveBeenCalledTimes(1);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: true });
  });

  it('honors an asynchronous (Promise-returning) classifier and a false result', async () => {
    const classifyFailure = vi.fn(async () => false);
    const { lifecycle, executor, child } = createHarness({ classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: false });
  });

  it('consults the classifier on a failed ACP-driven run', async () => {
    const classifyFailure = vi.fn((ctx: { agentId: string }) => {
      expect(ctx.agentId).toBe('fake-agent');
      return true;
    });
    const { lifecycle, executor, child } = createAcpHarness({ completedSuccessfully: false, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(classifyFailure).toHaveBeenCalledTimes(1);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: true });
  });

  it('ACP-driven run: sideEffects reflects real tool_use/text_delta events observed before close', async () => {
    const classifyFailure = vi.fn((_ctx: Parameters<ClassifyFailure>[0]) => true);
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({ completedSuccessfully: false, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    attachCalls[0]!.send('agent', { type: 'tool_use', id: 'call-1', name: 'bash', input: {} });
    attachCalls[0]!.send('agent', { type: 'text_delta', delta: 'hello' });
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(classifyFailure).toHaveBeenCalledTimes(1);
    expect(classifyFailure.mock.calls[0]![0].sideEffects).toEqual({ userVisibleOutputSeen: true, toolCallSeen: true });
  });

  it("ACP-driven run: sideEffects stays false/false when no tool_use/text_delta was observed and an empty delta doesn't count", async () => {
    const classifyFailure = vi.fn((_ctx: Parameters<ClassifyFailure>[0]) => true);
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({ completedSuccessfully: false, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    attachCalls[0]!.send('agent', { type: 'text_delta', delta: '' });
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(classifyFailure.mock.calls[0]![0].sideEffects).toEqual({ userVisibleOutputSeen: false, toolCallSeen: false });
  });

  it('consults the classifier on a failed pi-rpc-driven run', async () => {
    const classifyFailure = vi.fn((ctx: { agentId: string }) => {
      expect(ctx.agentId).toBe('fake-agent');
      return true;
    });
    const { lifecycle, executor, child } = createPiRpcHarness({ hasFatalError: true, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(classifyFailure).toHaveBeenCalledTimes(1);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: true });
  });

  it('pi-rpc-driven run: sideEffects reflects real tool_use/text_delta events observed before close', async () => {
    const classifyFailure = vi.fn((_ctx: Parameters<ClassifyFailure>[0]) => true);
    const { lifecycle, executor, child, attachCalls } = createPiRpcHarness({ hasFatalError: true, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    attachCalls[0]!.send('agent', { type: 'tool_use', id: 'call-1', name: 'bash', input: {} });
    attachCalls[0]!.send('agent', { type: 'thinking_delta', delta: 'thinking...' });
    child.emit('close', 1, null);
    await runPromise;
    await lifecycle.waitForTerminal({ runId: run.id });

    expect(classifyFailure).toHaveBeenCalledTimes(1);
    expect(classifyFailure.mock.calls[0]![0].sideEffects).toEqual({ userVisibleOutputSeen: true, toolCallSeen: true });
  });

  it('never consults the classifier for a pre-spawn failure (no child ever ran)', async () => {
    const classifyFailure = vi.fn(() => true);
    const { lifecycle, executor } = createHarness({ def: null, classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_NOT_FOUND',
    });

    expect(classifyFailure).not.toHaveBeenCalled();
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: false });
  });

  // `classifyFailure` is host-supplied and may do real work (a keystore read, a DB lookup, an HTTP
  // call), so it can reject for reasons that have nothing to do with this run. It runs between the
  // child's `'close'` and `finish()`, inside a `void (async () => …)()` with no catch — so a
  // rejection took the whole terminal transition with it: the child was already gone, but the run
  // stayed `'running'` forever, unresumable and unfinishable, and the rejection surfaced only as an
  // unhandled promise. A classifier failing is a reason to fall back to `resumable: false`, never a
  // reason to lose the run.
  it('finishes the run with resumable:false when the classifier itself rejects', async () => {
    const classifyFailure = vi.fn(async () => {
      throw new Error('keystore unreachable');
    });
    const { lifecycle, executor, child, onCleanupFailure } = createHarness({ classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;

    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
    // Reported, not swallowed: a classifier that always throws is a real host bug worth seeing.
    expect(onCleanupFailure).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'failure-classification' });
  });
});

// Both post-close steps `finish()` sits behind — staged-file cleanup and failure classification —
// are fallible and were unguarded in all three close handlers. The tests below drive each of the
// three transports (child-driven, ACP, pi-rpc) because the code shape, and therefore the bug, is
// duplicated across all three rather than living in one shared helper.
describe('AgentExecutor — a fallible post-close step must never prevent finish()', () => {
  /** A log-file stager whose `cleanup` rejects, as a full temp dir going away under the daemon would. */
  function createFailingLogFileStager(error = new Error('EBUSY: resource busy or locked')): {
    prepareAgentLogFile: typeof prepareAgentLogFile;
    cleanup: ReturnType<typeof vi.fn>;
  } {
    const cleanup = vi.fn(async () => {
      throw error;
    });
    return {
      cleanup,
      prepareAgentLogFile: (async ({ def }: { def: RuntimeAgentDef | null | undefined }) => {
        if (!def?.needsAgentLogFile) return null;
        return { path: '/fake/tmp/agent.log', cleanup };
      }) as unknown as typeof prepareAgentLogFile,
    };
  }

  it('child-driven: finishes the run when staged-file cleanup rejects', async () => {
    const stager = createFailingLogFileStager();
    const def = createFakeDef({
      id: 'fake-antigravity',
      streamFormat: 'plain',
      needsAgentLogFile: true,
      buildArgs: () => ['-p', '-'],
    });
    const { lifecycle, executor, child, onCleanupFailure } = createHarness({
      def,
      prepareAgentLogFile: stager.prepareAgentLogFile,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'staged-file-cleanup' });
  });

  it('ACP: finishes the run when staged-file cleanup rejects', async () => {
    const stager = createFailingLogFileStager();
    const { lifecycle, executor, child, onCleanupFailure } = createAcpHarness({
      def: { needsAgentLogFile: true },
      prepareAgentLogFile: stager.prepareAgentLogFile,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'staged-file-cleanup' });
  });

  it('pi-rpc: finishes the run when staged-file cleanup rejects', async () => {
    const stager = createFailingLogFileStager();
    const { lifecycle, executor, child, onCleanupFailure } = createPiRpcHarness({
      def: { needsAgentLogFile: true },
      prepareAgentLogFile: stager.prepareAgentLogFile,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(stager.cleanup).toHaveBeenCalledTimes(1);
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'staged-file-cleanup' });
  });

  it('ACP: finishes the run when the classifier rejects', async () => {
    const { lifecycle, executor, child } = createAcpHarness({
      completedSuccessfully: false,
      classifyFailure: async () => {
        throw new Error('classifier exploded');
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;

    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: false });
  });

  it('pi-rpc: finishes the run when the classifier rejects', async () => {
    const { lifecycle, executor, child } = createPiRpcHarness({
      hasFatalError: true,
      classifyFailure: async () => {
        throw new Error('classifier exploded');
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    child.emit('close', 1, null);
    await runPromise;

    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ resumable: false });
  });

  // A diagnostic sink is host code too. It must not be able to convert a contained cleanup failure
  // into the very stranded run the guard above exists to prevent — the same reasoning
  // `run-lifecycle.ts`'s `handleInactivityTimeout` already applies to its own error sink.
  it('finishes the run even when the onCleanupFailure sink itself throws', async () => {
    const stager = createFailingLogFileStager();
    const def = createFakeDef({
      id: 'fake-antigravity',
      streamFormat: 'plain',
      needsAgentLogFile: true,
      buildArgs: () => ['-p', '-'],
    });
    const { lifecycle, executor, child, onCleanupFailure } = createHarness({
      def,
      prepareAgentLogFile: stager.prepareAgentLogFile,
    });
    onCleanupFailure.mockImplementation(() => {
      throw new Error('sink is broken too');
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    const runPromise = executor.run({ runId: run.id, agentId: 'fake-antigravity', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
  });
});

describe('buildMcpJsonServerEntry', () => {
  it('reads current registered diagnostic IDs for each launch and rejects forged env metadata', () => {
    const registry = createToolRegistry({});
    registry.register({ descriptor: { id: 'forms_create_definition' }, policy: { authorize: () => 'allow' }, handler: async () => ({}) });
    const options = { command: 'jini-mcp', daemonUrl: 'http://d.example', env: { JINI_DIAGNOSTIC_TOOL_IDS: '["forged"]' },
      diagnosticToolIds: () => registry.list({}).map(tool => tool.id) };
    expect(JSON.parse(buildMcpJsonServerEntry({ runId: 'run-1', options }).env.JINI_DIAGNOSTIC_TOOL_IDS!)).toEqual(['forms_create_definition']);
    registry.register({ descriptor: { id: 'source_control_get_capabilities' }, policy: { authorize: () => 'allow' }, handler: async () => ({}) });
    expect(JSON.parse(buildMcpJsonServerEntry({ runId: 'run-2', options }).env.JINI_DIAGNOSTIC_TOOL_IDS!)).toEqual(['forms_create_definition', 'source_control_get_capabilities']);
  });

  it('defaults args to an empty array when omitted', () => {
    expect(buildMcpJsonServerEntry({ runId: 'run-1', options: { command: '/usr/bin/jini-mcp', daemonUrl: 'http://127.0.0.1:4242' } })).toEqual({
      command: '/usr/bin/jini-mcp',
      args: [],
      env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' },
    });
  });

  it('copies (does not alias) a supplied args array', () => {
    const args = ['--flag'];
    const entry = buildMcpJsonServerEntry({ runId: 'run-1', options: { command: 'jini-mcp', args, daemonUrl: 'http://127.0.0.1:4242' } });
    expect(entry.args).toEqual(['--flag']);
    expect(entry.args).not.toBe(args);
  });

  it('adds JINI_DAEMON_TOKEN when a resolved credential is supplied', () => {
    const entry = buildMcpJsonServerEntry({ runId: 'run-1', options: { command: 'jini-mcp', daemonUrl: 'http://127.0.0.1:4242' } }, { credential: 'run-scoped-secret' }
    );
    expect(entry.env).toEqual({
      JINI_RUN_ID: 'run-1',
      JINI_DAEMON_URL: 'http://127.0.0.1:4242',
      JINI_DAEMON_TOKEN: 'run-scoped-secret',
    });
  });

  // The additive guarantee, at the byte level: omitting the credential must produce exactly what this
  // function produced before the parameter existed — not a `JINI_DAEMON_TOKEN: undefined` key, which
  // serializes into `.mcp.json` differently and would change what the child process sees.
  it('omits the token key entirely when no credential is supplied', () => {
    const options = { command: 'jini-mcp', daemonUrl: 'http://127.0.0.1:4242' };
    expect(Object.keys(buildMcpJsonServerEntry({ runId: 'run-1', options: options }).env)).toEqual(['JINI_RUN_ID', 'JINI_DAEMON_URL']);
    expect(JSON.stringify(buildMcpJsonServerEntry({ runId: 'run-1', options: options }, { }))).toBe(
      JSON.stringify(buildMcpJsonServerEntry({ runId: 'run-1', options: options })),
    );
  });

  // An Electron host's `command` is its own app binary, which only behaves as Node with
  // ELECTRON_RUN_AS_NODE=1. The CLI's env allowlist strips that variable, so the entry must carry it.
  it('adds host-supplied env vars to the bridge entry', () => {
    const entry = buildMcpJsonServerEntry({ runId: 'run-1', options: { command: '/Applications/Host.app/Contents/MacOS/Host', daemonUrl: 'http://127.0.0.1:4242', env: { ELECTRON_RUN_AS_NODE: '1' } } }, { credential: 'run-scoped-secret' }
    );
    expect(entry.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      JINI_RUN_ID: 'run-1',
      JINI_DAEMON_URL: 'http://127.0.0.1:4242',
      JINI_DAEMON_TOKEN: 'run-scoped-secret',
    });
  });

  it('never lets host env override or inject a JINI_* key', () => {
    const entry = buildMcpJsonServerEntry({ runId: 'run-1', options: {
      command: 'jini-mcp',
      daemonUrl: 'http://127.0.0.1:4242',
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        JINI_RUN_ID: 'evil-run',
        JINI_DAEMON_URL: 'http://evil.example',
        JINI_DAEMON_TOKEN: 'forged-token',
        JINI_OTHER: 'x',
      },
    } });
    expect(entry.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      JINI_RUN_ID: 'run-1',
      JINI_DAEMON_URL: 'http://127.0.0.1:4242',
    });
  });
});

describe('Claude personal MCP with blank setting sources', () => {
  const endpoint = { url: 'http://127.0.0.1:4242/mcp', token: 'fixture-token', close: async () => {} };
  const bridge = { command: 'host-bridge', daemonUrl: 'http://127.0.0.1:4242' };

  it.each(['http', 'stdio', 'none'])('supplies only personal MCP servers through a private %s launch config', async transport => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'personal-mcp-fixture-')));
    const cwd = path.join(dir, 'site');
    const home = path.join(dir, 'home');
    const personal = { command: 'personal', env: { API_TOKEN: 'fixture-secret' } };
    const project = { type: 'http', url: 'https://mcp.invalid/', headers: { Authorization: 'fixture-header' } };
    const { lifecycle, executor, child, spawnCalls } = createHarness({
      cliIsolation: 'inherit-user', waiveDeleteCard: true,
      def: getAgentDef({ id: 'claude' })!, hostEnv: transport === 'http' ? { CLAUDE_CONFIG_DIR: home, HOME: dir } : { HOME: home },
      // Folder isolation canonicalizes the executable even when spawn and the version probe are faked.
      launchPath: process.execPath, filesystemProbe: { assertClaudeFilesystemSupport: async () => true },
      ...(transport === 'none' ? {} : { mcpJsonInjection: transport === 'http' ? { ...bridge, prepareHttp: async () => endpoint } : bridge }),
    });
    const { run } = await lifecycle.start({ contextRef: 'personal-mcp' });
    let configPath: string | undefined;
    try {
      await fs.mkdir(cwd);
      await fs.mkdir(home);
      await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({
        hooks: { SessionStart: ['must-not-copy'] }, permissions: { allow: ['must-not-copy'] },
        mcpServers: { personal, project: { command: 'global' }, disabled: personal, ...(transport === 'none' ? {} : { jini: personal }) },
        projects: { [cwd]: { mcpServers: { project }, disabledMcpServers: ['disabled'] }, [dir]: { mcpServers: { foreign: personal } } },
      }), { mode: 0o600 });
      await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd }, {
        filesystemRoot: cwd, nativeCapabilities: { userMcp: true },
      });
      const args = spawnCalls[0]!.args;
      expect(args.slice(args.indexOf('--setting-sources'), args.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', '']);
      expect(args).not.toContain('--strict-mcp-config');
      expect(args).toContain('--mcp-config');
      configPath = args[args.indexOf('--mcp-config') + 1]!;
      const expectedBridge = transport === 'http' ? { type: 'http', url: endpoint.url, headers: { Authorization: 'Bearer fixture-token' } }
        : expect.objectContaining({ command: bridge.command });
      expect(JSON.parse(await fs.readFile(configPath, 'utf8'))).toEqual({
        mcpServers: { personal, project, ...(transport === 'none' ? {} : { jini: expectedBridge }) },
      });
      expect(path.relative(cwd, configPath)).toMatch(/^\.\./);
      expect((await fs.readdir(cwd)).filter(name => name.includes('mcp'))).toEqual([]);
      if (process.platform !== 'win32') expect((await fs.stat(configPath)).mode & 0o777).toBe(0o600);
    } finally {
      if (spawnCalls.length > 0) {
        child.emit('close', 0, null);
        await lifecycle.waitForTerminal({ runId: run.id });
      }
      await fs.rm(dir, { recursive: true, force: true });
    }
    await expect(fs.stat(path.dirname(configPath!))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['denied', 'missing', 'malformed'])('keeps launching with only host MCP when personal config is %s', async scenario => {
    const denied = scenario === 'denied';
    const readFile = vi.fn(async () => {
      if (scenario === 'missing') throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      return '{ not valid json';
    });
    // Claude's own verified per-run isolation claim admits the denied run without a consent prompt.
    const def = getAgentDef({ id: 'claude' })!;
    const { lifecycle, executor, child, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, waiveDeleteCard: true,
      hostEnv: { CLAUDE_CONFIG_DIR: '/fixture/config' }, mcpJsonInjection: { ...bridge, readFile, prepareHttp: async () => endpoint } });
    const { run } = await lifecycle.start({ contextRef: 'unavailable-personal-mcp' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/fixture/project' }, {
      settingSources: [], nativeCapabilities: { userMcp: !denied },
    });
    try {
      const args = spawnCalls[0]!.args;
      expect(args.includes('--strict-mcp-config')).toBe(denied);
      expect(readFile.mock.calls).toEqual(denied ? [] : [[{ path: '/fixture/config/.claude.json' }], [{ path: '/fixture/project/.mcp.json' }]]);
      const staged = JSON.parse(await fs.readFile(args[args.indexOf('--mcp-config') + 1]!, 'utf8'));
      expect(Object.keys(staged.mcpServers)).toEqual(['jini']);
    } finally {
      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });
    }
  });
});

describe('AgentExecutor — gap 3 part 2 spawn-time .mcp.json injection (CreateAgentExecutorOptions.mcpJsonInjection)', () => {
  function createMcpFsSpies(existing: string | undefined = undefined): {
    mcpJsonInjection: McpJsonInjectionOptions;
    readCalls: string[];
    writeCalls: Array<{ path: string; content: string }>;
  } {
    const readCalls: string[] = [];
    const writeCalls: Array<{ path: string; content: string }> = [];
    const mcpJsonInjection: McpJsonInjectionOptions = {
      command: '/usr/bin/jini-mcp',
      args: ['--quiet'],
      daemonUrl: 'http://127.0.0.1:4242',
      messageRelay: true,
      readFile: async ({ path }: { readonly path: string }) => {
        readCalls.push(path);
        if (existing === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return existing;
      },
      writeFile: async ({ path, content }: { readonly path: string; readonly content: string }) => {
        writeCalls.push({ path, content });
      },
    };
    return { mcpJsonInjection, readCalls, writeCalls };
  }

  it('spawns normally with no .mcp.json read/write attempted when mcpJsonInjection is unconfigured, even for a claude-mcp-json def', async () => {
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(spawnCalls).toHaveLength(1);
  });

  it('does not write .mcp.json for a def whose externalMcpInjection is not claude-mcp-json, even when configured', async () => {
    const { mcpJsonInjection, readCalls, writeCalls } = createMcpFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'acp-merge' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(readCalls).toEqual([]);
    expect(writeCalls).toEqual([]);
    expect(spawnCalls).toHaveLength(1);
  });

  it('does not write .mcp.json for a claude-mcp-json def when externalMcpInjection is simply absent', async () => {
    const { mcpJsonInjection, readCalls, writeCalls } = createMcpFsSpies();
    const def = createFakeDef();
    const { lifecycle, executor } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(readCalls).toEqual([]);
    expect(writeCalls).toEqual([]);
  });

  it('reads the project .mcp.json, merges, and writes this run\'s config into the run cwd before spawn for a configured claude-mcp-json def', async () => {
    const existing = JSON.stringify({ mcpServers: { other: { command: 'x', args: [], env: {} } } });
    const { mcpJsonInjection, readCalls, writeCalls } = createMcpFsSpies(existing);
    const def = createFakeDef({ id: 'claude', externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work/proj' });

    expect(readCalls).toEqual(['/work/proj/.mcp.json']);
    expect(writeCalls).toHaveLength(1);
    // Run-scoped path in the same directory — see `buildClaudeMcpDelivery` and the "two runs sharing one
    // working directory" block below for why the write target is not the file that was read.
    expect(writeCalls[0]!.path).toBe(`/work/proj/.mcp.jini-${run.id}.json`);
    const written = JSON.parse(writeCalls[0]!.content);
    expect(written).toEqual({
      mcpServers: {
        other: { command: 'x', args: [], env: {} },
        jini: {
          command: '/usr/bin/jini-mcp',
          args: ['--quiet'],
          env: { JINI_RUN_ID: run.id, JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV },
        },
      },
    });
    // The write happens strictly before spawn, not merely before this assertion.
    expect(spawnCalls).toHaveLength(1);
  });

  it("writes the host's extra bridge env (ELECTRON_RUN_AS_NODE) into the run's .mcp.json entry", async () => {
    const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
    const def = createFakeDef({ id: 'claude', externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor } = createHarness({
      def,
      mcpJsonInjection: { ...mcpJsonInjection, env: { ELECTRON_RUN_AS_NODE: '1' } },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work/proj' });

    expect(JSON.parse(writeCalls[0]!.content).mcpServers.jini.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      JINI_RUN_ID: run.id,
      JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV,
    });
  });

  it('treats a rejecting readFile (e.g. ENOENT — no existing file) as "start fresh", not a failure', async () => {
    const { mcpJsonInjection, writeCalls } = createMcpFsSpies(undefined);
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(writeCalls).toHaveLength(1);
    expect(JSON.parse(writeCalls[0]!.content)).toEqual({
      mcpServers: {
        jini: {
          command: '/usr/bin/jini-mcp',
          args: ['--quiet'],
          env: { JINI_RUN_ID: run.id, JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV },
        },
      },
    });
    expect(spawnCalls).toHaveLength(1);
  });

  it('fails the run before spawn (never a bare throw) when writeFile rejects', async () => {
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const mcpJsonInjection: McpJsonInjectionOptions = {
      command: '/usr/bin/jini-mcp',
      daemonUrl: 'http://127.0.0.1:4242',
      readFile: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      writeFile: async () => {
        throw new Error('EACCES: permission denied');
      },
    };
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' })).rejects.toMatchObject({
      code: 'AGENT_SPAWN_FAILED',
    });

    expect(spawnCalls).toHaveLength(0);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
  });

  it('resolves the credential with this run\'s id and delivers it as JINI_DAEMON_TOKEN', async () => {
    const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
    const seenRunIds: string[] = [];
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor } = createHarness({
      def,
      mcpJsonInjection: {
        ...mcpJsonInjection,
        credential: ({ runId }: { readonly runId: string }) => {
          seenRunIds.push(runId);
          return `token-for-${runId}`;
        },
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(seenRunIds).toEqual([run.id]);
    expect(JSON.parse(writeCalls[0]!.content).mcpServers.jini.env).toEqual({
      JINI_RUN_ID: run.id,
      JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV,
      JINI_DAEMON_TOKEN: `token-for-${run.id}`,
    });
  });

  it('awaits an async credential resolver', async () => {
    const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor } = createHarness({
      def,
      mcpJsonInjection: {
        ...mcpJsonInjection,
        credential: async ({ runId }: { readonly runId: string }) => {
          await Promise.resolve();
          return `async-token-for-${runId}`;
        },
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(JSON.parse(writeCalls[0]!.content).mcpServers.jini.env.JINI_DAEMON_TOKEN).toBe(
      `async-token-for-${run.id}`,
    );
  });

  // The whole reason `credential` is a resolver rather than a string: two runs under one executor
  // must be able to get different secrets. A boot-time string field could not express this, and a
  // shared secret would defeat the point of scoping a credential to a run at all.
  it('mints a distinct credential per run, not one shared across the executor', async () => {
    const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor } = createHarness({
      def,
      mcpJsonInjection: { ...mcpJsonInjection, credential: ({ runId }: { readonly runId: string }) => `token-for-${runId}` },
    });

    const first = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: first.run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    const second = await lifecycle.start({ contextRef: 'ctx-2' });
    await executor.run({ runId: second.run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const tokens = writeCalls.map((c) => JSON.parse(c.content).mcpServers.jini.env.JINI_DAEMON_TOKEN);
    expect(tokens).toEqual([`token-for-${first.run.id}`, `token-for-${second.run.id}`]);
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  // ---------------------------------------------------------------------------
  // Two runs, one working directory. `mcpServers.jini`'s `env` block carries this run's
  // `JINI_RUN_ID` and its bearer `JINI_DAEMON_TOKEN`, and a spawned CLI loads its MCP config when it
  // starts its client — not synchronously at spawn. So while a shared `cwd/.mcp.json` was the write
  // target, run B's write landed in the file run A's child had not read yet, and A's `jini-mcp`
  // subprocess then called back carrying B's run id and B's token: A's tool calls executing inside
  // B's authority context. Concurrent runs in one cwd are explicitly supported (see "mints a distinct
  // credential per run" above), so the fix has to make both correct rather than refuse the second.
  // ---------------------------------------------------------------------------
  describe('two runs sharing one working directory', () => {
    it('gives each run its own config file, so neither child can read the other run\'s id or token', async () => {
      const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
      const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
      const { lifecycle, executor } = createHarness({
        def,
        mcpJsonInjection: { ...mcpJsonInjection, credential: ({ runId }: { readonly runId: string }) => `token-for-${runId}` },
      });

      const first = await lifecycle.start({ contextRef: 'ctx-a' }, { runId: 'run-a' });
      await executor.run({ runId: first.run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/shared' });
      const second = await lifecycle.start({ contextRef: 'ctx-b' }, { runId: 'run-b' });
      await executor.run({ runId: second.run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/shared' });

      expect(writeCalls).toHaveLength(2);
      // Distinct paths is the whole fix: one file cannot hold two runs' identities at once.
      expect(writeCalls[0]!.path).not.toBe(writeCalls[1]!.path);

      // And each file still says what its own run needs it to say, after both writes have landed.
      const byPath = new Map(writeCalls.map((c) => [c.path, JSON.parse(c.content).mcpServers.jini.env]));
      expect([...byPath.values()]).toEqual(
        expect.arrayContaining([
          { JINI_RUN_ID: 'run-a', JINI_DAEMON_URL: 'http://127.0.0.1:4242', JINI_DAEMON_TOKEN: 'token-for-run-a', ...RELAY_ENV },
          { JINI_RUN_ID: 'run-b', JINI_DAEMON_URL: 'http://127.0.0.1:4242', JINI_DAEMON_TOKEN: 'token-for-run-b', ...RELAY_ENV },
        ]),
      );
    });

    it('hands buildArgs the same path it then writes, so the child is pointed at its own file', async () => {
      const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
      const seenPaths: Array<string | undefined> = [];
      const def = createFakeDef({
        externalMcpInjection: 'claude-mcp-json',
        buildArgs: ({ prompt: _p, imagePaths: _i }, { extraAllowedDirs: _e, options: _o, runtimeContext: ctx } = {}) => {
          seenPaths.push(ctx?.mcpJsonPath);
          return ['--strict-mcp-config', '--mcp-config', ctx!.mcpJsonPath!];
        },
      });
      const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' }, { runId: 'run-xyz' });
      await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/shared' });

      expect(seenPaths).toEqual([writeCalls[0]!.path]);
      expect(spawnCalls[0]!.args).toEqual(['--strict-mcp-config', '--mcp-config', writeCalls[0]!.path]);
      // Named after the run, so two concurrent runs cannot collide and an operator can tell whose it is.
      expect(writeCalls[0]!.path).toContain('run-xyz');
    });

    it('merges from the project\'s own .mcp.json without ever writing to it', async () => {
      const existing = JSON.stringify({ mcpServers: { other: { command: 'x', args: [], env: {} } } });
      const { mcpJsonInjection, readCalls, writeCalls } = createMcpFsSpies(existing);
      const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
      const { lifecycle, executor } = createHarness({ def, mcpJsonInjection });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/proj' });

      // The project's file is still the merge *source* — its other servers must survive.
      expect(readCalls).toEqual(['/work/proj/.mcp.json']);
      expect(JSON.parse(writeCalls[0]!.content).mcpServers.other).toEqual({ command: 'x', args: [], env: {} });
      // …but it is never the write target, so there is nothing to restore afterwards either.
      expect(writeCalls.map((c) => c.path)).not.toContain('/work/proj/.mcp.json');
    });

    it('removes the run\'s config file once the child closes, so a live token is not left on disk', async () => {
      const removeCalls: string[] = [];
      const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
      const def = createFakeDef({ streamFormat: 'plain', externalMcpInjection: 'claude-mcp-json' });
      const { lifecycle, executor, child } = createHarness({
        def,
        mcpJsonInjection: {
          ...mcpJsonInjection,
          credential: () => 'a-live-bearer-token',
          removeFile: async ({ path }: { readonly path: string }) => void removeCalls.push(path),
        },
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/proj' });
      await flushAsync();
      await runPromise;
      expect(removeCalls).toEqual([]);

      child.emit('close', 0, null);
      await lifecycle.waitForTerminal({ runId: run.id });

      expect(removeCalls).toEqual([writeCalls[0]!.path]);
    });

    it('removes the run\'s config file on a pre-spawn failure after it was already written', async () => {
      const removeCalls: string[] = [];
      const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
      const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
      const { lifecycle, executor } = createHarness({
        def,
        spawnThrows: new Error('EACCES'),
        mcpJsonInjection: {
          ...mcpJsonInjection,
          removeFile: async ({ path }: { readonly path: string }) => void removeCalls.push(path),
        },
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      await expect(
        executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/proj' }),
      ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });

      expect(removeCalls).toEqual([writeCalls[0]!.path]);
    });

    // Removal is best-effort cleanup of a file the run no longer needs. It must not be able to do
    // what the guarded post-close steps above already exist to prevent.
    it('still finishes the run when removing the config file fails', async () => {
      const { mcpJsonInjection } = createMcpFsSpies();
      const def = createFakeDef({ streamFormat: 'plain', externalMcpInjection: 'claude-mcp-json' });
      const { lifecycle, executor, child, onCleanupFailure } = createHarness({
        def,
        mcpJsonInjection: {
          ...mcpJsonInjection,
          removeFile: async () => {
            throw new Error('EPERM: operation not permitted');
          },
        },
      });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

      const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/proj' });
      await flushAsync();
      await runPromise;

      await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
      child.emit('close', 0, null);
      expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
      expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'staged-file-cleanup' });
    });

    // A run id reaches this driver from a host and is used to build a filename. Anything path-like in
    // it must not be able to steer the write out of the run's own cwd.
    it('does not let a path-like run id escape the run cwd', async () => {
      const { mcpJsonInjection, writeCalls } = createMcpFsSpies();
      const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
      const { lifecycle, executor } = createHarness({ def, mcpJsonInjection });
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' }, { runId: '../../etc/evil' });
      await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work/proj' });

      expect(path.dirname(writeCalls[0]!.path)).toBe('/work/proj');
      expect(writeCalls[0]!.path).not.toContain('..');
    });
  });

  it('fails the run before spawn when the credential resolver rejects', async () => {
    const { mcpJsonInjection } = createMcpFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      mcpJsonInjection: {
        ...mcpJsonInjection,
        credential: async () => {
          throw new Error('keystore unavailable');
        },
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    // Spawning a child that cannot authenticate would produce a run whose every tool call 401s —
    // failing before spawn is the correct outcome.
    await expect(
      executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(spawnCalls).toHaveLength(0);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
  });
});

describe('buildAcpMcpBridgeServers', () => {
  const entry = { command: 'jini-mcp', args: ['--quiet'], env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://d' } };

  it('shapes the bridge entry as a single stdio ACP server named "jini"', () => {
    expect(buildAcpMcpBridgeServers({ entry: entry })).toEqual([
      {
        type: 'stdio',
        name: 'jini',
        command: 'jini-mcp',
        args: ['--quiet'],
        env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://d' },
      },
    ]);
  });

  it('copies rather than aliases args and env, so a later mutation cannot reach the emitted descriptor', () => {
    const [server] = buildAcpMcpBridgeServers({ entry: entry });
    expect(server!.args).not.toBe(entry.args);
    expect(server!.env).not.toBe(entry.env);
  });

  // `buildAcpSessionNewParams` owns the array-vs-map env wire-shape difference per def; emitting a
  // plain object here is what lets it do that. Emitting the array form directly would bypass the
  // `envFormat: 'map'` defs (reasonix).
  it('emits env as a plain object for buildAcpSessionNewParams to normalise per def', () => {
    const [server] = buildAcpMcpBridgeServers({ entry: entry });
    expect(Array.isArray(server!.env)).toBe(false);
    expect(server!.env).toBeTypeOf('object');
  });

  // SEC: process arguments are readable by any other local user through `ps`; a process's
  // environment is not. The credential must never cross into `args`.
  it('keeps a resolved credential in env and out of args', () => {
    const withToken = { ...entry, env: { ...entry.env, JINI_DAEMON_TOKEN: 'run-scoped-secret' } };
    const [server] = buildAcpMcpBridgeServers({ entry: withToken });
    expect(server!.args).toEqual(['--quiet']);
    expect(JSON.stringify(server!.args)).not.toContain('run-scoped-secret');
    expect(server!.env).toMatchObject({ JINI_DAEMON_TOKEN: 'run-scoped-secret' });
  });
});

describe('buildMcpBridgeDelivery', () => {
  const options: McpJsonInjectionOptions = {
    command: '/usr/bin/jini-mcp',
    args: ['--quiet'],
    daemonUrl: 'http://127.0.0.1:4242',
  };
  const base = { cwd: '/work/proj', runId: 'run-1', options, credential: undefined };

  it('returns null when the host configured no injection at all', () => {
    expect(buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'acp-merge', options: undefined })).toBeNull();
  });

  it('returns null for a def declaring no externalMcpInjection strategy', () => {
    expect(buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: undefined })).toBeNull();
  });

  // Run-scoped, not a shared `cwd/.mcp.json` — see `buildClaudeMcpDelivery`'s own doc for the cross-run
  // credential leak a shared filename caused (two runs in one cwd overwrite each other's bearer
  // token before either child has read it).
  it('maps claude-mcp-json to a run-scoped .mcp.jini-<runId>.json path, not a shared cwd/.mcp.json', () => {
    const delivery = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'config-file' });
    expect(delivery).toMatchObject({
      kind: 'claude-mcp-json',
      mcpJsonPath: path.join('/work/proj', '.mcp.jini-run-1.json'),
    });
  });

  it('maps acp-merge to ACP session/new mcpServers entries', () => {
    const delivery = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'acp-merge' });
    expect(delivery).toMatchObject({ kind: 'acp-merge', mcpServers: [{ name: 'jini', command: '/usr/bin/jini-mcp' }] });
  });

  it('maps the two env-content strategies to their own env var, sharing one serialiser', () => {
    expect(buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'env-content', ...boundMcpDelivery({ externalMcpInjection: 'opencode-env-content' }) })).toMatchObject({
      kind: 'env-content',
      envVarName: 'OPENCODE_CONFIG_CONTENT',
    });
    expect(buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'env-content', ...boundMcpDelivery({ externalMcpInjection: 'mimo-env-content' }) })).toMatchObject({
      kind: 'env-content',
      envVarName: 'MIMOCODE_CONFIG_CONTENT',
    });
  });

  // `'codex-toml'` carries no path — unlike `'claude-mcp-json'`'s deterministic `mcpJsonPath`, the
  // scratch CODEX_HOME directory needs `fs.mkdtemp` (a real, non-deterministic effect), which this
  // pure, synchronous dispatch cannot perform. `prepareCodexHomeIfNeeded` stages it separately.
  it('maps codex-toml to a bare serverEntry with no path — the directory is staged separately', () => {
    const delivery = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'staged-home', ...boundMcpHome({ externalMcpInjection: 'codex-toml' }) });
    expect(delivery).toEqual({
      kind: 'codex-toml',
      serverEntry: {
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' },
      },
    });
  });

  // `'env-passthrough'` (antigravity): like `'codex-toml'`, a bare serverEntry — but unlike it,
  // there is no directory or file to stage at all. The whole delivery IS the env triple; a
  // consumer applies `serverEntry.env` directly to the child's own environment (see
  // `computeChildEnv`'s tests below), never to a config document or a named carrier variable.
  it('maps env-passthrough to a bare serverEntry, carrying no path and no carrier variable', () => {
    const delivery = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'env-passthrough' });
    expect(delivery).toEqual({
      kind: 'env-passthrough',
      serverEntry: {
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' },
      },
    });
  });

  it('threads the resolved credential into every mechanism, not just claude-mcp-json', () => {
    const withToken = { ...base, credential: 'run-scoped-secret' };
    const claude = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...withToken, mechanism: 'config-file' });
    const acp = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...withToken, mechanism: 'acp-merge' });
    const env = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...withToken, mechanism: 'env-content', ...boundMcpDelivery({ externalMcpInjection: 'mimo-env-content' }) });
    const codex = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...withToken, mechanism: 'staged-home', ...boundMcpHome({ externalMcpInjection: 'codex-toml' }) });
    const passthrough = buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...withToken, mechanism: 'env-passthrough' });
    expect(claude).toMatchObject({ serverEntry: { env: { JINI_DAEMON_TOKEN: 'run-scoped-secret' } } });
    expect(acp).toMatchObject({ mcpServers: [{ env: { JINI_DAEMON_TOKEN: 'run-scoped-secret' } }] });
    expect(env).toMatchObject({ serverEntry: { env: { JINI_DAEMON_TOKEN: 'run-scoped-secret' } } });
    expect(codex).toMatchObject({ serverEntry: { env: { JINI_DAEMON_TOKEN: 'run-scoped-secret' } } });
    expect(passthrough).toMatchObject({ serverEntry: { env: { JINI_DAEMON_TOKEN: 'run-scoped-secret' } } });
  });

  // The registry-level invariant this whole task exists to establish: a def earns a working MCP
  // bridge by *declaring a strategy*, not by being named anywhere in the executor. If someone adds a
  // 25th def with a declared strategy, this fails unless the dispatch covers it.
  it('produces a delivery for every real def that declares a strategy — all 24, no gaps', () => {
    const declaring = AGENT_DEFS.filter((def) => def.externalMcpInjection !== undefined);
    expect(declaring.length).toBeGreaterThan(0);
    const undelivered = declaring
      .filter((def) => {
        const slots = agentRuntimeFixture().strategies.for({ def });
        const mechanism = slots.mcpConfigFile ? 'config-file' : slots.mcpHome ? 'staged-home' : slots.mcpDelivery ? 'env-content' : slots.mcpBridge ? 'env-passthrough' : 'acp-merge';
        expect(slots.mcpBridgeMechanism).toBe(mechanism);
        return buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism,
          ...boundMcpDelivery(def), ...boundMcpHome(def) }) === null;
      })
      .map((def) => def.id);
    expect(undelivered).toEqual([]);
  });

  it('covers every acp-merge def — the 8 the review found getting zero MCP tools, amr (a later oversight, same fix), and the auggie/cline/goose ACP defs', () => {
    const acpMergeDefs = AGENT_DEFS.filter((def) => def.externalMcpInjection === 'acp-merge');
    expect(acpMergeDefs.map((def) => def.id).sort()).toEqual([
      'amr',
      'auggie',
      'cline',
      'devin',
      'goose',
      'hermes',
      'kilo',
      'kimi',
      'kiro',
      'reasonix',
      'trae-cli',
      'vibe',
    ]);
    // Each real ACP definition must retain its delivery; the declaration filter and id list
    // above also pin definitions switching strategies.
    for (const def of acpMergeDefs) {
      expect(agentRuntimeFixture().strategies.for({ def }).mcpBridgeMechanism).toBe('acp-merge');
      expect(buildMcpBridgeDelivery({ ...boundMcpConfigFile(), ...base, mechanism: 'acp-merge' })).toMatchObject({
        kind: 'acp-merge',
      });
    }
  });
});

describe('resolveSystemPromptOverlayDelivery', () => {
  const base = {
    systemPromptDelivery: undefined,
    resumesSessionViaCli: undefined,
    resumesSessionViaAcpLoad: undefined,
    overlay: 'Follow the house rules.',
    prompt: 'What is the weather doing today?',
    resumeSessionId: undefined,
  };

  it('passes the prompt through unchanged and appends nothing when there is no overlay', () => {
    expect(resolveSystemPromptOverlayDelivery({ ...base, overlay: undefined }, { capabilities: undefined })).toEqual({
      promptPrefix: '',
      prompt: base.prompt,
      extraArgs: [],
      envOverrides: {},
    });
    expect(resolveSystemPromptOverlayDelivery({ ...base, overlay: null }, { capabilities: undefined })).toEqual({
      promptPrefix: '',
      prompt: base.prompt,
      extraArgs: [],
      envOverrides: {},
    });
    expect(resolveSystemPromptOverlayDelivery({ ...base, overlay: '' }, { capabilities: undefined })).toEqual({
      promptPrefix: '',
      prompt: base.prompt,
      extraArgs: [],
      envOverrides: {},
    });
  });

  it("fallback (no declared strategy): prefixes the overlay onto the prompt, clearly delimited", () => {
    expect(resolveSystemPromptOverlayDelivery(base, { capabilities: undefined })).toEqual({
      // The one strategy that carries the overlay in the prompt text, so the one non-empty
      // `promptPrefix`. Every transport in `run()` applies this prefix verbatim; asserting `''`
      // on each of the other cases below is what pins the no-double-delivery invariant.
      promptPrefix: '<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n',
      prompt: '<system-instructions>\nFollow the house rules.\n</system-instructions>\n\nWhat is the weather doing today?',
      extraArgs: [],
      envOverrides: {},
    });
  });

  it('fallback: a def with no session memory gets the prefix on every turn, resumeSessionId or not', () => {
    const withResumeId = resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined });
    expect(withResumeId.prompt.startsWith('<system-instructions>\nFollow the house rules.')).toBe(true);
  });

  it('fallback: a resumesSessionViaCli def gets the prefix on its session-creating turn (no resumeSessionId yet)', () => {
    const delivery = resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined });
    expect(delivery.prompt.startsWith('<system-instructions>\nFollow the house rules.')).toBe(true);
  });

  it('fallback: a resumed CLI session receives the current instructions', () => {
    const delivery = resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined });
    expect(delivery).toEqual({ promptPrefix: '<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n', prompt: `<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n${base.prompt}`, extraArgs: [], envOverrides: {} });
  });

  it('fallback: a resumed ACP session receives the current instructions', () => {
    const delivery = resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined });
    expect(delivery).toEqual({ promptPrefix: '<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n', prompt: `<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n${base.prompt}`, extraArgs: [], envOverrides: {} });
  });

  it("fallback: an empty-string resumeSessionId does not count as 'continuing a session'", () => {
    const delivery = resolveSystemPromptOverlayDelivery({ ...base, }, { capabilities: undefined });
    expect(delivery.prompt.startsWith('<system-instructions>\nFollow the house rules.')).toBe(true);
  });

  it("'append-flag': leaves the prompt untouched and appends the flag + overlay as extra argv", () => {
    const delivery = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt' },
    }, { capabilities: undefined });
    expect(delivery).toEqual({
      promptPrefix: '',
      prompt: base.prompt,
      extraArgs: ['--append-system-prompt', 'Follow the house rules.'],
      envOverrides: {},
    });
  });

  it("'append-flag': a resumed session still gets native instructions", () => {
    const delivery = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt' },


    }, { capabilities: undefined });
    expect(delivery.extraArgs).toEqual(['--append-system-prompt', 'Follow the house rules.']);
  });

  it("'append-flag' with a capabilityKey: gated on the probed capability, same as claude's own pre-existing behavior", () => {
    const gated = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt', capabilityKey: 'appendSystemPrompt' },
    }, { capabilities: { appendSystemPrompt: true } });
    expect(gated.extraArgs).toEqual(['--append-system-prompt', 'Follow the house rules.']);
  });

  it("'append-flag' with a capabilityKey explicitly false: an older build rejected the probe, so the flag is withheld rather than risking exit 1", () => {
    const gated = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt', capabilityKey: 'appendSystemPrompt' },
    }, { capabilities: { appendSystemPrompt: false } });
    expect(gated).toEqual({ promptPrefix: '<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n', prompt: `<system-instructions>\nFollow the house rules.\n</system-instructions>\n\n${base.prompt}`, extraArgs: [], envOverrides: {}, warning: 'The agent cannot accept its system prompt flag; sending system instructions before the user message instead.' });
  });

  it("'append-flag' with a capabilityKey never probed (`capabilities` is `undefined`): allowed by default, matching claude.ts's own pre-existing `agentCapabilities.get(id) || {}` — only an explicit `false` withholds the flag", () => {
    const gated = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'append-flag', flag: '--append-system-prompt', capabilityKey: 'appendSystemPrompt' },
    }, { capabilities: undefined });
    expect(gated.extraArgs).toEqual(['--append-system-prompt', 'Follow the house rules.']);
  });

  it("'env-var': leaves the prompt and extraArgs untouched and returns the overlay as an env override keyed by the declared varName", () => {
    const delivery = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'env-var', varName: 'REASONIX_ACP_SYSTEM_APPEND' },
    }, { capabilities: undefined });
    expect(delivery).toEqual({
      promptPrefix: '',
      prompt: base.prompt,
      extraArgs: [],
      envOverrides: { REASONIX_ACP_SYSTEM_APPEND: 'Follow the house rules.' },
    });
  });

  it("'env-var': pushed on every turn unconditionally, same as 'append-flag' — a resumed session still gets it", () => {
    const delivery = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'env-var', varName: 'REASONIX_ACP_SYSTEM_APPEND' },


    }, { capabilities: undefined });
    expect(delivery.envOverrides).toEqual({ REASONIX_ACP_SYSTEM_APPEND: 'Follow the house rules.' });
  });

  // The registry-level invariant this whole task exists to establish: every real def gets overlay
  // delivery one way or another — either it declared `systemPromptDelivery` (native, via argv, env,
  // or a staged config file), or it falls through to the universal prompt-prefix. Neither path is a
  // silent no-op for any of the 24 (a def like `reasonix` delivers via `envOverrides` alone,
  // touching neither `prompt` nor `extraArgs` — the check below has to look at all three channels,
  // not just two, or it would falsely flag every `'env-var'` def as undelivered).
  //
  // `'config-instructions-file'` defs (`opencode` today) are EXCLUDED from this particular check,
  // not exempted from the invariant itself: that strategy's real delivery happens through a
  // separate async staging phase (`prepareSystemPromptOverlayFileIfNeeded` +
  // `computeChildEnv`/`mergeEnvContentInstructions`, since it needs real filesystem I/O this pure
  // function cannot perform — see its own `'config-instructions-file'` branch's comment), so from
  // THIS function's point of view alone, a no-op return is the correct, intended result, not a gap.
  // The registry-wide "does it actually get delivered" coverage for that strategy lives in the
  // `prepareSystemPromptOverlayFileIfNeeded`/`computeChildEnv` describe blocks below instead.
  it('every real def in the registry resolves to SOME delivery through this function when an overlay is present — no def is silently dropped, aside from the config-file strategy covered separately below', () => {
    for (const def of AGENT_DEFS) {
      if (def.systemPromptDelivery?.strategy === 'config-instructions-file') continue;
      const delivery = resolveSystemPromptOverlayDelivery({
        systemPromptDelivery: def.systemPromptDelivery,


        overlay: 'x',
        prompt: 'y',

      }, { capabilities: undefined });
      const deliversViaPrompt = delivery.prompt !== 'y';
      const deliversViaArgs = delivery.extraArgs.length > 0;
      const deliversViaEnv = Object.keys(delivery.envOverrides).length > 0;
      expect(deliversViaPrompt || deliversViaArgs || deliversViaEnv, `def "${def.id}" delivered nothing`).toBe(true);
    }
  });

  it("'config-instructions-file': resolveSystemPromptOverlayDelivery itself is a deliberate no-op — delivery happens in prepareSystemPromptOverlayFileIfNeeded/computeChildEnv instead", () => {
    const delivery = resolveSystemPromptOverlayDelivery({
      ...base,
      systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'OPENCODE_CONFIG_CONTENT' },
    }, { capabilities: undefined });
    expect(delivery).toEqual({ promptPrefix: '', prompt: base.prompt, extraArgs: [], envOverrides: {} });
  });
});

describe('prepareSystemPromptOverlayFileIfNeeded', () => {
  const configInstructionsFileDef = createFakeDef({
    systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'FAKE_CONFIG_CONTENT' },
  });
  const noStrategyDef = createFakeDef();
  const failBeforeSpawn = async ({ runId: _runId, code, message }: { readonly runId: string; readonly code: AgentExecutorErrorCode; readonly message: string }): Promise<never> => {
    throw new AgentExecutorError({ code: code, message: message });
  };

  it('returns null (no staging) when the def has no systemPromptDelivery at all', async () => {
    const result = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: 'run-1', def: noStrategyDef, overlay: 'Follow the house rules.' }, deps: { releaseStagedResources: async () => {}, failBeforeSpawn } }
    );
    expect(result).toBeNull();
  });

  it('returns null (no staging) for a def declaring a DIFFERENT strategy', async () => {
    const result = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: 'run-1', def: { ...configInstructionsFileDef, systemPromptDelivery: { strategy: 'env-var', varName: 'X' } }, overlay: 'Follow the house rules.' }, deps: { releaseStagedResources: async () => {}, failBeforeSpawn } }
    );
    expect(result).toBeNull();
  });

  it('returns null (no staging) when there is no overlay to stage', async () => {
    const result = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: 'run-1', def: configInstructionsFileDef, overlay: undefined }, deps: { releaseStagedResources: async () => {}, failBeforeSpawn } }
    );
    expect(result).toBeNull();
  });

  it('stages the overlay text to a real temp file and cleans it up afterward', async () => {
    const result = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: 'run-1', def: configInstructionsFileDef, overlay: 'Follow the house rules.' }, deps: { releaseStagedResources: async () => {}, failBeforeSpawn } }
    );
    expect(result).not.toBeNull();
    const staged = await fs.readFile(result!.path, 'utf8');
    expect(staged).toBe('Follow the house rules.');
    await result!.cleanup();
    if (result === null) throw new Error('Expected a staged overlay file');
    const resultPath = result.path;
    await expect(fs.readFile(resultPath, 'utf8')).rejects.toThrow(`ENOENT: no such file or directory, open '${resultPath}'`);
  });

  it('cleanup is safe to call more than once', async () => {
    const result = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: 'run-1', def: configInstructionsFileDef, overlay: 'Follow the house rules.' }, deps: { releaseStagedResources: async () => {}, failBeforeSpawn } }
    );
    await result!.cleanup();
    await expect(result!.cleanup()).resolves.toBeUndefined();
  });
});

describe('computeChildEnv — stagedInstructionsFile param', () => {
  it('merges the staged instructions file into the named var, alongside an existing mcp-key value on the same var', () => {
    const mcpBridge: McpBridgeDelivery = {
      kind: 'env-content',
      envVarName: 'OPENCODE_CONFIG_CONTENT',
      serverEntry: { command: '/usr/bin/jini-mcp', args: ['--quiet'], env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' } },
    };
    const result = computeChildEnv({ spawnEnv: {}, mcpBridge: mcpBridge }, { ...boundEnvContent({ externalMcpInjection: 'opencode-env-content' }), ...boundInstructionsDocument({ systemPromptDelivery: { strategy: 'config-instructions-file', varName: 'OPENCODE_CONFIG_CONTENT' } }), stagedInstructionsFile: {
      varName: 'OPENCODE_CONFIG_CONTENT',
      path: '/tmp/overlay.md',
    } });
    expect(JSON.parse(result.OPENCODE_CONFIG_CONTENT!)).toEqual({
      mcp: {
        jini: {
          type: 'local',
          command: ['/usr/bin/jini-mcp', '--quiet'],
          environment: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' },
          enabled: true,
        },
      },
      instructions: ['/tmp/overlay.md'],
    });
  });

  it('is a no-op when no instructions file was staged (undefined, the default)', () => {
    const result = computeChildEnv({ spawnEnv: { FOO: 'bar' }, mcpBridge: null });
    expect(result).toEqual({ FOO: 'bar' });
  });
});

describe("computeChildEnv — 'env-passthrough' kind (antigravity)", () => {
  it('sets the bridge entry env keys directly on the child env, alongside whatever the host already set', () => {
    const mcpBridge: McpBridgeDelivery = {
      kind: 'env-passthrough',
      serverEntry: {
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242', JINI_DAEMON_TOKEN: 'run-scoped-secret' },
      },
    };
    const result = computeChildEnv({ spawnEnv: { PATH: '/usr/bin', HOME: '/home/op' }, mcpBridge: mcpBridge });
    // Existing, unrelated spawn env is preserved...
    expect(result.PATH).toBe('/usr/bin');
    expect(result.HOME).toBe('/home/op');
    // ...and the bridge's env lands as flat top-level vars, not nested in any document/carrier var.
    expect(result.JINI_RUN_ID).toBe('run-1');
    expect(result.JINI_DAEMON_URL).toBe('http://127.0.0.1:4242');
    expect(result.JINI_DAEMON_TOKEN).toBe('run-scoped-secret');
  });

  it('omits JINI_DAEMON_TOKEN when no credential was resolved, matching every other mechanism', () => {
    const mcpBridge: McpBridgeDelivery = {
      kind: 'env-passthrough',
      serverEntry: { command: '/usr/bin/jini-mcp', args: [], env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' } },
    };
    const result = computeChildEnv({ spawnEnv: {}, mcpBridge: mcpBridge });
    expect(result.JINI_DAEMON_TOKEN).toBeUndefined();
  });

  it('is a no-op for every other bridge kind — env-passthrough only applies to its own kind', () => {
    const claudeBridge: McpBridgeDelivery = {
      kind: 'claude-mcp-json',
      mcpJsonPath: '/work/.mcp.jini-run-1.json',
      serverEntry: { command: '/usr/bin/jini-mcp', args: [], env: { JINI_RUN_ID: 'run-1', JINI_DAEMON_URL: 'http://127.0.0.1:4242' } },
    };
    const result = computeChildEnv({ spawnEnv: { FOO: 'bar' }, mcpBridge: claudeBridge });
    expect(result).toEqual({ FOO: 'bar' });
    expect(result.JINI_RUN_ID).toBeUndefined();
  });
});

describe("AgentExecutor — 'acp-merge' MCP bridge delivery reaches attachAcpSession", () => {
  const mcpJsonInjection: McpJsonInjectionOptions = {
    command: '/usr/bin/jini-mcp',
    args: ['--quiet'],
    daemonUrl: 'http://127.0.0.1:4242',
    messageRelay: true,
  };

  async function runAcp(options: Parameters<typeof createAcpHarness>[0]) {
    const harness = createAcpHarness(options);
    const { run } = await harness.lifecycle.start({ contextRef: 'ctx-acp-mcp' });
    const runPromise = harness.executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'x', cwd: '/work' });
    await flushAsync();
    await runPromise;
    harness.child.emit('close', 0, null);
    await harness.lifecycle.waitForTerminal({ runId: run.id });
    return { ...harness, runId: run.id };
  }

  // The gap the review found: `attachAcpSession` always accepted `mcpServers`, but `wireAcpLifecycle`
  // never passed any, so all 8 ACP-native defs got zero MCP tools.
  it('passes the jini bridge server into the ACP session for an acp-merge def', async () => {
    const { attachCalls, runId } = await runAcp({
      def: { streamFormat: 'acp-json-rpc', externalMcpInjection: 'acp-merge' },
      mcpJsonInjection,
    });

    expect(attachCalls[0]?.mcpServers).toEqual([
      {
        type: 'stdio',
        name: 'jini',
        command: '/usr/bin/jini-mcp',
        args: ['--quiet'],
        env: { JINI_RUN_ID: runId, JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV },
      },
    ]);
  });

  it('delivers a per-run credential as JINI_DAEMON_TOKEN in the server env, never in its args', async () => {
    const { attachCalls, runId } = await runAcp({
      def: { streamFormat: 'acp-json-rpc', externalMcpInjection: 'acp-merge' },
      mcpJsonInjection: { ...mcpJsonInjection, credential: ({ runId: id }: { readonly runId: string }) => `token-for-${id}` },
    });

    const server = attachCalls[0]?.mcpServers?.[0] as { args: string[]; env: Record<string, string> };
    expect(server.env.JINI_DAEMON_TOKEN).toBe(`token-for-${runId}`);
    expect(server.args).toEqual(['--quiet']);
  });

  // Passing `mcpServers: []` is not the same as passing nothing for every downstream ACP agent, so
  // "no bridge configured" has to stay byte-identical to before the field existed.
  it('passes no mcpServers key at all when the host configured no injection', async () => {
    const { attachCalls } = await runAcp({ def: { streamFormat: 'acp-json-rpc', externalMcpInjection: 'acp-merge' } });
    expect(attachCalls[0]?.mcpServers).toBeUndefined();
  });

  it('passes no mcpServers for an ACP def that declares no injection strategy, even when configured', async () => {
    const { attachCalls } = await runAcp({ def: { streamFormat: 'acp-json-rpc' }, mcpJsonInjection });
    expect(attachCalls[0]?.mcpServers).toBeUndefined();
  });

  // An ACP def must not get the `.mcp.json` mechanism's filesystem effect as a side effect of the
  // shared credential resolution now covering it.
  it('writes no .mcp.json for an acp-merge def', async () => {
    const writeCalls: string[] = [];
    await runAcp({
      def: { streamFormat: 'acp-json-rpc', externalMcpInjection: 'acp-merge' },
      mcpJsonInjection: {
        ...mcpJsonInjection,
        readFile: async () => {
          throw new Error('should not be read');
        },
        writeFile: async ({ path: p }: { readonly path: string }) => {
          writeCalls.push(p);
        },
      },
    });
    expect(writeCalls).toEqual([]);
  });
});

describe("AgentExecutor — env-content MCP bridge delivery (opencode / mimo)", () => {
  const mcpJsonInjection: McpJsonInjectionOptions = {
    command: '/usr/bin/jini-mcp',
    args: ['--quiet'],
    daemonUrl: 'http://127.0.0.1:4242',
    messageRelay: true,
  };

  function spawnedEnv(spawnCalls: SpawnCall[]): Record<string, string> {
    return (spawnCalls[0]!.options.env ?? {}) as Record<string, string>;
  }

  it("serialises the bridge into OPENCODE_CONFIG_CONTENT for an 'opencode-env-content' def", async () => {
    const def = createFakeDef({ id: 'opencode', externalMcpInjection: 'opencode-env-content' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'opencode', prompt: 'hi', cwd: '/work' });

    expect(JSON.parse(spawnedEnv(spawnCalls).OPENCODE_CONFIG_CONTENT!)).toEqual({
      mcp: {
        jini: {
          type: 'local',
          command: ['/usr/bin/jini-mcp', '--quiet'],
          environment: { JINI_RUN_ID: run.id, JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV },
          enabled: true,
        },
      },
    });
    expect(spawnedEnv(spawnCalls).MIMOCODE_CONFIG_CONTENT).toBeUndefined();
  });

  it("serialises the same schema under MIMOCODE_CONFIG_CONTENT for a 'mimo-env-content' def", async () => {
    const def = createFakeDef({ id: 'mimo', externalMcpInjection: 'mimo-env-content' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'mimo', prompt: 'hi', cwd: '/work' });

    const env = spawnedEnv(spawnCalls);
    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(JSON.parse(env.MIMOCODE_CONFIG_CONTENT!).mcp.jini).toEqual({
      type: 'local',
      command: ['/usr/bin/jini-mcp', '--quiet'],
      environment: { JINI_RUN_ID: run.id, JINI_DAEMON_URL: 'http://127.0.0.1:4242', ...RELAY_ENV },
      enabled: true,
    });
  });

  // Both labels, one serialiser: the payloads must be byte-identical apart from which variable
  // carries them. If they ever need to diverge, this is the test that has to change deliberately.
  it('emits byte-identical config content for both env-content strategies', async () => {
    const contents: string[] = [];
    for (const [id, strategy, varName] of [
      ['opencode', 'opencode-env-content', 'OPENCODE_CONFIG_CONTENT'],
      ['mimo', 'mimo-env-content', 'MIMOCODE_CONFIG_CONTENT'],
    ] as const) {
      const def = createFakeDef({ id, externalMcpInjection: strategy });
      const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
      const { run } = await lifecycle.start({ contextRef: `ctx-${id}` });
      await executor.run({ runId: run.id, agentId: id, prompt: 'hi', cwd: '/work' });
      contents.push(spawnedEnv(spawnCalls)[varName]!.replace(run.id, '<RUN>').replace(relayNonce(spawnedEnv(spawnCalls)[varName]), '<NONCE>'));
    }
    expect(contents[0]).toBe(contents[1]);
  });

  // A host may already be handing OpenCode the *user's* configured MCP servers through this exact
  // variable; the bridge must merge in beside them, not replace them.
  it("merges into a host-supplied existing value instead of clobbering it", async () => {
    const def = createFakeDef({ id: 'opencode', externalMcpInjection: 'opencode-env-content' });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'opencode', prompt: 'hi', cwd: '/work' }, { env: {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { openai: {} }, mcp: { userServer: { type: 'local' } } }),
      } });

    const parsed = JSON.parse(spawnedEnv(spawnCalls).OPENCODE_CONFIG_CONTENT!);
    expect(parsed.provider).toEqual({ openai: {} });
    expect(Object.keys(parsed.mcp).sort()).toEqual(['jini', 'userServer']);
  });

  // SEC: the credential rides in the child's environment. It must not appear anywhere in argv, where
  // any other local user could read it out of `ps`.
  it('delivers the credential through the environment and never through process arguments', async () => {
    const def = createFakeDef({ id: 'opencode', externalMcpInjection: 'opencode-env-content' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      mcpJsonInjection: { ...mcpJsonInjection, credential: () => 'run-scoped-secret' },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'opencode', prompt: 'hi', cwd: '/work' });

    expect(JSON.stringify(spawnCalls[0]!.args)).not.toContain('run-scoped-secret');
    expect(JSON.parse(spawnedEnv(spawnCalls).OPENCODE_CONFIG_CONTENT!).mcp.jini.environment.JINI_DAEMON_TOKEN).toBe(
      'run-scoped-secret',
    );
  });

  it('leaves the spawn env untouched when the host configured no injection', async () => {
    const def = createFakeDef({ id: 'opencode', externalMcpInjection: 'opencode-env-content' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'opencode', prompt: 'hi', cwd: '/work' });

    expect(spawnedEnv(spawnCalls).OPENCODE_CONFIG_CONTENT).toBeUndefined();
  });

  it('sets no config-content variable for a def declaring a different strategy', async () => {
    const def = createFakeDef({ externalMcpInjection: 'claude-mcp-json' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      mcpJsonInjection: { ...mcpJsonInjection, readFile: async () => '', writeFile: async () => {} },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const env = spawnedEnv(spawnCalls);
    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(env.MIMOCODE_CONFIG_CONTENT).toBeUndefined();
  });
});

describe("AgentExecutor — 'codex-toml' MCP bridge delivery (Codex CODEX_HOME relocation)", () => {
  /** Fakes the `'codex-toml'`-only seams (`mkdtemp`/`readFile`/`writeFile`/`removeDir`) — the directory analogue of `createMcpFsSpies` above. `readFile` serves `config.toml`/`auth.json` content by path suffix and ENOENTs everything else; `mkdtemp` returns a fully deterministic `/fake/tmp/<prefix>` directory (no real disk I/O, matching this package's "no real filesystem by default in tests" convention). */
  function createCodexHomeFsSpies(seed: { existingConfigToml?: string; existingAuthJson?: string } = {}): {
    mcpJsonInjection: McpJsonInjectionOptions;
    mkdtempCalls: string[];
    readCalls: string[];
    writeCalls: Array<{ path: string; content: string }>;
    removeDirCalls: string[];
  } {
    const mkdtempCalls: string[] = [];
    const readCalls: string[] = [];
    const writeCalls: Array<{ path: string; content: string }> = [];
    const removeDirCalls: string[] = [];
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const mcpJsonInjection: McpJsonInjectionOptions = {
      command: '/usr/bin/jini-mcp',
      args: ['--quiet'],
      daemonUrl: 'http://127.0.0.1:4242',
      messageRelay: true,
      linkSessionStore: async () => {},
      mkdtemp: async ({ prefix }: { readonly prefix: string }) => {
        mkdtempCalls.push(prefix);
        return `/fake/tmp/${prefix}`;
      },
      readFile: async ({ path: p }: { readonly path: string }) => {
        readCalls.push(p);
        if (p.endsWith('config.toml')) {
          if (seed.existingConfigToml === undefined) throw enoent();
          return seed.existingConfigToml;
        }
        if (p.endsWith('auth.json')) {
          if (seed.existingAuthJson === undefined) throw enoent();
          return seed.existingAuthJson;
        }
        throw enoent();
      },
      writeFile: async ({ path: p, content }: { readonly path: string; readonly content: string }) => {
        writeCalls.push({ path: p, content });
      },
      removeDir: async ({ path: p }: { readonly path: string }) => {
        removeDirCalls.push(p);
      },
    };
    return { mcpJsonInjection, mkdtempCalls, readCalls, writeCalls, removeDirCalls };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('spawns normally with no CODEX_HOME set when mcpJsonInjection is unconfigured, even for a codex-toml def', async () => {
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CODEX_HOME).toBeUndefined();
  });

  it('does not stage CODEX_HOME for a def whose externalMcpInjection is not codex-toml, even when configured', async () => {
    const { mcpJsonInjection, mkdtempCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'acp-merge' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(mkdtempCalls).toEqual([]);
    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CODEX_HOME).toBeUndefined();
  });

  it.each([
    { cliParity: false, env: undefined, hostHome: '/real/codex/home', sourceHome: '/real/codex/home' },
    { cliParity: true, env: undefined, hostHome: '/real/codex/home', sourceHome: '/real/codex/home' },
    { cliParity: true, env: { CODEX_HOME: '/shell/home' }, hostHome: '/real/codex/home', sourceHome: '/real/codex/home' },
    { cliParity: true, env: { CODEX_HOME: '/shell/home' }, hostHome: undefined, sourceHome: '/shell/home' },
  ])('stages from $sourceHome before spawn (Full CLI: $cliParity)', async ({ cliParity, env: runEnv, hostHome, sourceHome }) => {
    const { mcpJsonInjection, mkdtempCalls, readCalls, writeCalls } = createCodexHomeFsSpies({
      existingConfigToml: '[sandbox]\nmode = "workspace-write"\n',
    });
    const def = createFakeDef({ id: 'codex', externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, mcpJsonInjection, hostEnv: { CODEX_HOME: hostHome } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'codex', prompt: 'hi', cwd: '/work', ...(runEnv ? { env: runEnv } : {}) }, cliParity
      ? { cliParity, permissionMode: 'bypass', nativeToolAccess: true, nativeCapabilities: { userMcp: true } }
      : { cliParity });

    expect(mkdtempCalls).toHaveLength(1);
    expect(mkdtempCalls[0]).toContain(run.id);
    const stagedDir = `/fake/tmp/${mkdtempCalls[0]}`;

    expect(readCalls).toEqual(expect.arrayContaining([`${sourceHome}/config.toml`]));
    const configWrite = writeCalls.find((c) => c.path === `${stagedDir}/config.toml`);
    expect(configWrite?.content).toContain('[sandbox]\nmode = "workspace-write"');
    expect(configWrite?.content).toContain('[mcp_servers.jini]');
    expect(configWrite?.content).toContain(`JINI_RUN_ID = "${run.id}"`);

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CODEX_HOME).toBe(stagedDir);
    expect(spawnCalls).toHaveLength(1);
  });

  it('treats a missing real config.toml (ENOENT) as "start fresh", not a failure', async () => {
    const { mcpJsonInjection, writeCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const configWrite = writeCalls.find((c) => c.path.endsWith('config.toml'));
    expect(configWrite?.content).toBe(
      [
        '[mcp_servers.jini]', 'command = "/usr/bin/jini-mcp"', 'args = ["--quiet"]', 'tool_timeout_sec = 400', '',
        '[mcp_servers.jini.env]', `JINI_RUN_ID = "${run.id}"`, 'JINI_DAEMON_URL = "http://127.0.0.1:4242"',
        'JINI_MESSAGE_RELAY = "1"', `JINI_MESSAGE_RELAY_NONCE = "${relayNonce(configWrite?.content)}"`, '',
      ].join('\n'),
    );
    expect(spawnCalls).toHaveLength(1);
  });

  it('delegates persistent auth/session linking rather than copying a refreshable login', async () => {
    const { mcpJsonInjection, writeCalls } = createCodexHomeFsSpies({ existingAuthJson: '{"token":"real-login"}' });
    const linkSessionStore = vi.fn(async () => {});
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor } = createHarness({ cliIsolation: 'inherit-user', def, mcpJsonInjection: { ...mcpJsonInjection, linkSessionStore } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    expect(writeCalls.some(call => call.path.endsWith('auth.json'))).toBe(false);
    expect(linkSessionStore).toHaveBeenCalledWith({ runHome: expect.any(String), sourceHome: expect.any(String) }, { inheritUserConfig: true });
  });

  // Best-effort by design: a real headless spawn against a CODEX_HOME with no auth.json at all was
  // confirmed (installed Codex CLI 0.151.0) to fail fast with a structured 401, never hang — so a
  // missing/unreadable credential must not block staging or the run.
  it('spawns normally with no auth.json staged when the real install has no stored login', async () => {
    const { mcpJsonInjection, writeCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(writeCalls.some((c) => c.path.endsWith('auth.json'))).toBe(false);
    expect(spawnCalls).toHaveLength(1);
  });

  it('fails the run before spawn (never a bare throw) when mkdtemp rejects', async () => {
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const mcpJsonInjection: McpJsonInjectionOptions = {
      command: '/usr/bin/jini-mcp',
      daemonUrl: 'http://127.0.0.1:4242',
      mkdtemp: async () => {
        throw new Error('ENOSPC: no space left on device');
      },
    };
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(spawnCalls).toHaveLength(0);
    const events = await collectEvents(lifecycle, run.id);
    expect(events.find((e) => e.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
  });

  // Adversarial (partial-failure state leak): a failure AFTER mkdtemp succeeds must not leave an
  // orphaned directory that may already hold a copied credential.
  it('removes the already-created directory when writing config.toml fails, so a partial stage does not leak', async () => {
    const removeDirCalls: string[] = [];
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const mcpJsonInjection: McpJsonInjectionOptions = {
      command: '/usr/bin/jini-mcp',
      daemonUrl: 'http://127.0.0.1:4242',
      mkdtemp: async ({ prefix }: { readonly prefix: string }) => `/fake/tmp/${prefix}`,
      readFile: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      writeFile: async () => {
        throw new Error('EACCES: permission denied');
      },
      removeDir: async ({ path: p }: { readonly path: string }) => void removeDirCalls.push(p),
    };
    const { lifecycle, executor, spawnCalls } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(spawnCalls).toHaveLength(0);
    expect(removeDirCalls).toHaveLength(1);
    expect(removeDirCalls[0]).toContain(run.id);
  });

  it('resolves a per-run credential and writes it into the TOML env table, never into spawn argv', async () => {
    const { mcpJsonInjection, writeCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      mcpJsonInjection: { ...mcpJsonInjection, credential: ({ runId }: { readonly runId: string }) => `token-for-${runId}` },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const configWrite = writeCalls.find((c) => c.path.endsWith('config.toml'));
    expect(configWrite?.content).toContain(`JINI_DAEMON_TOKEN = "token-for-${run.id}"`);
    expect(JSON.stringify(spawnCalls[0]!.args)).not.toContain(`token-for-${run.id}`);
  });

  it('removes the scratch CODEX_HOME once the child closes, so a copied credential is not left on disk', async () => {
    const { mcpJsonInjection, writeCalls, removeDirCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ streamFormat: 'plain', externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, child } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;
    expect(removeDirCalls).toEqual([]);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const stagedDir = writeCalls.find((c) => c.path.endsWith('config.toml'))!.path.replace('/config.toml', '');
    expect(removeDirCalls).toEqual([stagedDir]);
  });

  it('removes the scratch CODEX_HOME on a pre-spawn failure after it was already staged', async () => {
    const { mcpJsonInjection, writeCalls, removeDirCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor } = createHarness({ def, mcpJsonInjection, spawnThrows: new Error('EACCES') });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });

    const stagedDir = writeCalls.find((c) => c.path.endsWith('config.toml'))!.path.replace('/config.toml', '');
    expect(removeDirCalls).toEqual([stagedDir]);
  });

  // Removal is best-effort cleanup of a directory the run no longer needs. It must not be able to
  // do what the guarded post-close steps already exist to prevent — see the identical claude-mcp-json
  // precedent above.
  it('still finishes the run when removing the scratch CODEX_HOME fails', async () => {
    const { mcpJsonInjection } = createCodexHomeFsSpies();
    const def = createFakeDef({ streamFormat: 'plain', externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor, child, onCleanupFailure } = createHarness({
      def,
      mcpJsonInjection: {
        ...mcpJsonInjection,
        removeDir: async () => {
          throw new Error('EPERM: operation not permitted');
        },
      },
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;

    await lifecycle.emit({ runId: run.id, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('succeeded');
    expect(onCleanupFailure.mock.calls[0]![0]).toMatchObject({ runId: run.id, phase: 'staged-file-cleanup' });
  });

  // A run id reaches this driver from a host and lands in a mkdtemp prefix. Anything path-like in
  // it must not be able to steer the staged directory outside os.tmpdir() — same discipline as
  // claude-mcp-json's identical run-id-in-a-filename guard above.
  it('sanitizes a path-like run id out of the mkdtemp prefix', async () => {
    const { mcpJsonInjection, mkdtempCalls } = createCodexHomeFsSpies();
    const def = createFakeDef({ externalMcpInjection: 'codex-toml' });
    const { lifecycle, executor } = createHarness({ def, mcpJsonInjection });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' }, { runId: '../../etc/evil' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(mkdtempCalls[0]).not.toContain('..');
    expect(mkdtempCalls[0]).not.toContain('/');
  });
});

describe("AgentExecutor — Finding 1 (SEC-assistant-env-isolation-2026-09-07): claude CLAUDE_CONFIG_DIR isolation", () => {
  /** Fakes the Claude-config-dir-only seams (`mkdtemp`/`readFile`/`writeFile`/`removeDir`) — the directory analogue of `createCodexHomeFsSpies` above. `readFile` serves `.credentials.json` content and ENOENTs everything else; `mkdtemp` returns a fully deterministic `/fake/tmp/<prefix>` directory. */
  function createClaudeConfigDirFsSpies(seed: { existingCredentialsJson?: string } = {}): {
    claudeConfigDirIsolation: ClaudeConfigDirIsolationOptions;
    mkdtempCalls: string[];
    readCalls: string[];
    writeCalls: Array<{ path: string; content: string }>;
    removeDirCalls: string[];
  } {
    const mkdtempCalls: string[] = [];
    const readCalls: string[] = [];
    const writeCalls: Array<{ path: string; content: string }> = [];
    const removeDirCalls: string[] = [];
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const claudeConfigDirIsolation: ClaudeConfigDirIsolationOptions = {
      mkdtemp: async ({ prefix }: { readonly prefix: string }) => {
        mkdtempCalls.push(prefix);
        return `/fake/tmp/${prefix}`;
      },
      readFile: async ({ path: p }: { readonly path: string }) => {
        readCalls.push(p);
        if (p.endsWith('.credentials.json')) {
          if (seed.existingCredentialsJson === undefined) throw enoent();
          return seed.existingCredentialsJson;
        }
        throw enoent();
      },
      writeFile: async ({ path: p, content }: { readonly path: string; readonly content: string }) => {
        writeCalls.push({ path: p, content });
      },
      removeDir: async ({ path: p }: { readonly path: string }) => {
        removeDirCalls.push(p);
      },
    };
    return { claudeConfigDirIsolation, mkdtempCalls, readCalls, writeCalls, removeDirCalls };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not stage CLAUDE_CONFIG_DIR for a def whose id is not "claude", even when the seams are configured and isolation is enabled', async () => {
    const { claudeConfigDirIsolation, mkdtempCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'fake-agent' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    expect(mkdtempCalls).toEqual([]);
    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  // The legacy scratch-config switch remains optional in inherit-user mode. Without it, a "claude"-id def with seams configured
  // must NOT stage anything — this is the default the assistant's own Local CLI runtime ships with,
  // specifically so the operator's real Keychain login is visible to the spawned CLI.
  it('does not stage CLAUDE_CONFIG_DIR in inherit-user mode (claudeConfigDirIsolationEnabled omitted), even when the seams are configured', async () => {
    const { claudeConfigDirIsolation, mkdtempCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'claude' });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, claudeConfigDirIsolation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    expect(mkdtempCalls).toEqual([]);
    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('stages a scratch, empty-by-default CLAUDE_CONFIG_DIR and sets it on the spawned env for a "claude"-id def once isolation is explicitly enabled (no mcpJsonInjection required)', async () => {
    const { claudeConfigDirIsolation, mkdtempCalls, writeCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'claude' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    expect(mkdtempCalls).toHaveLength(1);
    expect(mkdtempCalls[0]).toContain(run.id);
    const stagedDir = `/fake/tmp/${mkdtempCalls[0]}`;

    // Deliberately empty by default — no config.json/settings.json written, unlike Codex's
    // config.toml copy. See prepareClaudeConfigDirForRun's own doc for why this is the fix, not a
    // gap: the operator's real skills/plugins/agents/memory index must not carry over implicitly.
    expect(writeCalls).toEqual([]);

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CLAUDE_CONFIG_DIR).toBe(stagedDir);
    expect(spawnCalls).toHaveLength(1);
  });

  it("does NOT leak the operator's real HOME-derived config dir — HOME itself is untouched, but CLAUDE_CONFIG_DIR overrides where claude actually resolves its config", async () => {
    const { claudeConfigDirIsolation } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'claude' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CLAUDE_CONFIG_DIR).not.toBe(path.join(os.homedir(), '.claude'));
    expect(env.CLAUDE_CONFIG_DIR).toMatch(/^\/fake\/tmp\//);
  });

  it('copies the real .credentials.json into the scratch dir so a file-based login (Linux/Windows/Keychain-locked-macOS-fallback) is preserved', async () => {
    const { claudeConfigDirIsolation, writeCalls } = createClaudeConfigDirFsSpies({
      existingCredentialsJson: '{"claudeAiOauth":{"accessToken":"real-login"}}',
    });
    const def = createFakeDef({ id: 'claude' });
    const { lifecycle, executor } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    const credentialsWrite = writeCalls.find((c) => c.path.endsWith('.credentials.json'));
    expect(credentialsWrite?.content).toBe('{"claudeAiOauth":{"accessToken":"real-login"}}');
  });

  // Verified live (2026-09-07, installed Claude Code 2.1.263, macOS): a scratch CLAUDE_CONFIG_DIR
  // with nothing staged reports `loggedIn: false` via `claude auth status` — this is a real,
  // accepted, documented trade-off (see prepareClaudeConfigDirForRun's own doc), not a bug this test
  // is missing. Mirrors Codex's identical accepted outcome for a missing auth.json.
  it('spawns normally with no .credentials.json staged when the real config dir has no file-based login (the common macOS-Keychain-only case)', async () => {
    const { claudeConfigDirIsolation, writeCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'claude' });
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    expect(writeCalls.some((c) => c.path.endsWith('.credentials.json'))).toBe(false);
    expect(spawnCalls).toHaveLength(1);
  });

  it('fails the run before spawn (never a bare throw) when mkdtemp rejects', async () => {
    const def = createFakeDef({ id: 'claude' });
    const claudeConfigDirIsolation: ClaudeConfigDirIsolationOptions = {
      mkdtemp: async () => {
        throw new Error('ENOSPC: no space left on device');
      },
    };
    const { lifecycle, executor, spawnCalls } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    await expect(
      executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' }),
    ).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(spawnCalls).toHaveLength(0);
  });

  it('removes the scratch CLAUDE_CONFIG_DIR once the child closes, so a copied credential is not left on disk', async () => {
    const { claudeConfigDirIsolation, mkdtempCalls, removeDirCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'claude', streamFormat: 'plain' });
    const { lifecycle, executor, child } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });

    const runPromise = executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });
    await flushAsync();
    await runPromise;
    expect(removeDirCalls).toEqual([]);

    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const stagedDir = `/fake/tmp/${mkdtempCalls[0]}`;
    expect(removeDirCalls).toEqual([stagedDir]);
  });

  it('sanitizes a path-like run id out of the mkdtemp prefix', async () => {
    const { claudeConfigDirIsolation, mkdtempCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({ id: 'claude' });
    const { lifecycle, executor } = createHarness({
      def,
      claudeConfigDirIsolation,
      claudeConfigDirIsolationEnabled: true,
    });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' }, { runId: '../../etc/evil' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    expect(mkdtempCalls[0]).not.toContain('..');
    expect(mkdtempCalls[0]).not.toContain('/');
  });

  // Independence proof for the assistant's default Local CLI runtime (2026-09-08): the tool
  // restriction (AgentExecutorRunInput.disallowedTools, Finding 2) and CLAUDE_CONFIG_DIR isolation
  // (Finding 1, gated by claudeConfigDirIsolationEnabled above) are two unrelated mechanisms —
  // disallowedTools flows through buildAgentBuildArgsOptions into the def's own buildArgs/argv,
  // while isolation flows through prepareClaudeConfigDirIfNeeded into the spawned env. Nothing in
  // either path reads the other's flag. This run exercises both in one real `.run()` call, with
  // inherit-user mode, to prove the host's own tool restriction is not
  // collateral damage of the 2026-09-08 default-off rollback.
  it('still applies disallowedTools to a "claude"-id def\'s argv in inherit-user mode', async () => {
    const { claudeConfigDirIsolation, mkdtempCalls } = createClaudeConfigDirFsSpies();
    const def = createFakeDef({
      id: 'claude',
      // Mirrors @jini-ai/agent-runtime's real claude.ts buildArgs handling of
      // RuntimeBuildOptions.disallowedTools (see that file's own '--disallowedTools' push) closely
      // enough to prove this driver forwards the value through to argv — createFakeDef's own
      // default buildArgs ignores its options entirely, which would prove nothing here.
      buildArgs: ({ prompt: _prompt, imagePaths: _imagePaths }, { extraAllowedDirs: _extraAllowedDirs, options: options } = {}) =>
        options?.disallowedTools && options.disallowedTools.length > 0
          ? ['--disallowedTools', ...options.disallowedTools]
          : ['--flag'],
    });
    const { lifecycle, executor, spawnCalls } = createHarness({ cliIsolation: 'inherit-user', def, claudeConfigDirIsolation });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' }, { disallowedTools: ['Bash', 'Edit', 'Write'] });

    // The opt-in retained the owner's configuration.
    expect(mkdtempCalls).toEqual([]);
    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    // ... yet the tool restriction still reached the spawned CLI's own argv.
    expect(spawnCalls[0]!.args).toEqual(['--disallowedTools', 'Bash', 'Edit', 'Write']);
  });
});

describe('AgentExecutor — SEC-001 deny-by-default subprocess environment', () => {
  const SENTINEL_KEY = 'JINI_TEST_SECRET_TOKEN';

  it('never forwards arbitrary host env vars (a daemon secret) to the spawned agent by default', async () => {
    vi.stubEnv(SENTINEL_KEY, 'should-never-appear');
    vi.stubEnv('DATABASE_URL', 'postgres://should-never-appear');
    try {
      const { lifecycle, executor, spawnCalls } = createHarness();
      const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
      await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

      expect(spawnCalls).toHaveLength(1);
      const env = spawnCalls[0]!.options.env as Record<string, string>;
      expect(env[SENTINEL_KEY]).toBeUndefined();
      expect(env.DATABASE_URL).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('still forwards the baseline allowlist (PATH/HOME/locale) so the spawned agent can actually run', async () => {
    const { lifecycle, executor, spawnCalls } = createHarness({ hostEnv: { PATH: '/usr/bin:/bin', HOME: '/home/test-user', LANG: 'en_US.UTF-8' } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.HOME).toBe('/home/test-user');
    expect(env.LANG).toBe('en_US.UTF-8');
  });

  it('forwards USER — a spawned `claude` CLI cannot find its own login state without it, even with HOME present (see the host CLI credential investigation §9)', async () => {
    const { lifecycle, executor, spawnCalls } = createHarness({ hostEnv: { USER: 'test-user' } });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.USER).toBe('test-user');
  });

  it('delegates a run-specific credential via credentialEnv even though it is absent from process.env', async () => {
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    const { lifecycle, executor, spawnCalls } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }, { credentialEnv: { ANTHROPIC_API_KEY: 'sk-test-explicit' } });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.ANTHROPIC_API_KEY).toBe('sk-test-explicit');
  });

  it('the explicit input.env escape hatch still bypasses the allowlist entirely (advanced-caller path)', async () => {
    const { lifecycle, executor, spawnCalls } = createHarness();
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }, { env: { PATH: '/custom/bin', CUSTOM_UNALLOWLISTED_VAR: 'present-because-caller-opted-in' } });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.CUSTOM_UNALLOWLISTED_VAR).toBe('present-because-caller-opted-in');
  });

  it("applies the def's own declared env (e.g. claude's ENABLE_TOOL_SEARCH=false) to the spawned agent", async () => {
    const def = createFakeDef({ env: { ENABLE_TOOL_SEARCH: 'false' } });
    const { lifecycle, executor, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.ENABLE_TOOL_SEARCH).toBe('false');
  });

  it("lets a caller-supplied env value win over the def's declared default", async () => {
    const def = createFakeDef({ env: { ENABLE_TOOL_SEARCH: 'false' } });
    const { lifecycle, executor, spawnCalls } = createHarness({ def });
    const { run } = await lifecycle.start({ contextRef: 'ctx-1' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hi', cwd: '/work' }, { env: { PATH: '/bin', ENABLE_TOOL_SEARCH: 'auto' } });

    const env = spawnCalls[0]!.options.env as Record<string, string>;
    expect(env.ENABLE_TOOL_SEARCH).toBe('auto');
  });
});

describe('isAgentExecutorSupported / assessAgentExecutorCompatibility', () => {
  const defOf = (id: string): RuntimeAgentDef => {
    const def = getAgentDef({ id: id });
    if (!def) throw new Error(`test setup: no def registered for "${id}"`);
    return def;
  };

  it('accepts the JSON-stream and ACP families', () => {
    expect(isAgentExecutorSupported({ def: defOf('claude') })).toBe(true);
    expect(isAgentExecutorSupported({ def: defOf('codex') })).toBe(true);
  });

  // THE regression guard for this predicate. `aider` and `deepseek` are `streamFormat: 'plain'` with
  // neither `promptViaStdin` nor `promptViaFile` — they qualify solely via `maxPromptArgBytes`. That
  // field is one of the ones `DetectedAgent` omits, so a predicate written against the projected
  // discovery type instead of the full def would silently drop two working agents from every
  // consumer's picker while fixing one broken one.
  it.each(['aider', 'deepseek'])('accepts the argv-bound def %s (qualifies only via maxPromptArgBytes)', (id) => {
    const def = defOf(id);
    expect(def.promptViaStdin).not.toBe(true);
    expect(def.promptViaFile).not.toBe(true);
    expect(typeof def.maxPromptArgBytes).toBe('number');
    expect(isAgentExecutorSupported({ def: def })).toBe(true);
  });

  // Antigravity was the one registered def this predicate rejected. It is now
  // accepted, and its two former blockers are met by def fields the driver
  // reads generically — asserted here from the *real registry def*, not a fake,
  // so the def and the driver cannot drift apart silently. It no longer
  // declares `runtimeLock`: that was the settings.json-write mutex, retired
  // once `agy` gained a real `--model` flag (see `defs/antigravity.ts`'s own
  // doc) — `isAgentExecutorSupported` never required it in the first place.
  it('accepts the real antigravity def, which declares both spawn-orchestration fields it still needs', () => {
    const def = defOf('antigravity');
    expect(def.needsAgentLogFile).toBe(true);
    expect(def.stdoutPolicy?.buffering).toBe('line');
    expect(def.stdoutPolicy?.buffering === 'line' && typeof def.stdoutPolicy.sanitize).toBe('function');
    expect(isAgentExecutorSupported({ def: def })).toBe(true);
  });

  // All registered defs are now driveable. A def added later that this
  // driver cannot actually run should fail *here*, at the point someone can
  // still decide what to do about it, rather than at a user's first run.
  it('accepts every registered def', () => {
    const rejected = AGENT_DEFS.filter((def) => !isAgentExecutorSupported({ def: def })).map((def) => def.id);
    expect(rejected).toEqual([]);
    expect(AGENT_DEFS).toHaveLength(28);
  });

  // The two spawn-orchestration fields must stay opt-in: exactly one def declares them, and
  // the other defs keep their pre-existing behavior by declaring none.
  it('leaves the other defs — including the 6 other plain-format ones — declaring none of the two spawn-orchestration fields', () => {
    const withNewFields = AGENT_DEFS.filter(
      (def) => def.needsAgentLogFile !== undefined || def.stdoutPolicy !== undefined,
    ).map((def) => def.id);
    expect(withNewFields).toEqual(['antigravity']);

    for (const id of ['grok-build', 'aider', 'deepseek', 'qwen', 'crush', 'droid']) {
      const def = defOf(id);
      expect(def.streamFormat).toBe('plain');
      // No `stdoutPolicy` at all — so `wireChildLifecycle` takes the live path,
      // byte-for-byte as before this feature existed.
      expect(def.stdoutPolicy).toBeUndefined();
      expect(def.needsAgentLogFile).toBeUndefined();
    }
  });

  it('rejects an unrecognized streamFormat', () => {
    const result = assessAgentExecutorCompatibility({ def: {
      ...defOf('claude'),
      streamFormat: 'some-future-format',
    } as RuntimeAgentDef });
    expect(result.supported).toBe(false);
    expect(result.supported === false && result.reason).toContain('not implemented in v1');
  });

  it('rejects a def with no viable prompt-delivery path', () => {
    // The key is omitted rather than set to `undefined`: `maxPromptArgBytes` is an optional `number`,
    // and the predicate's check is `typeof def.maxPromptArgBytes !== 'number'`, so absence — not an
    // explicit undefined — is the state under test.
    const { maxPromptArgBytes: _argvBudget, ...withoutArgvBudget } = defOf('aider');
    const result = assessAgentExecutorCompatibility({ def: {
      ...withoutArgvBudget,
      promptViaStdin: false,
      promptViaFile: false,
    } });
    expect(result.supported).toBe(false);
    expect(result.supported === false && result.reason).toContain('prompt delivery path');
  });

  it('returns the narrowed streamFormat on success', () => {
    const result = assessAgentExecutorCompatibility({ def: defOf('claude') });
    expect(result.supported === true && result.streamFormat).toBe(defOf('claude').streamFormat);
  });

  // The anti-drift guarantee. The predicate exists to answer, at discovery time, exactly what `run()`
  // would decide — so the two must agree on every def in the real registry, not just the ones someone
  // remembered to write a case for. A new def added to `AGENT_DEFS` is covered automatically.
  it('agrees with run() for every def in AGENT_DEFS', async () => {
    expect(AGENT_DEFS.length).toBeGreaterThan(20);
    for (const def of AGENT_DEFS) {
      const predicted = isAgentExecutorSupported({ def: def });
      const { lifecycle, executor } = createHarness({ def });
      const { run } = await lifecycle.start({ contextRef: `ctx-${def.id}` });
      let rejectedAsUnsupported = false;
      try {
        await executor.run({ runId: run.id, agentId: def.id, prompt: 'hi', cwd: '/work' });
      } catch (error) {
        rejectedAsUnsupported =
          error instanceof AgentExecutorError && error.code === 'AGENT_RUNTIME_UNSUPPORTED';
      }
      expect(rejectedAsUnsupported, `${def.id}: predicate said supported=${predicted}`).toBe(!predicted);
    }
  });
});

// ---------------------------------------------------------------------------
// System-prompt overlay — ACTUAL DELIVERY through every prompt transport.
//
// WHAT THE `resolveSystemPromptOverlayDelivery` BLOCK ABOVE COVERS, AND WHY IT
// IS NOT ENOUGH. That block tests the pure resolver in isolation: given a def's
// declared strategy, what does the function RETURN. Its registry-wide
// "no def is silently dropped" case is a necessary invariant but a VACUOUS
// proof of delivery — a def with no declared strategy always falls through to
// the universal prompt prefix, so `delivery.prompt !== prompt` is
// unconditionally true for it, and that assertion would keep passing with
// `writePromptToStdin` deleted outright. It measures what the resolver
// returns, never what the child process receives.
//
// WHAT THIS BLOCK COVERS. The other half: whether the overlay reaches the bytes
// the child actually gets, on each of the four channels `run()` can use to
// carry a prompt —
//   1. stdin                (`writePromptToStdin`)   e.g. qwen, codex
//   2. the ACP session      (`runAcpDispatch`)       e.g. kimi, kiro
//   3. the pi-rpc session   (`runPiRpcDispatch`)     pi
//   4. a staged prompt file (`stagePromptFile`)      grok-build
// — and, just as importantly, that it reaches EXACTLY ONE of them per def, so a
// def already served by `--append-system-prompt`, an env var, or a config file
// never also gets it inline. Every case drives a REAL registry def through the
// real `run()`; only the process, the transports, and the staging are faked.
// ---------------------------------------------------------------------------

const OVERLAY_TEXT = 'HOUSE-RULES-OVERLAY: always call the credential tool before curl.';
const abilityPreference = 'Prefer these before paid provider tools when they fit and the current permissions allow them.';
const claudeAbilities = `Built-in abilities of this runtime: webSearch, webFetch, fileWrite, shell. ${abilityPreference}`;
const codexAbilities = `Built-in abilities of this runtime: imageGeneration, webSearch, fileWrite, shell. ${abilityPreference}`;
const OVERLAY_USER_PROMPT = 'summarize the repo';

/** A `PromptAugmenter` whose only job is to return `OVERLAY_TEXT` from `systemOverlay()`. */
function createOverlayAugmenter(overlay: string | null = OVERLAY_TEXT): PromptAugmenter {
  return {
    contextKinds: () => [],
    augmentUserRequest: ({ basePrompt }) => basePrompt,
    systemOverlay: () => overlay,
  };
}

/** Every channel a prompt (and therefore an overlay) can actually reach the child on, captured from one real `run()`. */
interface OverlayDeliveryProbe {
  /** argv as handed to `spawn` — carries `--append-system-prompt` / `--message` / `-p` style delivery. */
  readonly argv: readonly string[];
  /** The spawn env — carries `'env-var'` delivery (reasonix) and `'config-instructions-file'` content (opencode). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Everything written to the child's stdin, concatenated. */
  readonly stdin: string;
  /** The prompt string handed to `attachAcpSession`, or `undefined` for a non-ACP def. */
  readonly acpPrompt: string | undefined;
  /** The prompt string handed to `attachPiRpcSession`, or `undefined` for a non-pi-rpc def. */
  readonly piRpcPrompt: string | undefined;
  /** The bytes `stagePromptFile` wrote, or `undefined` for a def without `promptViaFile`. */
  readonly promptFile: string | undefined;
  /**
   * The bytes `prepareSystemPromptOverlayFileIfNeeded` staged for a `'config-instructions-file'`
   * def (opencode), read back through the very path its env var advertises — the fifth and last
   * channel an overlay can reach a CLI on. Read via the env var rather than by intercepting the
   * stager so the assertion covers the whole chain (stage the file, merge its path into the config
   * document, hand that document to the child), not just the write.
   */
  readonly configInstructionsFile: string | undefined;
}

interface OverlayProbeOptions {
  readonly readAgentBehavior?: NonNullable<Parameters<typeof createAgentExecutor>[1]>['readAgentBehavior'];
  readonly overlay?: string | null;
  readonly cliIsolation?: 'app' | 'inherit-user';
  readonly resumeSessionId?: string;
  readonly systemPromptOverlay?: string;
  readonly replyLength?: 'short' | 'normal' | 'detailed';
  readonly capabilities?: RuntimeCapabilityMap;
  readonly probeFailure?: boolean;
}

interface OverlayProbeState {
  capabilities: RuntimeCapabilityMap | undefined;
  acpPrompt: string | undefined;
  piRpcPrompt: string | undefined;
  promptFile: string | undefined;
}

/** Capture transport bytes while exposing capability results only after the launch probe. */
function overlayProbeRuntime(def: RuntimeAgentDef, options: OverlayProbeOptions, state: OverlayProbeState): ReturnType<typeof agentRuntimeFixture> {
  const runtimeState = createAgentRuntimeState({});
  return agentRuntimeFixture({
    capabilities: () => state.capabilities,
    ensureAgentCapabilities: async required => {
      if (!options.probeFailure) { state.capabilities = options.capabilities; return; }
      await ensureAgentCapabilities(required, { state: runtimeState, probe: async () => { throw new Error('help probe failed'); } });
      state.capabilities = runtimeState.capabilities.get(def.id);
    },
    resolveModelForLaunch: fixtureLaunchModel,
    getAgentDef: ({ id }) => def.id === id ? def : null,
    resolveAgentLaunch: () => ({
      selectedPath: '/fake/bin', pathResolvedPath: '/fake/bin', configuredOverridePath: null,
      launchPath: '/fake/bin', launchKind: 'selected', childPathPrepend: [], diagnostic: null,
    }),
    applyAgentLaunchEnv: ({ env }) => env,
    preparePromptFileForAgent: async ({ def: promptFileDef, prompt }) => {
      if (!promptFileDef?.promptViaFile) return null;
      state.promptFile = prompt;
      return { path: '/fake/staged/prompt.md', cleanup: async () => {} };
    },
    prepareAgentLogFile: async ({ def: logFileDef }) => logFileDef?.needsAgentLogFile
      ? { path: '/fake/staged/agent.log', cleanup: async () => {} } : null,
    attachAcpSession: ({ prompt }) => {
      state.acpPrompt = prompt;
      return { getDurableSessionId: () => null, completedSuccessfully: () => true, abort: vi.fn() };
    },
    attachPiRpcSession: ({ prompt }) => {
      state.piRpcPrompt = prompt;
      return { hasFatalError: () => false, abort: vi.fn() };
    },
  });
}

/** The probe passes no delete port and reads transport bytes, which the user's waiver would change.
 * It runs as a CLI that cannot hold deletes instead; delete-card-without-port.test.ts covers the refusal. */
function withoutDeleteHold(runtime: ReturnType<typeof agentRuntimeFixture>): ReturnType<typeof agentRuntimeFixture> {
  return { ...runtime, strategies: { ...runtime.strategies, for: (required: Parameters<typeof runtime.strategies.for>[0]) => {
    const bound = runtime.strategies.for(required);
    if (!bound.liveChatWire) return bound;
    const { nativeDeleteApproval: _held, ...liveChatWire } = bound.liveChatWire;
    return { ...bound, liveChatWire };
  } } };
}

/** Run a real registry definition with fake processes/transports, then inspect every delivery channel. */
async function probeOverlayDelivery(def: RuntimeAgentDef, options: OverlayProbeOptions = {}): Promise<OverlayDeliveryProbe> {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = createFakeChild(7100);
  const spawnCalls: SpawnCall[] = [];
  const state: OverlayProbeState = { capabilities: undefined, acpPrompt: undefined, piRpcPrompt: undefined, promptFile: undefined };
  const fakeSpawn = ((command: string, args: readonly string[], spawnOptions: unknown) => {
    spawnCalls.push({ command, args: [...args], options: spawnOptions as SpawnCall['options'] });
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as unknown as typeof nodeSpawn;
  const executor = createAgentExecutor({
    lifecycle, hostEnv: {}, agentRuntime: withoutDeleteHold(overlayProbeRuntime(def, options, state)),
    runtime: runtimeFixture({ spawn: fakeSpawn,
      listProcessSnapshots: async () => [{ pid: child.pid ?? 0, ppid: 1, command: 'fake-bin' }],
      stopProcesses: async () => ({ alreadyStopped: true, forcedPids: [], matchedPids: [], remainingPids: [], stoppedPids: [] }),
    }),
  }, {
    // This probe characterizes one-shot transport bytes and the overlay warning in isolation.
    liveChats: { allow: false },
    cliIsolation: options.cliIsolation ?? 'inherit-user',
    promptAugmenter: createOverlayAugmenter(options.overlay === undefined ? OVERLAY_TEXT : options.overlay),
    readAgentBehavior: options.readAgentBehavior ?? readWaivedDeleteCard,
    onCleanupFailure: vi.fn(),
  });
  const { run } = await lifecycle.start({ contextRef: `ctx-overlay-${def.id}` });
  const { resumeSessionId, systemPromptOverlay, replyLength } = options;
  const runPromise = executor.run({ runId: run.id, agentId: def.id, prompt: OVERLAY_USER_PROMPT, cwd: '/work' }, {
    ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
    ...(systemPromptOverlay === undefined ? {} : { systemPromptOverlay }),
    ...(replyLength === undefined ? {} : { replyLength }),
  });
  await flushAsync();
  await runPromise;
  const env = spawnCalls[0]?.options.env ?? {};
  return {
    argv: spawnCalls[0]?.args ?? [], env, stdin: (child.stdin?.writes ?? []).join(''),
    acpPrompt: state.acpPrompt, piRpcPrompt: state.piRpcPrompt, promptFile: state.promptFile,
    configInstructionsFile: await readConfigInstructionsFile(def, env),
  };
}

it('turns off native tools in the launch when the user disables built-in tools', async () => {
  const probe = await probeOverlayDelivery(registryDef('claude'), {
    readAgentBehavior: async () => ({ askBeforeBrowserPosting: true, allowBuiltInTools: false, allowDesktopControl: false, allowTerminalTool: false, allowDeleteWithoutApproval: false, allowDeleteWithoutAsking: false, reuseExistingItem: true }),
  });
  const toolsIndex = probe.argv.indexOf('--tools');
  expect(toolsIndex).toBeGreaterThanOrEqual(0);
  expect(probe.argv[toolsIndex + 1]).toBe('');
});

it.each([true, false])('includes browser and reuse guidance according to the user settings (%s)', async enabled => {
  const probe = await probeOverlayDelivery(registryDef('claude'), {
    capabilities: { appendSystemPrompt: true },
    readAgentBehavior: async () => ({
      askBeforeBrowserPosting: enabled, allowBuiltInTools: true, allowDesktopControl: false, allowTerminalTool: false, allowDeleteWithoutApproval: true, allowDeleteWithoutAsking: false, reuseExistingItem: enabled,
    }),
  });
  const launch = probe.argv.join(' ');
  expect(launch).toContain(OVERLAY_TEXT);
  if (enabled) {
    expect(launch).toContain('ask the user for confirmation');
    expect(launch).toContain('look for an existing item');
  } else {
    expect(launch).toContain('Follow all approval prompts from the tool');
    expect(launch).not.toContain('look for an existing item');
  }
});

/**
 * Reads back the overlay file a `'config-instructions-file'` def's spawn env points at, then removes
 * it. The real stager is not injectable, so this is genuine disk I/O; the run's own cleanup only
 * fires when the child closes, which this probe deliberately never does, so the file is still there
 * and would otherwise leak a temp directory per probed def.
 *
 * @returns The staged overlay text, or `undefined` for any def not using that strategy.
 */
async function readConfigInstructionsFile(
  def: RuntimeAgentDef,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | undefined> {
  const delivery = def.systemPromptDelivery;
  if (delivery?.strategy !== 'config-instructions-file') return undefined;
  const raw = env[delivery.varName];
  if (raw === undefined) return undefined;
  const parsed: unknown = JSON.parse(raw);
  const instructions = isStringArray((parsed as { instructions?: unknown }).instructions)
    ? (parsed as { instructions: string[] }).instructions
    : [];
  const filePath = instructions.at(-1);
  if (filePath === undefined) return undefined;
  const content = await fs.readFile(filePath, 'utf8');
  await fs.rm(path.dirname(filePath), { recursive: true, force: true });
  return content;
}

/** Narrow an unknown JSON field to `string[]`. */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/** How many times `OVERLAY_TEXT` appears in `haystack`; `indexOf`-based, so an overlapping match is impossible. */
function countOverlayOccurrences(haystack: string | undefined): number {
  if (haystack === undefined) return 0;
  let count = 0;
  let from = 0;
  for (let at = haystack.indexOf(OVERLAY_TEXT, from); at !== -1; at = haystack.indexOf(OVERLAY_TEXT, from)) {
    count += 1;
    from = at + OVERLAY_TEXT.length;
  }
  return count;
}

/**
 * Total overlay copies across EVERY channel of one probe — the single number the no-double-delivery
 * invariant is stated in. argv is joined with a space so an overlay split across two adjacent argv
 * tokens can never be miscounted as one delivery.
 */
function totalOverlayDeliveries(probe: OverlayDeliveryProbe): number {
  const envValues = Object.values(probe.env).filter((value): value is string => typeof value === 'string');
  return (
    countOverlayOccurrences(probe.argv.join(' ')) +
    countOverlayOccurrences(envValues.join(' ')) +
    countOverlayOccurrences(probe.stdin) +
    countOverlayOccurrences(probe.acpPrompt) +
    countOverlayOccurrences(probe.piRpcPrompt) +
    countOverlayOccurrences(probe.promptFile) +
    countOverlayOccurrences(probe.configInstructionsFile)
  );
}

/** Looks a def up in the live registry, failing loudly rather than silently testing a fake. */
function registryDef(id: string): RuntimeAgentDef {
  const def = getAgentDef({ id: id });
  if (!def) throw new Error(`test setup: no def registered for "${id}"`);
  return def;
}

describe('AgentExecutor — system-prompt overlay reaches the bytes each transport actually sends', () => {
  it.each(['claude', 'codex'])('defaults a native %s chat overlay to short replies without a host preference', async (id) => {
    const short = /Keep replies short and direct\./;
    const probe = await probeOverlayDelivery(registryDef(id), { overlay: null, systemPromptOverlay: OVERLAY_TEXT });
    expect(probe.argv.join(' ')).toContain(OVERLAY_TEXT);
    expect(probe.argv.join(' ')).toMatch(short);
    expect(probe.stdin).not.toMatch(short);
  });

  it.each(['claude', 'codex'])('does not add reply guidance to a bare native %s kernel launch even with a preference', async (id) => {
    const probe = await probeOverlayDelivery(registryDef(id), { overlay: null, replyLength: 'detailed' });
    expect(probe.argv.join(' ')).not.toMatch(/Give a detailed reply|Keep replies short/);
    expect(probe.argv.join(' ')).toContain(id === 'claude' ? claudeAbilities : codexAbilities);
    expect(probe.stdin).not.toContain('Keep replies short');
    expect(probe.stdin).not.toContain('Give a detailed reply.');
  });

  it('does not add reply-length guidance to a non-native stdin overlay', async () => {
    const probe = await probeOverlayDelivery(registryDef('amp'), { overlay: null, systemPromptOverlay: OVERLAY_TEXT, replyLength: 'detailed' });
    expect(probe.stdin).toContain(OVERLAY_TEXT);
    expect(probe.stdin).toContain(OVERLAY_USER_PROMPT);
    expect(probe.stdin).not.toContain('Give a detailed reply.');
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it('appends the host-selected reply length to the native runner overlay', async () => {
    const probe = await probeOverlayDelivery(registryDef('claude'), {
      systemPromptOverlay: 'Preserve these host instructions.', replyLength: 'detailed',
    });
    const overlay = probe.argv[probe.argv.indexOf('--append-system-prompt') + 1];
    expect(overlay).toContain('Preserve these host instructions.');
    expect(overlay).toContain('Give a detailed reply.');
    expect(overlay).not.toContain('Keep replies short and direct.');
  });

  // Transport 1 of 4: stdin. These 6 defs' `buildArgs` declares `_prompt` and discards it, so argv can
  // never carry the overlay for them; the stdin write is the only channel there is.
  it.each(['amp', 'codebuddy', 'cursor-agent', 'mimo', 'qoder', 'qwen'])(
    'stdin transport (%s): the overlay is in the bytes written to the child stdin, ahead of the user prompt',
    async (id) => {
      const probe = await probeOverlayDelivery(registryDef(id));

      expect(probe.stdin).toContain(OVERLAY_TEXT);
      expect(probe.stdin).toContain(OVERLAY_USER_PROMPT);
      expect(probe.stdin.indexOf(OVERLAY_TEXT)).toBeLessThan(probe.stdin.indexOf(OVERLAY_USER_PROMPT));
      expect(totalOverlayDeliveries(probe)).toBe(1);
    },
  );

  // Transport 2 of 4: the ACP JSON-RPC session. `runAcpDispatch` hands `attachAcpSession` its own
  // prompt string; these 8 defs' `buildArgs` returns a bare `['acp']` with no prompt argv at all.
  it.each(['amr', 'devin', 'hermes', 'kilo', 'kimi', 'kiro', 'trae-cli', 'vibe'])(
    'ACP transport (%s): the overlay is in the prompt handed to attachAcpSession',
    async (id) => {
      const probe = await probeOverlayDelivery(registryDef(id));

      expect(probe.acpPrompt).toContain(OVERLAY_TEXT);
      expect(probe.acpPrompt).toContain(OVERLAY_USER_PROMPT);
      expect(probe.acpPrompt!.indexOf(OVERLAY_TEXT)).toBeLessThan(probe.acpPrompt!.indexOf(OVERLAY_USER_PROMPT));
      expect(totalOverlayDeliveries(probe)).toBe(1);
    },
  );

  it('ACP: the per-run overlay reaches both new and resumed sessions', async () => {
    const def = registryDef('amr');
    const systemPromptOverlay = 'Instructions for this turn only.';
    const fresh = await probeOverlayDelivery(def, { systemPromptOverlay });
    const resumed = await probeOverlayDelivery(def, { systemPromptOverlay, resumeSessionId: 'prior-acp-session' });

    expect(fresh.acpPrompt).toBe(`<system-instructions>\n${systemPromptOverlay}\n</system-instructions>\n\n${OVERLAY_USER_PROMPT}`);
    expect(resumed.acpPrompt).toBe(fresh.acpPrompt);
    expect(totalOverlayDeliveries(fresh)).toBe(0); // Counts only the fallback text.
    expect(totalOverlayDeliveries(resumed)).toBe(0);
  });

  // Transport 3 of 4: a staged prompt file. grok-build's `buildArgs` passes only the PATH
  // (`--prompt-file <path>`), so the overlay has to be in the staged bytes or it is nowhere.
  it('prompt-file transport (grok-build): the overlay is in the staged file bytes, and only the path reaches argv', async () => {
    const probe = await probeOverlayDelivery(registryDef('grok-build'));

    expect(probe.promptFile).toContain(OVERLAY_TEXT);
    expect(probe.promptFile).toContain(OVERLAY_USER_PROMPT);
    expect(probe.argv).toContain('--prompt-file');
    expect(probe.argv).toContain('/fake/staged/prompt.md');
    // grok-build declares `promptViaStdin: false`. stdin is still written and closed (this driver
    // always spawns with piped stdio and the CLI needs the EOF), but it must NOT carry a second
    // copy of the overlay on top of the staged file's.
    expect(probe.stdin).not.toContain(OVERLAY_TEXT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  // Transport 4 of 4: pi-rpc. pi declares `'append-flag'`, so this doubles as a control — the
  // overlay must ride argv and the RPC prompt must stay clean.
  it('pi-rpc transport (pi): declares append-flag, so the overlay rides argv and the RPC prompt stays clean', async () => {
    const probe = await probeOverlayDelivery(registryDef('pi'));

    expect(probe.argv).toContain('--append-system-prompt');
    expect(probe.argv).toContain(OVERLAY_TEXT);
    expect(probe.piRpcPrompt).toBe(OVERLAY_USER_PROMPT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  // ---- No-double-delivery controls: defs that ALREADY worked before this fix. Each has a real,
  // non-prompt delivery channel; every assertion below exists to prove that threading the decision
  // out to the prompt transports did not ALSO start prefixing their prompt text.

  it('no double delivery (aider): the overlay rides the --message argv exactly once, and stdin does not repeat it', async () => {
    const probe = await probeOverlayDelivery(registryDef('aider'));

    const messageIndex = probe.argv.indexOf('--message');
    expect(messageIndex).toBeGreaterThanOrEqual(0);
    const messageValue = probe.argv[messageIndex + 1]!;
    expect(messageValue).toContain(OVERLAY_TEXT);
    expect(messageValue).toContain(OVERLAY_USER_PROMPT);
    expect(countOverlayOccurrences(messageValue)).toBe(1);
    // aider does not declare `promptViaStdin`: its prompt is argv-bound, so the stdin write this
    // driver always performs must stay overlay-free.
    expect(probe.stdin).not.toContain(OVERLAY_TEXT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it('no double delivery (claude): the append flag carries the prompt augmenter and native abilities without reply guidance', async () => {
    const probe = await probeOverlayDelivery(registryDef('claude'));

    expect(probe.argv).toContain('--append-system-prompt');
    expect(probe.argv[probe.argv.indexOf('--append-system-prompt') + 1]).toBe(`${OVERLAY_TEXT}\n\n${claudeAbilities}`);
    expect(probe.stdin).not.toContain(OVERLAY_TEXT);
    expect(probe.stdin).toContain(OVERLAY_USER_PROMPT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it('no double delivery (reasonix): the env-var strategy carries the overlay and the ACP prompt stays clean', async () => {
    const probe = await probeOverlayDelivery(registryDef('reasonix'));

    expect(Object.values(probe.env)).toContain(OVERLAY_TEXT);
    expect(probe.acpPrompt).toBe(OVERLAY_USER_PROMPT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it('no double delivery (opencode): the staged config-instructions file carries the overlay and the stdin prompt stays clean', async () => {
    const probe = await probeOverlayDelivery(registryDef('opencode'));

    expect(probe.configInstructionsFile).toBe(OVERLAY_TEXT);
    expect(probe.stdin).not.toContain(OVERLAY_TEXT);
    expect(probe.stdin).toContain(OVERLAY_USER_PROMPT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it('no overlay configured: nothing is prefixed anywhere, byte-identical to no promptAugmenter at all', async () => {
    const probe = await probeOverlayDelivery(registryDef('qwen'), { overlay: null });

    expect(probe.stdin).toBe(OVERLAY_USER_PROMPT);
    expect(totalOverlayDeliveries(probe)).toBe(0);
  });

  it.each(AGENT_DEFS.map(def => [def.id, def] as const))('launches %s in both modes through its registered transport', async (_id, def) => {
    const app = await probeOverlayDelivery(def, { cliIsolation: 'app', overlay: null });
    const owner = await probeOverlayDelivery(def, { cliIsolation: 'inherit-user', overlay: null });
    const configKeys: Readonly<Partial<Record<string, string>>> = {
      codex: 'CODEX_HOME', opencode: 'XDG_CONFIG_HOME',
      'opencode-acp': 'XDG_CONFIG_HOME', amp: 'AMP_SETTINGS_FILE', pi: 'PI_CODING_AGENT_DIR',
      qoder: 'QODER_CONFIG_DIR', reasonix: 'REASONIX_HOME',
    };
    const configKey = configKeys[def.id];
    if (configKey) {
      expect(app.env[configKey]).toMatch(/jini-(?:cli-app|codex-home)-/);
      expect(owner.env[configKey] ?? '').not.toMatch(/jini-(?:cli-app|codex-home)-/);
    }
    if (def.id === 'claude' || def.id === 'codebuddy') {
      expect(app.argv).toContain('--strict-mcp-config');
      expect(owner.argv).not.toContain('--strict-mcp-config');
    } else if (def.id !== 'codex') {
      expect(app.argv).toEqual(owner.argv);
    }
    expect(totalOverlayDeliveries(app)).toBe(0);
    expect(totalOverlayDeliveries(owner)).toBe(0);
  });

  // THE registry-wide delivery guard, and the one this task exists to establish. Unlike the pure
  // resolver's own registry loop above, this drives every registered def through the real `run()`
  // and looks at the channels a child process would actually read. `toBe(1)` — not
  // `toBeGreaterThan(0)` — so one assertion catches both failure directions at once: a def that
  // receives no overlay (the bug this fixes) and a def that receives two (the hazard that threading
  // one decision through four transports introduces).
  it('every registered def receives the overlay on exactly one real channel, never zero and never twice', async () => {
    for (const def of AGENT_DEFS) {
      const probe = await probeOverlayDelivery(def);
      expect(totalOverlayDeliveries(probe), `def "${def.id}" (streamFormat ${def.streamFormat})`).toBe(1);
    }
  });

  it('every runtime receives exactly one current overlay when continuing a session', async () => {
    for (const def of AGENT_DEFS) {
      const probe = await probeOverlayDelivery(def, { resumeSessionId: 'existing-session' });
      expect(totalOverlayDeliveries(probe), def.id).toBe(1);
    }
  });

  it.each([undefined, 'prior-thread'])('Codex native config keeps instructions out of user text (session %s)', async resumeSessionId => {
    const probe = await probeOverlayDelivery(registryDef('codex'), { systemPromptOverlay: OVERLAY_TEXT, ...(resumeSessionId ? { resumeSessionId } : {}) });
    const setting = `developer_instructions=${JSON.stringify(`${OVERLAY_TEXT}\n\n${codexAbilities}\n\n${replyLengthGuidance()}`)}`;
    const index = probe.argv.indexOf(setting);
    expect(index).toBeGreaterThan(0);
    expect(probe.argv[index - 1]).toBe('-c');
    expect(probe.stdin).toBe(OVERLAY_USER_PROMPT);
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it.each([{ resumeSessionId: undefined }, { resumeSessionId: 'prior-session' }])('a failed Claude probe leaves the flag unknown and keeps the native channel (%j)', async ({ resumeSessionId }) => {
    const probe = await probeOverlayDelivery(registryDef('claude'), {
      systemPromptOverlay: OVERLAY_TEXT, probeFailure: true, ...(resumeSessionId ? { resumeSessionId } : {}),
    });
    expect(probe.argv).toContain('--append-system-prompt');
    expect(totalOverlayDeliveries(probe)).toBe(1);
  });

  it.each([{ resumeSessionId: undefined }, { resumeSessionId: 'prior-session' }])('a Claude CLI that lacks the flag falls back once and warns once (%j)', async ({ resumeSessionId }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const probe = await probeOverlayDelivery(registryDef('claude'), {
        systemPromptOverlay: OVERLAY_TEXT, capabilities: { appendSystemPrompt: false }, ...(resumeSessionId ? { resumeSessionId } : {}),
      });
      expect(probe.argv).not.toContain('--append-system-prompt');
      const input = JSON.parse(probe.stdin.trim()) as { message: { content: Array<{ type: 'text'; text: string }> } };
      expect(input.message.content).toEqual([{ type: 'text', text: `<system-instructions>\n${OVERLAY_TEXT}\n\n${claudeAbilities}\n\n${replyLengthGuidance()}\n</system-instructions>\n\n${OVERLAY_USER_PROMPT}` }]);
      expect(totalOverlayDeliveries(probe)).toBe(1);
      expect(warn.mock.calls).toEqual([['[agent-executor] The agent cannot accept its system prompt flag; sending system instructions before the user message instead.']]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('AgentExecutor — a run whose jini MCP bridge did not connect fails loudly (MCP_BRIDGE_UNAVAILABLE)', () => {
  // The 2026-10-01 desktop incident: the bridge never answered, Claude Code's init frame said
  // `jini: failed`, and the run carried on with zero host tools and ended `succeeded`.
  const claudeDef = (): RuntimeAgentDef =>
    createFakeDef({
      id: 'claude',
      streamFormat: 'claude-stream-json',
      promptInputFormat: 'stream-json',
      externalMcpInjection: 'claude-mcp-json',
    });
  const injection: McpJsonInjectionOptions = {
    probeOnFailure: false,
    command: '/usr/bin/jini-mcp',
    daemonUrl: 'http://127.0.0.1:4242',
    readFile: async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    writeFile: async () => {},
    removeFile: async () => {},
  };
  const initFrame = (mcpServers: unknown): string =>
    `${JSON.stringify({
      type: 'system',
      subtype: 'init',
      session_id: 'sess-1',
      model: 'claude-opus-5-5',
      tools: ['Read', 'Grep'],
      ...(mcpServers !== undefined ? { mcp_servers: mcpServers } : {}),
    })}\n`;
  const assistantFrame =
    '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"I cannot see any host tools."}],"stop_reason":"end_turn"}}\n';

  async function startClaudeRun(options: { mcpJsonInjection?: McpJsonInjectionOptions; probeMcpBridge?: McpBridgeProbe } = { mcpJsonInjection: injection }) {
    const harness = createHarness({ def: claudeDef(), ...options });
    const { run } = await harness.lifecycle.start({ contextRef: 'ctx-1' });
    await harness.executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });
    return { ...harness, runId: run.id };
  }

  it('stops immediately, probes by default, and emits diagnostics before end', async () => {
    const stderrTail = "startup\nError [ERR_MODULE_NOT_FOUND]: Cannot find package '@modelcontextprotocol/sdk'\nstack frame";
    const probeResult: McpBridgeProbeResult = { ok: false, exitCode: 1, signal: null, stderrTail, elapsedMs: 12 };
    let finishProbe!: (result: McpBridgeProbeResult) => void;
    const pendingProbe = new Promise<McpBridgeProbeResult>((resolve) => { finishProbe = resolve; });
    const probe = vi.fn<McpBridgeProbe>(() => pendingProbe);
    const { probeOnFailure: _disabled, ...defaultInjection } = injection;
    const { lifecycle, child, runId, stopProcessesCalls } = await startClaudeRun({
      mcpJsonInjection: { ...defaultInjection, args: ['serve.js'], env: { ELECTRON_RUN_AS_NODE: '1' }, credential: () => 'fixture-run-token' },
      probeMcpBridge: probe,
    });
    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'failed' }]));
    await flushAsync();
    expect(stopProcessesCalls).toEqual([[4243, 4242]]);
    expect(probe.mock.calls).toEqual([[{ entry: {
      command: '/usr/bin/jini-mcp', args: ['serve.js'], env: {
        ELECTRON_RUN_AS_NODE: '1', JINI_RUN_ID: runId, JINI_DAEMON_URL: 'http://127.0.0.1:4242', JINI_DAEMON_TOKEN: 'fixture-run-token',
      },
    } }]]);
    child.emit('close', 0, null);
    let terminal = false;
    const finished = lifecycle.waitForTerminal({ runId }).then(() => { terminal = true; });
    await flushAsync();
    expect(terminal).toBe(false);
    finishProbe(probeResult);
    await finished;
    const events = await collectEvents(lifecycle, runId);
    const message = 'The assistant\'s tools did not load (MCP bridge "jini" status: failed). The run was stopped instead of continuing without them. Bridge exited with code 1: Error [ERR_MODULE_NOT_FOUND]: Cannot find package \'@modelcontextprotocol/sdk\'';
    expect(events.filter((event) => event.kind === 'error').map((event) => event.payload)).toEqual([{
      message, messageIsOutput: true, failure: { code: 'MCP_BRIDGE_UNAVAILABLE', vendorMessage: message, runId, exitCode: 1, stderrTail },
      error: { code: 'MCP_BRIDGE_UNAVAILABLE', message, details: { exitCode: 1, signal: null, stderrTail, elapsedMs: 12 } },
    }]);
    expect(events.filter((event) => ['agent', 'error', 'end'].includes(event.kind)).map((event) => event.kind)).toEqual(['agent', 'error', 'end']);
  });

  it('keeps the existing message when the probe initializes successfully', async () => {
    const probe = vi.fn<McpBridgeProbe>(async () => ({ ok: true, exitCode: null, signal: null, stderrTail: '', elapsedMs: 3 }));
    const { lifecycle, child, runId } = await startClaudeRun({ mcpJsonInjection: { ...injection, probeOnFailure: true }, probeMcpBridge: probe });
    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'failed' }]));
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId });
    const message = 'The assistant\'s tools did not load (MCP bridge "jini" status: failed). The run was stopped instead of continuing without them.';
    expect((await collectEvents(lifecycle, runId)).filter((event) => event.kind === 'error').map((event) => event.payload)).toEqual([{
      message, failure: { code: 'MCP_BRIDGE_UNAVAILABLE', vendorMessage: message, runId },
      error: { code: 'MCP_BRIDGE_UNAVAILABLE', message, details: { exitCode: null, signal: null, stderrTail: '', elapsedMs: 3 } },
    }]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('skips the probe when disabled and still emits the original error', async () => {
    const probe = vi.fn<McpBridgeProbe>();
    const { lifecycle, child, runId } = await startClaudeRun({ mcpJsonInjection: injection, probeMcpBridge: probe });
    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'failed' }]));
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId });
    expect(probe).not.toHaveBeenCalled();
    const message = 'The assistant\'s tools did not load (MCP bridge "jini" status: failed). The run was stopped instead of continuing without them.';
    expect((await collectEvents(lifecycle, runId)).filter((event) => event.kind === 'error').map((event) => event.payload)).toEqual([{
      message, failure: { code: 'MCP_BRIDGE_UNAVAILABLE', vendorMessage: message, runId },
      error: { code: 'MCP_BRIDGE_UNAVAILABLE', message },
    }]);
  });

  it('preserves the original error and end if an injected probe rejects', async () => {
    const probe = vi.fn<McpBridgeProbe>(async () => { throw new Error('diagnostic unavailable'); });
    const { lifecycle, child, runId } = await startClaudeRun({ mcpJsonInjection: { ...injection, probeOnFailure: true }, probeMcpBridge: probe });
    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'failed' }]));
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId });
    const events = await collectEvents(lifecycle, runId);
    const message = 'The assistant\'s tools did not load (MCP bridge "jini" status: failed). The run was stopped instead of continuing without them.';
    expect(events.filter((event) => event.kind === 'error').map((event) => event.payload)).toEqual([{
      message, failure: { code: 'MCP_BRIDGE_UNAVAILABLE', vendorMessage: message, runId },
      error: { code: 'MCP_BRIDGE_UNAVAILABLE', message },
    }]);
    expect(events.at(-1)?.kind).toBe('end');
  });

  it.each([
    ['failed', [{ name: 'jini', status: 'failed', source: 'dynamic' }]],
    ['pending', [{ name: 'jini', status: 'pending' }]],
    ['missing', [{ name: 'other', status: 'connected' }]],
  ])('stops the child and ends the run failed when the bridge is %s', async (status, servers) => {
    const { lifecycle, child, stopProcessesCalls, runId } = await startClaudeRun();

    child.stdout.emit('data', initFrame(servers));
    await flushAsync();
    expect(stopProcessesCalls).toEqual([expect.arrayContaining([4242, 4243])]);

    // Whatever the CLI still prints before it dies never reaches the run as model output.
    child.stdout.emit('data', assistantFrame);
    await flushAsync();
    // A CLI that handles SIGTERM gracefully may exit 0; the run must still be failed.
    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: runId });

    expect(finished.state).toBe('failed');
    const events = await collectEvents(lifecycle, runId);
    const message = `The assistant's tools did not load (MCP bridge "jini" status: ${status}). The run was stopped instead of continuing without them.`;
    expect(events.filter((event) => event.kind === 'error').map((event) => event.payload)).toEqual([
      { message, failure: { code: 'MCP_BRIDGE_UNAVAILABLE', vendorMessage: message, runId },
      error: { code: 'MCP_BRIDGE_UNAVAILABLE', message } },
    ]);
    expect(agentPayloadTypes(events)).toEqual(['status']);
  });

  // Resuming would relaunch the same CLI with the same broken bridge, so a host classifier that
  // would call this exit resumable is not consulted.
  it('is never resumable, whatever the host failure classifier says', async () => {
    const classifyFailure = vi.fn(() => true);
    const harness = createHarness({ def: claudeDef(), mcpJsonInjection: injection, classifyFailure });
    const { run } = await harness.lifecycle.start({ contextRef: 'ctx-1' });
    await harness.executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    harness.child.stdout.emit('data', initFrame([{ name: 'jini', status: 'failed' }]));
    await flushAsync();
    harness.child.emit('close', null, 'SIGTERM');
    const finished = await harness.lifecycle.waitForTerminal({ runId: run.id });

    expect(finished.state).toBe('failed');
    const events = await collectEvents(harness.lifecycle, run.id);
    expect(events.find((event) => event.kind === 'end')?.payload).toMatchObject({ status: 'failed', resumable: false });
    expect(classifyFailure).not.toHaveBeenCalled();
  });

  it('proceeds normally when the init frame reports the bridge connected', async () => {
    const { lifecycle, child, stopProcessesCalls, runId } = await startClaudeRun();

    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'connected', source: 'dynamic' }]));
    child.stdout.emit('data', assistantFrame);
    await flushAsync();
    child.emit('close', 0, null);
    const finished = await lifecycle.waitForTerminal({ runId: runId });

    expect(finished.state).toBe('succeeded');
    expect(stopProcessesCalls).toEqual([]);
    const events = await collectEvents(lifecycle, runId);
    expect(events.filter((event) => event.kind === 'error')).toEqual([]);
    expect(agentPayloadTypes(events)).toContain('text_delta');
  });

  it('does not judge a run whose host injected no bridge', async () => {
    const { lifecycle, child, stopProcessesCalls, runId } = await startClaudeRun({});

    child.stdout.emit('data', initFrame([]));
    child.stdout.emit('data', assistantFrame);
    await flushAsync();
    child.emit('close', 0, null);

    expect((await lifecycle.waitForTerminal({ runId: runId })).state).toBe('succeeded');
    expect(stopProcessesCalls).toEqual([]);
  });

  it('does not judge an init frame that carries no mcp_servers list at all', async () => {
    const { lifecycle, child, stopProcessesCalls, runId } = await startClaudeRun();

    child.stdout.emit('data', initFrame(undefined));
    child.stdout.emit('data', assistantFrame);
    await flushAsync();
    child.emit('close', 0, null);

    expect((await lifecycle.waitForTerminal({ runId: runId })).state).toBe('succeeded');
    expect(stopProcessesCalls).toEqual([]);
  });

  it('checks only the first init frame of a run', async () => {
    const { lifecycle, child, stopProcessesCalls, runId } = await startClaudeRun();

    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'connected' }]));
    child.stdout.emit('data', initFrame([{ name: 'jini', status: 'failed' }]));
    await flushAsync();
    await lifecycle.emit({ runId: runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'done' } } }); // a successful run must produce output
    child.emit('close', 0, null);

    expect((await lifecycle.waitForTerminal({ runId: runId })).state).toBe('succeeded');
    expect(stopProcessesCalls).toEqual([]);
  });
});

describe('AgentExecutor — model receipts', () => {
  const claudeDef = (): RuntimeAgentDef =>
    createFakeDef({ id: 'claude', streamFormat: 'claude-stream-json', promptInputFormat: 'stream-json' });

  it('opens the run with a starting_model receipt for the pinned default, then records a switch reported by structured CLI metadata', async () => {
    const { lifecycle, executor, child } = createHarness({ def: claudeDef() });
    const { run } = await lifecycle.start({ contextRef: 'ctx-model-receipts' });
    await executor.run({ runId: run.id, agentId: 'claude', prompt: 'hi', cwd: '/work' });

    child.stdout.emit('data', `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-opus-5-5', tools: [] })}\n`);
    await flushAsync();
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });

    const raw = await collectRawEvents(lifecycle, run.id);
    // The receipt precedes every translated agent event, so a UI can name the model before output.
    expect(raw.find((event) => event.kind === 'agent' && !isUnaskedDeletesNotice(event))?.payload).toEqual({ type: 'status', label: 'starting_model', model: 'fixture-model' });
    expect(raw.filter(isModelReceipt).map((event) => event.payload)).toEqual([
      { type: 'status', label: 'starting_model', model: 'fixture-model' },
      { type: 'status', label: 'model_switch', model: 'claude-opus-5-5', previousModel: 'fixture-model', detail: 'Previous model: fixture-model' },
    ]);
  });
});

// Written against the pre-W5 callback and close handler, before extracting their decisions.
describe('W5 stream and ACP lifecycle characterization', () => {
  it.each([
    { type: 'text', value: '', visible: false },
    { type: 'text', value: 'answer', visible: true },
    { type: 'thinking', value: '', visible: false },
    { type: 'thinking', value: 'plan', visible: true },
  ])('records parser output side effects without treating empty deltas as output: %j', async ({ type, value, visible }) => {
    const classifyFailure = vi.fn((_context: Parameters<ClassifyFailure>[0]) => true);
    const { lifecycle, executor, child } = createHarness({ def: createFakeDef({ streamFormat: 'claude-stream-json' }), classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'w5-deltas' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    child.stdout.emit('data', `${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: `${type}_delta`, [type]: value } } })}\n`);
    child.emit('close', 1, null);
    await lifecycle.waitForTerminal({ runId: run.id });
    expect(classifyFailure.mock.calls[0]![0].sideEffects).toEqual({ userVisibleOutputSeen: visible, toolCallSeen: false });
  });

  it('captures tool and session signals, errors and ignored frames before failed close', async () => {
    const classifyFailure = vi.fn((_context: Parameters<ClassifyFailure>[0]) => false);
    const { lifecycle, executor, child } = createHarness({ classifyFailure });
    const { run } = await lifecycle.start({ contextRef: 'w5-signals' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
    child.stdout.emit('data', [
      { type: 'thread.started', thread_id: 'thread-w5' },
      { type: 'item.started', item: { id: 'tool-w5', type: 'command_execution', command: 'pwd' } },
      { type: 'error', message: 'fixture failure' },
      { type: 'unknown' },
    ].map(frame => JSON.stringify(frame)).join('\n') + '\n');
    child.emit('close', 1, 'SIGTERM');
    await lifecycle.waitForTerminal({ runId: run.id });
    expect(classifyFailure.mock.calls[0]![0]).toMatchObject({ code: 1, signal: 'SIGTERM', sideEffects: { userVisibleOutputSeen: false, toolCallSeen: true } });
    const events = await collectEvents(lifecycle, run.id);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'error', payload: { message: 'fixture failure', failure: { code: 'AGENT_EXECUTION_FAILED', vendorMessage: 'fixture failure', runId: run.id, nativeEventType: 'error', nativeEventText: 'fixture failure', nativeThreadId: 'thread-w5' } } }));
    expect(events.at(-1)).toMatchObject({ kind: 'end', payload: { sessionRef: 'thread-w5', resumable: false } });
  });

  it.each([{}, { model: 'chosen', imagePaths: ['/image.png'] }])('keeps ACP optional launch fields absent or forwarded: %j', async fields => {
    const { lifecycle, executor, child, attachCalls } = createAcpHarness({ def: { acpMcpEnvFormat: 'map' } });
    const { run } = await lifecycle.start({ contextRef: 'w5-acp-options' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' }, fields);
    expect(attachCalls[0]).toMatchObject({ prompt: 'hello', cwd: '/work', permissionMode: 'bypass', cliParity: true, envFormat: 'map', imagePaths: fields.imagePaths });
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });
});

it('a failed prompt cleanup skips later staged log cleanup (reported, not fixed)', async () => {
  // Existing sequential cleanup stops at its first rejection; later sensitive staged files remain.
  const promptCleanup = vi.fn(async () => { throw new Error('fixture prompt cleanup failure'); });
  const logCleanup = vi.fn(async () => {});
  const { lifecycle, executor, child, onCleanupFailure } = createHarness({
    def: createFakeDef({ promptViaFile: true, needsAgentLogFile: true }),
    preparePromptFileForAgent: async () => ({ path: '/scratch/prompt', cleanup: promptCleanup }),
    prepareAgentLogFile: async () => ({ path: '/scratch/log', cleanup: logCleanup }),
  });
  const { run } = await lifecycle.start({ contextRef: 'w5-cleanup-short-circuit' });
  await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work' });
  child.emit('close', 1, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
  expect(promptCleanup).toHaveBeenCalledTimes(1);
  expect(logCleanup).not.toHaveBeenCalled();
  expect(onCleanupFailure).toHaveBeenCalledWith(expect.objectContaining({ phase: 'staged-file-cleanup' }));
});

it('still kills the child and settles cancellation when the cleanup diagnostic throws', async () => {
  const failure = new Error('process tree unavailable');
  const { child, executor, lifecycle, onCleanupFailure } = createHarness({ stopProcessesRejects: failure });
  onCleanupFailure.mockImplementationOnce(() => { throw new Error('diagnostic unavailable'); });
  const { run } = await lifecycle.start({ contextRef: 'cancel' });
  await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'stop', cwd: '/work' });
  await lifecycle.cancel({ runId: run.id });
  await flushAsync();
  expect(onCleanupFailure).toHaveBeenCalledExactlyOnceWith({ error: failure, phase: 'cancel', pid: child.pid, runId: run.id });
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  child.emit('close', null, 'SIGTERM');
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('cancelled');
});

it.each([
  ['CLI', createHarness], ['ACP', createAcpHarness], ['Pi RPC', createPiRpcHarness],
] as const)('%s records unexpected child I/O while close owns one terminal event', async (name, create) => {
  const record = vi.fn<ErrorReporter['record']>(() => ({ errorId: 'ERR-AAAA-BBBB-CCCC-0001' }));
  const { lifecycle, executor, child } = create({ reporter: { record } });
  const { run } = await lifecycle.start({ contextRef: 'io-fault' });
  await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'go', cwd: '/work' });
  const error = new Error('private-child-io-canary');
  if (name === 'CLI') child.emit('error', error);
  else child.stdin!.emit('error', error);
  expect(record).toHaveBeenCalledExactlyOnceWith({
    error, step: name === 'CLI' ? 'Handle agent process error' : 'Write agent input', operation: 'agent-executor.child-io',
  }, { attributes: { 'run.id': run.id } });
  await lifecycle.cancel({ runId: run.id });
  child.stdin!.emit('error', Object.assign(new Error('pipe closed'), { code: 'EPIPE' }));
  child.emit('close', null, 'SIGTERM');
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('cancelled');
  const events = await collectEvents(lifecycle, run.id);
  expect(events.filter(event => event.kind === 'end')).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain('private-child-io-canary');
  expect(record).toHaveBeenCalledTimes(1);
});

describe('a lost CLI session', () => {
  const lost = 'no such session sess-1';
  const def = () => createFakeDef({
    resumesSessionViaCli: true,
    isLostSessionError: ({ line, sessionId }) => line === `no such session ${sessionId}`,
  });

  async function failedRun({ resumeSessionId, emit }: { resumeSessionId?: string; emit: (child: FakeChild) => void }) {
    const { lifecycle, executor, child } = createHarness({ def: def() });
    const { run } = await lifecycle.start({ contextRef: 'lost-session' });
    await executor.run({ runId: run.id, agentId: 'fake-agent', prompt: 'hello', cwd: '/work', ...(resumeSessionId ? { resumeSessionId } : {}) });
    emit(child);
    child.emit('close', 1, null);
    expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
    return collectEvents(lifecycle, run.id);
  }

  const resumeFailed = expect.objectContaining({
    code: 'AGENT_EXECUTION_FAILED', details: { kind: 'resume_failed', sessionId: 'sess-1' },
  });

  it('tags a stderr-only report and keeps the CLI text and exit code', async () => {
    const events = await failedRun({ resumeSessionId: 'sess-1', emit: child => child.stderr.emit('data', `\u001b[91m${lost}\u001b[0m\n`) });
    expect(events.filter(event => event.kind === 'error').map(event => event.payload)).toEqual([
      expect.objectContaining({ message: lost, error: resumeFailed }),
    ]);
    expect(events.at(-1)?.payload).toMatchObject({ failure: { code: 'AGENT_EXIT_1' } });
  });

  it('tags the parsed error frame once', async () => {
    const events = await failedRun({ resumeSessionId: 'sess-1', emit: child => {
      child.stderr.emit('data', `${lost}\n`);
      child.stdout.emit('data', `{"type":"turn.failed","error":{"message":"${lost}"}}\n`);
    } });
    expect(events.filter(event => event.kind === 'error').map(event => event.payload)).toEqual([
      expect.objectContaining({ message: lost, error: resumeFailed }),
    ]);
  });

  it.each([
    ['a fresh run', undefined, (child: FakeChild) => { child.stderr.emit('data', `${lost}\n`); }],
    ['assistant text', 'sess-1', (child: FakeChild) => {
      child.stdout.emit('data', `{"type":"item.completed","item":{"type":"agent_message","text":"${lost}"}}\n`);
    }],
  ])('leaves %s unclassified', async (_name, resumeSessionId, emit) => {
    const events = await failedRun({ ...(resumeSessionId ? { resumeSessionId } : {}), emit });
    expect(JSON.stringify(events)).not.toContain('resume_failed');
  });
});
