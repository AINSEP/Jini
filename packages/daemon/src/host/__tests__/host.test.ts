import { createToolRegistry } from '@jini-ai/core';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { expect, it, vi } from 'vitest';
import { fixtureDef, fixtureLaunch, streamedText } from '../../agent-executor/__tests__/acp-subprocess-fixture.js';
import { agentRuntimeFixture, nodeRuntime } from '../../agent-executor/__tests__/runtime-fixture.js';
import { createToolExecutor } from '../../tool-executor.js';
import type { RunLifecycle } from '../../run-lifecycle.js';
import { registerToolGapList } from '../tool-gaps.js';
import { boot, credential, finish, fixture, gate, PRIVATE, stubExecutor, URL } from './fixture.js';

const turn = { agentId: 'agent-a', prompt: 'ask' };
const lap = () => new Promise<void>(resolve => { setImmediate(resolve); });

it('propagates a durable start failure without dispatch, then admits a fresh turn and closes cleanly', async () => {
  const f = fixture();
  const failure = new Error('start log unavailable');
  const append = f.eventLog.append;
  const startWrites: string[] = [];
  let failStart = true;
  vi.spyOn(f.eventLog, 'append').mockImplementation(async (args, options) => {
    if (args.event === 'start') {
      startWrites.push(args.runId);
      if (failStart) { failStart = false; throw failure; }
    }
    return append(args, options);
  });
  const run = vi.fn<NonNullable<Parameters<typeof stubExecutor>[0]>>(async ({ runId }, _options, lifecycle) => { await finish(lifecycle, runId); });
  const make = stubExecutor(run);
  const host = await boot(f.required, { makeAgentExecutor: make });
  try {
    await expect(host.startTurn(turn, { scope: { name: 'Failed scope' } })).rejects.toBe(failure);
    expect(await f.eventLog.listRunIds({})).toEqual([]);
    expect(run.mock.calls).toEqual([]);
    const failedRunId = startWrites[0]!;
    expect(await host.lifecycle.get({ runId: failedRunId })).toBeUndefined();
    expect(host.scopeOf({ runId: failedRunId })).toBeNull();
    expect(() => credential(make)({ runId: failedRunId })).toThrow(/not live/);
    const { runId } = await host.startTurn(turn);
    expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
    expect(run).toHaveBeenCalledTimes(1);
  } finally { await host.close({}); }
  expect(f.app.close).toHaveBeenCalledExactlyOnceWith({}, { signal: f.controller.signal });
  expect(f.diagnostics.entries).toEqual([]);
});

async function eventsFor(lifecycle: Pick<RunLifecycle, 'stream'>, runId: string) {
  const events: RunProtocolEvent[] = [];
  const subscription = await lifecycle.stream({ runId, onEvent: event => { events.push(event); } });
  if (subscription.kind === 'ok') subscription.unsubscribe();
  return events;
}

it('boots on fake ports and reuses one executor for two providers with fresh policy and approved options', async () => {
  const f = fixture();
  const make = stubExecutor(async (input, options, lifecycle) => {
    calls.push({ input, options, prepared: f.prepareMcp.mock.calls.length });
    await finish(lifecycle, input.runId);
  });
  const calls: Array<{ input: object; options: object; prepared: number }> = [];
  const host = await boot(f.required, { makeAgentExecutor: make });
  expect(f.ensureDirectory).toHaveBeenCalledExactlyOnceWith({ path: '/work' });
  expect(f.app.listen).toHaveBeenCalledExactlyOnceWith({ host: '127.0.0.1', port: 0 });
  expect(host.daemonUrl).toBe(URL);
  expect(host.toolIds({})).toEqual(['scope_probe', 'tool_gaps_list']);
  expect(f.app.routes.map(({ method, path }) => [method.toLowerCase(), path])).toEqual([
    ['get', '/api/tools/search'], ['get', '/api/tools/:id'], ['post', '/api/delegated-tool-calls'],
  ]);
  expect(() => credential(make)({ runId: 'never-created' })).toThrow(/not live/);

  const scope = { name: 'Alpha' };
  const attachments = {
    imagePaths: ['/approved/picture.png'], imageContents: [{ mimeType: 'image/png', data: 'cG5n' }],
    readOnlyExtraDirs: ['/reference'], uploadRoot: '/uploads', systemPromptOverlay: 'not an attachment field',
  };
  const first = host.startTurn(turn, { scope, model: 'model-a', reasoning: 'high', attachments });
  scope.name = 'mutated outside the turn';
  const { runId: a } = await first;
  await host.lifecycle.waitForTerminal({ runId: a });
  const { runId: b } = await host.startTurn({ agentId: 'agent-b', prompt: 'next' }, { attachments: { extraAllowedDirs: ['/explicit'] } });
  await host.lifecycle.waitForTerminal({ runId: b });
  expect(calls).toEqual([
    { input: { runId: a, agentId: 'agent-a', prompt: 'Alpha: ask', cwd: '/work' },
      options: { systemPromptOverlay: 'signals:agent-a', permissionMode: 'restricted', model: 'model-a', reasoning: 'high',
        imagePaths: ['/approved/picture.png'], imageContents: [{ mimeType: 'image/png', data: 'cG5n' }],
        readOnlyExtraDirs: ['/reference'], uploadRoot: '/uploads' }, prepared: 1 },
    { input: { runId: b, agentId: 'agent-b', prompt: 'general: next', cwd: '/work' },
      options: { systemPromptOverlay: 'signals:agent-b', permissionMode: 'restricted', extraAllowedDirs: ['/explicit'] }, prepared: 2 },
  ]);
  expect(f.prepareMcp.mock.calls).toEqual([[{ agentId: 'agent-a', allowed: false }], [{ agentId: 'agent-b', allowed: true }]]);
  expect(make).toHaveBeenCalledTimes(1);
  expect(make.mock.calls[0]?.[1]?.mcpJsonInjection).toMatchObject({
    daemonUrl: URL, command: 'bridge', args: ['serve'], env: { APP_MODE: 'bridge' }, toolApprovalOwner: 'host',
  });
  await host.close({});
});

it('lets only the injected owner read the audit, through the actual tool executor', async () => {
  const f = fixture();
  const registry = createToolRegistry({});
  registerToolGapList({ registry, identity: f.required.identity, conversations: f.required.conversations, description: 'List the owner audit' });
  const executor = createToolExecutor({ registry });
  const request = { toolId: 'tool_gaps_list', run: { id: 'test' }, input: {} };
  expect((await executor.execute({ ...request, principal: { id: 'foreign' } })).status).toBe('denied');
  expect(f.listToolGaps).not.toHaveBeenCalled();
  expect(await executor.execute({ ...request, principal: { id: 'owner' } })).toMatchObject({ status: 'completed', output: { entries: [] } });
  expect(f.listToolGaps).toHaveBeenCalledExactlyOnceWith({});
});

it('persists redacted audit metadata with scope, provider and chat identity before closing', async () => {
  const f = fixture();
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'audit-1', name: 'Bash', input: { command: `echo ${PRIVATE}` } } } });
    await finish(lifecycle, runId);
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn(turn, { scope: { name: 'Alpha' }, conversationId: 'chat-1' });
  await host.lifecycle.waitForTerminal({ runId });
  await host.close({});
  expect(f.gaps).toEqual([expect.objectContaining({
    runId, site: 'Alpha', chatId: 'chat-1', provider: 'agent-a', type: 'tool_gap', toolUsed: 'Bash', summary: 'echo [masked]',
  })]);
  expect(JSON.stringify(f.gaps)).not.toContain(PRIVATE);
});

it('reports an audit write failure without failing the turn', async () => {
  const f = fixture();
  f.appendToolGap.mockRejectedValueOnce(new Error(`audit write failed: ${PRIVATE}`));
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'audit-1', name: 'Bash', input: { command: 'ls' } } } });
    await finish(lifecycle, runId);
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn(turn);
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
  await host.close({});
  expect(f.appendToolGap.mock.calls[0]?.[0].entry.chatId).toBe(runId);
  expect(f.diagnostics.entries).toHaveLength(1);
  expect(JSON.stringify(f.diagnostics.entries)).toContain('audit write failed');
  expect(JSON.stringify(f.diagnostics.entries)).not.toContain(PRIVATE);
});

it('terminalizes a created run when audit subscription fails, without dispatch or a mintable bearer', async () => {
  const f = fixture();
  vi.spyOn(f.eventLog, 'replay').mockRejectedValueOnce(new Error(PRIVATE));
  const run = vi.fn(async () => {});
  const make = stubExecutor(run);
  const host = await boot(f.required, { makeAgentExecutor: make });
  await expect(host.startTurn(turn, { scope: { name: 'Alpha' } })).rejects.toMatchObject({ name: 'AssistantHostError', message: 'The assistant could not start this turn.' });
  const [runId] = await f.eventLog.listRunIds({});
  expect(runId).toBeTypeOf('string');
  expect((await host.lifecycle.get({ runId: runId! }))?.state).toBe('failed');
  expect(host.scopeOf({ runId: runId! })).toBeNull();
  expect(() => credential(make)({ runId: runId! })).toThrow(/not live/);
  expect(run).not.toHaveBeenCalled();
  expect(f.diagnostics.entries).toHaveLength(1);
  await host.close({});
});

it('revokes a failed start even while its fallback terminal write is blocked and after it fails', async () => {
  const f = fixture();
  const rejectRun = gate();
  const writingEnd = gate();
  const releaseEnd = gate();
  const append = f.eventLog.append;
  let failEnd = true;
  vi.spyOn(f.eventLog, 'append').mockImplementation(async (args, options) => {
    if (args.event === 'end' && failEnd) {
      failEnd = false;
      writingEnd.release();
      await releaseEnd.promise;
      throw new Error('event log is read-only');
    }
    return append(args, options);
  });
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    lifecycle.onCancelRequested({ runId, listener: () => { void finish(lifecycle, runId, 'cancelled'); } });
    await rejectRun.promise;
    throw new Error(PRIVATE);
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn(turn, { scope: { name: 'Alpha' } });
  const authorization = `Bearer ${await credential(make)({ runId })}`;
  const auth = f.app.prepare.mock.calls[0]![0].authenticate;
  expect(auth({ authorization })).toMatchObject({ allowed: true });
  rejectRun.release();
  await writingEnd.promise;
  expect(auth({ authorization })).toMatchObject({ allowed: false, status: 401 });
  expect(host.scopeOf({ runId })).toBeNull();
  releaseEnd.release();
  await lap();
  expect(auth({ authorization })).toMatchObject({ allowed: false, status: 401 });
  expect((await eventsFor(host.lifecycle, runId)).filter(e => e.kind === 'error')).toMatchObject([
    { payload: { message: 'The assistant could not start this turn.' } },
  ]);
  expect((await host.lifecycle.get({ runId }))?.state).toBe('running');
  expect(f.diagnostics.entries).toHaveLength(2);
  expect(JSON.stringify(f.diagnostics.entries)).not.toContain(PRIVATE);
  await host.close({});
  expect((await host.lifecycle.get({ runId }))?.state).toBe('cancelled');
});

it('publishes a safe start failure and finishes even if publishing the error fails', async () => {
  const f = fixture();
  const append = f.eventLog.append;
  const refused = vi.fn();
  vi.spyOn(f.eventLog, 'append').mockImplementation(async (args, options) => {
    if (args.event === 'error') { refused(args.data); throw new Error('event append refused'); }
    return append(args, options);
  });
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(async () => { throw new Error(PRIVATE); }) });
  const { runId } = await host.startTurn(turn);
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('failed');
  expect(refused).toHaveBeenCalledExactlyOnceWith({ message: 'The assistant could not start this turn.' });
  expect(f.diagnostics.entries).toHaveLength(2);
  await host.close({});
});

it.each(['before rejection', 'during recovery'])('preserves the one successful terminal outcome committed %s', async timing => {
  const f = fixture();
  let runtime: RunLifecycle | undefined;
  const append = f.eventLog.append;
  vi.spyOn(f.eventLog, 'append').mockImplementation(async (args, options) => {
    if (timing === 'during recovery' && args.event === 'error') await finish(runtime!, args.runId);
    return append(args, options);
  });
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    runtime = lifecycle;
    if (timing === 'before rejection') await finish(lifecycle, runId);
    throw new Error('executor rejected');
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn(turn);
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
  await lap();
  expect((await eventsFor(host.lifecycle, runId)).filter(e => e.kind === 'end')).toMatchObject([{ payload: { status: 'succeeded' } }]);
  await host.close({});
});

it('writes each audit row once when the executor rejects after its run already ended', async () => {
  const f = fixture();
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'audit-1', name: 'Bash', input: { command: 'ls' } } } });
    await finish(lifecycle, runId);
    throw new Error('executor rejected after the end event');
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn(turn, { scope: { name: 'Alpha' } });
  await host.lifecycle.waitForTerminal({ runId });
  await lap();
  await host.close({});
  // Both the end-event retirement and start recovery see this run; the audit still lands once.
  expect(f.gaps).toEqual([expect.objectContaining({ runId, toolUsed: 'Bash', summary: 'ls' })]);
  expect(f.appendToolGap).toHaveBeenCalledTimes(1);
  expect(host.scopeOf({ runId })).toBeNull();
});

it('fails an unknown provider through the real executor and revokes its scope', async () => {
  const f = fixture();
  const host = await boot(f.required);
  const { runId } = await host.startTurn({ agentId: 'unregistered-provider', prompt: 'ask' }, { scope: { name: 'Alpha' } });
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('failed');
  expect(host.scopeOf({ runId })).toBeNull();
  await host.close({});
});

it('delivers the run-bound MCP launch to the existing real ACP subprocess fixture', async () => {
  const f = fixture();
  const def = fixtureDef({ externalMcpInjection: 'acp-merge' });
  f.required.run.workDir = process.cwd();
  f.required.run.hostEnv = process.env;
  f.required.run.runtime = nodeRuntime();
  f.required.run.agentRuntime = agentRuntimeFixture({
    getAgentDef: ({ id }) => id === def.id ? def : null,
    resolveAgentLaunch: fixtureLaunch,
    applyAgentLaunchEnv: ({ env }) => env,
  }, { env: process.env });
  f.required.run.executorOptions = { acpPermissionHandler: async () => ({ outcome: 'selected', optionId: 'allow' }) };
  const host = await boot(f.required);
  try {
    const { runId } = await host.startTurn({ agentId: def.id, prompt: 'say hello' });
    expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
    const text = await streamedText(host.lifecycle, runId);
    expect(text).toContain('ACP fixture completed.');
    expect(JSON.parse(text.split(' MCP:')[1]!)).toMatchObject([{ command: 'bridge', name: 'jini', args: ['serve'], env: expect.arrayContaining([
      { name: 'JINI_RUN_ID', value: runId },
      { name: 'JINI_DAEMON_URL', value: URL },
      { name: 'JINI_DAEMON_TOKEN', value: 'token-1' },
    ]) }]);
    expect(f.app.prepare.mock.calls[0]![0].authenticate({ authorization: 'Bearer token-1' })).toMatchObject({ allowed: false, status: 401 });
  } finally {
    if (f.diagnostics.entries.length > 0) f.controller.abort(new Error('fixture cleanup'));
    await host.close({});
  }
});

it('reports lifecycle retention failures through the host diagnostic reporter', async () => {
  const f = fixture();
  const failure = new Error(`cannot drop retained events: ${PRIVATE}`);
  vi.spyOn(f.eventLog, 'drop').mockRejectedValueOnce(failure);
  f.required.run.lifecycleOptions = { slowRunThresholdMs: null, maxTerminalRuns: 0, dropEventsOnEviction: true };
  const record = vi.spyOn(f.diagnostics.reporter, 'record');
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(async ({ runId }, _, lifecycle) => { await finish(lifecycle, runId); }) });
  try {
    const { runId } = await host.startTurn(turn);
    // Drain the fire-and-forget retention write before reading the real reporter's records.
    await lap();
    expect(f.eventLog.drop).toHaveBeenCalledExactlyOnceWith({ runId });
    expect(record).toHaveBeenCalledExactlyOnceWith({ error: failure, step: 'event-log-drop', operation: 'assistant-host.lifecycle' });
    expect(f.diagnostics.entries).toHaveLength(1);
    expect(JSON.stringify(f.diagnostics.entries)).toContain('cannot drop retained events');
    expect(JSON.stringify(f.diagnostics.entries)).not.toContain(PRIVATE);
  } finally { await host.close({}); }
});
