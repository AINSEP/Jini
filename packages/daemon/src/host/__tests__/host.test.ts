import { AgentExecutorError } from '../../agent-executor/index.js';
import { createInMemoryCommandInvocationJournal } from '@jini-ai/core/testing/command-journal';
import { createToolRegistry, type DurableCommandJournal, type ToolHandler, type ToolRegistration } from '@jini-ai/core';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { expect, it, vi } from 'vitest';
import { fixtureDef, fixtureLaunch, streamedText } from '../../agent-executor/__tests__/acp-subprocess-fixture.js';
import { agentRuntimeFixture, nodeRuntime } from '../../agent-executor/__tests__/runtime-fixture.js';
import { createToolExecutor } from '../../tool-executor.js';
import type { RunLifecycle } from '../../run-lifecycle.js';
import * as toolGaps from '../tool-gaps.js';
import type { RunCommandSurfaceBinding } from '../command-surface.js';
import { boot, credential, finish, fixture, gate, PRIVATE, stubExecutor, URL } from './fixture.js';

const turn = { agentId: 'agent-a', prompt: 'ask' };
const lap = () => new Promise<void>(resolve => { setImmediate(resolve); });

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
    ['get', '/api/tools/search'], ['get', '/api/tools/:id'], ['post', '/api/tools/describe-batch'], ['post', '/api/delegated-tool-calls'],
    ['post', '/api/runs/:runId/messages/claim'],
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
    messageRelay: true, activeContext: false,
  });
  await host.close({});
});

it('mounts native command surfaces with bound dispatch, approval, audit and a per-run paging scope', async () => {
  const f = fixture();
  const handler = vi.fn<ToolHandler>(async ({ principal, run }) => ({ who: principal.id, runId: run.id }));
  const onConfirm = vi.fn(() => 'confirm' as const);
  const originalBuild = f.required.tools.build;
  f.required.tools.build = (required, optional) => [...originalBuild(required, optional), {
    descriptor: { id: 'scoped.write', requiresConfirmation: true },
    policy: { authorize: ({ principal }) => principal.id === 'owner' ? 'allow' : 'deny' },
    handler,
  }];
  f.required.tools.executorOptions = { delegate: { onConfirm } };
  const bindings: RunCommandSurfaceBinding[] = [];
  f.required.mcp.mountCommandSurface = async binding => {
    bindings.push(binding);
    return { url: 'http://127.0.0.1:4242/mcp', token: 'endpoint-only', close: async () => {} };
  };
  const running = new Map<string, () => Promise<unknown>>();
  const make = stubExecutor(async ({ runId }, _options, lifecycle) => {
    await make.mock.calls[0]![1]!.mcpJsonInjection!.prepareHttp!({ runId });
    running.set(runId, () => finish(lifecycle, runId));
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  try {
    const first = await host.startTurn(turn);
    const second = await host.startTurn(turn);
    await vi.waitFor(() => expect(running.size).toBe(2));
    const a = bindings.find(binding => binding.runId === first.runId)!;
    const b = bindings.find(binding => binding.runId === second.runId)!;
    expect(a.credential).toBe(credential(make)(first));
    expect(a.credential).not.toBe(b.credential);
    expect(a.resultScope()).toBe(JSON.stringify([f.required.identity.auditWorkspaceId, 'owner', first.runId]));
    expect(a.resultScope()).not.toBe(b.resultScope());
    expect(a.commands.map(({ id }) => id)).toContain('scoped.write');
    await expect(a.dispatch({ toolId: 'unregistered', input: {} })).rejects.toThrow();
    await expect(a.dispatch({ toolId: 'scoped.write', input: {}, requireReadOnly: true })).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(await a.dispatch({ toolId: 'scoped.write', input: {} })).toEqual({ who: 'owner', runId: first.runId });
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      principal: { id: 'owner' }, run: expect.objectContaining({ id: first.runId }),
    }));
    const events = await eventsFor(host.lifecycle, first.runId);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'agent', payload: expect.objectContaining({
      type: 'tool_use', toolOrigin: 'bridge', name: 'scoped.write',
    }) }));
    await running.get(first.runId)!();
    expect(a.commands.map(({ id }) => id)).toContain('scoped.write');
    expect(() => a.resultScope()).toThrow('Run tool access has ended');
    await expect(a.dispatch({ toolId: 'scoped.write', input: {} })).rejects.toThrow('Run tool access has ended');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(b.commands.map(({ id }) => id)).toContain('scoped.write');
    await running.get(second.runId)!();
  } finally { await host.close({}); }
});

it('shares a frozen invocation and committed receipt between native MCP and registry dispatch', async () => {
  const f = fixture();
  const port = createInMemoryCommandInvocationJournal();
  const onConfirm = vi.fn(() => 'confirm' as const);
  const resolver = vi.fn(async () => [{ kind: 'record', id: 'one', version: 'original' }]);
  const fallback = vi.fn<ToolHandler>(() => { throw new Error('Legacy handler invoked'); });
  let effects = 0;
  const journal: DurableCommandJournal = {
    ...port,
    async prepare(preview) { return preview; },
    async previewUndo() { throw new Error('No undo receipt in this test'); },
    async commit(preview) {
      const result = { resultJson: '{"updated":"one"}', receiptId: 'receipt' };
      await port.markCommitted({ actor: preview.actor, tool: preview.tool, invocationId: preview.operation }, result);
      effects++;
      return result;
    },
  };
  const registration: ToolRegistration = {
    descriptor: { id: 'records.update', description: 'Update record', inputSchema: {
      type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false,
    } },
    policy: { authorize: () => 'allow' },
    handler: fallback,
  };
  const originalBuild = f.required.tools.build;
  f.required.tools.build = (args, optional) => [...originalBuild(args, optional), registration];
  const options = { delegate: { onConfirm }, commandLifecycle: {
    tools: new Map([['records.update', { definitionVersion: 'v1', resolve: resolver }]]),
    journal, ttlMs: 5000, nowMs: Date.now,
  } };
  f.required.tools.executorOptions = options;
  const mounts: RunCommandSurfaceBinding[] = [];
  f.required.mcp.mountCommandSurface = async binding => {
    mounts.push(binding);
    return { url: 'http://127.0.0.1:4242/mcp', token: 'endpoint-only', close: async () => {} };
  };
  let finishRun: (() => Promise<unknown>) | undefined;
  const make = stubExecutor(async ({ runId }, _options, lifecycle) => {
    finishRun = () => finish(lifecycle, runId);
    await make.mock.calls[0]![1]!.mcpJsonInjection!.prepareHttp!({ runId });
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  try {
    const { runId } = await host.startTurn(turn);
    await vi.waitFor(() => expect(mounts).toHaveLength(1));
    const mount = mounts[0]!;
    const input = { value: 'replace' };
    const call = { toolId: 'records.update', input, invocation: { actor: mount.actor, invocationId: 'authenticated-id' } };
    await expect(mount.dispatch({ ...call, requireReadOnly: true })).rejects.toThrow();
    await expect(mount.dispatch({
      ...call, invocation: { ...call.invocation, actor: { ...mount.actor, scope: 'another-tenant' } },
    })).rejects.toThrow('does not belong to this run');
    expect(effects).toBe(0);
    expect(await mount.dispatch(call)).toEqual({ output: { updated: 'one' }, receiptId: 'receipt' });
    const registry = createToolRegistry({});
    registry.register(registration);
    const restarted = createToolExecutor({ registry }, options);
    expect(await restarted.execute({
      principal: f.required.identity.principal, run: { id: runId }, toolId: call.toolId,
      commandScope: mount.actor.scope, operationId: call.invocation.invocationId, input,
    })).toMatchObject({ status: 'completed', output: { updated: 'one' }, receiptId: 'receipt' });
    expect(await mount.dispatch(call)).toEqual({ output: { updated: 'one' }, receiptId: 'receipt' });
    expect(effects).toBe(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    await finishRun?.();
    await host.close({});
  }
});

it('lets only the injected owner read the audit, through the actual tool executor', async () => {
  const f = fixture();
  const registry = createToolRegistry({});
  toolGaps.registerToolGapList({ registry, identity: f.required.identity, conversations: f.required.conversations, description: 'List the owner audit' });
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
  await expect(host.startTurn(turn, { scope: { name: 'Alpha' } })).rejects.toMatchObject({ name: 'AssistantHostError', message: 'The assistant could not start this turn.', requestId: 'ERR-AAAA-BBBB-CCCC-0001' });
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
    { payload: { message: 'The assistant could not start this turn.', error: { code: 'INTERNAL_ERROR', requestId: 'ERR-AAAA-BBBB-CCCC-0001' } } },
  ]);
  expect((await host.lifecycle.get({ runId }))?.state).toBe('running');
  expect(f.diagnostics.entries).toHaveLength(2);
  expect(JSON.stringify(f.diagnostics.entries)).not.toContain(PRIVATE);
  await host.close({});
  expect((await host.lifecycle.get({ runId }))?.state).toBe('cancelled');
});

it('reuses the incident a failed launch already recorded', async () => {
  const f = fixture();
  const requestId = 'ERR-AAAA-BBBB-CCCC-0001';
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(async ({ runId }, _, lifecycle) => {
    const error = new AgentExecutorError({ code: 'AGENT_SPAWN_FAILED', message: 'Settings unavailable.' });
    error.requestId = requestId;
    await lifecycle.emit({ runId, input: { event: 'error', data: { message: error.message, error: { code: error.code, message: error.message, requestId } } } });
    await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false });
    throw error;
  }) });
  const { runId } = await host.startTurn(turn);
  expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('failed');
  await lap();
  expect((await eventsFor(host.lifecycle, runId)).filter(e => e.kind === 'error')).toMatchObject([
    { payload: { error: { requestId } } },
  ]);
  expect(f.diagnostics.entries).toHaveLength(0);
  await host.close({});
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
  expect(refused).toHaveBeenCalledExactlyOnceWith({
    failure: { code: 'INTERNAL_ERROR', vendorMessage: 'The assistant could not start this turn.', runId },
    message: 'The assistant could not start this turn.',
    error: { code: 'INTERNAL_ERROR', message: 'The assistant could not start this turn.', requestId: 'ERR-AAAA-BBBB-CCCC-0001' },
  });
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

it('propagates a durable start failure, admits a retry and closes without retaining the failed start', async () => {
  const f = fixture();
  const failure = new Error('start append unavailable');
  const append = f.eventLog.append;
  const appendSpy = vi.spyOn(f.eventLog, 'append').mockImplementationOnce(async () => { throw failure; });
  const run = vi.fn<NonNullable<Parameters<typeof stubExecutor>[0]>>(async (input, _options, lifecycle) => {
    await finish(lifecycle, input.runId);
  });
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  try {
    await expect(host.startTurn(turn)).rejects.toBe(failure);
    expect(await f.eventLog.listRunIds({})).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    // Restore the real durable append before the next admission.
    appendSpy.mockImplementation(append);
    const { runId } = await host.startTurn(turn);
    expect((await host.lifecycle.waitForTerminal({ runId })).state).toBe('succeeded');
    expect(await f.eventLog.listRunIds({})).toEqual([runId]);
    await host.close({});
    expect(f.diagnostics.entries).toEqual([]);
    expect(f.app.close).toHaveBeenCalledExactlyOnceWith({}, { signal: f.controller.signal });
  } finally { await host.close({}); appendSpy.mockRestore(); }
});

it('records lifecycle event-drop failures through the host reporter after terminal eviction', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-29T12:00:00.000Z'));
  const f = fixture();
  const failure = new Error(`event drop failed: ${PRIVATE}`);
  const drop = vi.spyOn(f.eventLog, 'drop').mockRejectedValueOnce(failure);
  f.required.run.lifecycleOptions = { slowRunThresholdMs: null, maxTerminalRuns: 0, dropEventsOnEviction: true };
  let host: Awaited<ReturnType<typeof boot>> | undefined;
  try {
    host = await boot(f.required, { makeAgentExecutor: stubExecutor(async ({ runId }, _, lifecycle) => { await finish(lifecycle, runId); }) });
    const { runId } = await host.startTurn(turn);
    await vi.advanceTimersByTimeAsync(0);
    expect(drop).toHaveBeenCalledExactlyOnceWith({ runId });
    expect(await host.lifecycle.get({ runId })).toBeUndefined();
    expect(f.diagnostics.entries).toHaveLength(1);
    expect(f.diagnostics.entries[0]).toMatchObject({ meta: { step: 'event-log-drop', diagnostic: expect.stringContaining('event drop failed') } });
    expect(f.diagnostics.reports[0]).toMatchObject({ error: failure, context: { operation: 'assistant-host.lifecycle' } });
    expect(JSON.stringify(f.diagnostics.entries)).not.toContain(PRIVATE);
  } finally { await host?.close({}); drop.mockRestore(); vi.useRealTimers(); }
});

it('reports failed start recovery and revokes callbacks before shutdown reconciles the run', async () => {
  const f = fixture();
  const release = gate();
  const original = new Error(PRIVATE);
  const lookup = new Error('run lookup unavailable');
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    lifecycle.onCancelRequested({ runId, listener: () => { void finish(lifecycle, runId, 'cancelled'); } });
    await release.promise;
    throw original;
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const { runId } = await host.startTurn(turn);
  const authorization = `Bearer ${await credential(make)({ runId })}`;
  const authenticate = f.app.prepare.mock.calls[0]![0].authenticate;
  expect(authenticate({ authorization })).toMatchObject({ allowed: true });
  const lifecycle = make.mock.calls[0]![0].lifecycle;
  vi.spyOn(lifecycle, 'get').mockRejectedValueOnce(lookup);
  release.release();
  await lap();
  expect(f.diagnostics.entries.map(({ meta }) => [meta?.step, meta?.errorId])).toEqual([
    ['Start assistant turn', 'ERR-AAAA-BBBB-CCCC-0001'],
    ['Read failed assistant turn status', 'ERR-AAAA-BBBB-CCCC-0002'],
  ]);
  expect(authenticate({ authorization })).toMatchObject({ allowed: false, status: 401 });
  expect(() => credential(make)({ runId })).toThrow(/not live/);
  await host.close({});
  expect((await host.lifecycle.get({ runId }))?.state).toBe('cancelled');
});

it.each([false, true])('retires and flushes a run whose audit unsubscribe throws (failed start: %s)', async failedStart => {
  const f = fixture();
  const flush = vi.fn();
  const createRunAudit = toolGaps.createRunAudit;
  const audit = vi.spyOn(toolGaps, 'createRunAudit').mockImplementationOnce((args, options) => {
    const runAudit = createRunAudit(args, options);
    return { ...runAudit, flush: (args, options) => { flush(); return runAudit.flush(args, options); } };
  });
  const gateRun = gate();
  const appended = gate();
  f.appendToolGap.mockImplementationOnce(() => appended.promise);
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    await gateRun.promise;
    await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'audit-1', name: 'Bash', input: { command: 'ls' } } } });
    if (failedStart) throw new Error(PRIVATE);
    await finish(lifecycle, runId);
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const lifecycle = make.mock.calls[0]![0].lifecycle;
  const stream = lifecycle.stream;
  const failure = new Error('unsubscribe failed');
  const unsubscribe = vi.fn(() => { throw failure; });
  vi.spyOn(lifecycle, 'stream').mockImplementationOnce(async (args, options) => {
    const result = await stream(args, options);
    if (result.kind !== 'ok') return result;
    return { ...result, unsubscribe: () => { result.unsubscribe(); unsubscribe(); } };
  });
  try {
    const { runId } = await host.startTurn(turn);
    gateRun.release();
    await host.lifecycle.waitForTerminal({ runId });
    await lap();
    expect(f.appendToolGap).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(f.diagnostics.reports.filter(report => report.error === failure)).toHaveLength(1);
    const cancel = vi.spyOn(lifecycle, 'cancel');
    appended.release();
    await lap();
    await host.close({});
    expect(cancel).not.toHaveBeenCalled();
  } finally {
    appended.release();
    await host.close({});
    audit.mockRestore();
  }
});

it('uses the injected app preference for embedded CLI launches and tool discovery', async () => {
  const { required, prepareMcp } = fixture();
  let enabled = true;
  required.run.personalCliTools = {
    get: () => ({ enabled }),
    set: async input => { enabled = input.enabled; return { enabled }; },
  };
  const closeLiveChats = vi.fn(async () => {});
  const make = stubExecutor(async ({ runId }, _options, lifecycle) => { await finish(lifecycle, runId); });
  const makeAgentExecutor: typeof make = vi.fn((...args) => ({ ...make(...args), closeLiveChats }));
  const host = await boot(required, { makeAgentExecutor });
  try {
    const read = make.mock.calls[0]?.[1]?.cliIsolation;
    expect(typeof read === 'function' && await read()).toBe('inherit-user');
    expect(host.toolIds({})).toEqual(expect.arrayContaining(['get_personal_cli_tools', 'set_personal_cli_tools']));
    expect(await host.personalCliTools?.set({ enabled: false })).toEqual({ enabled: false });
    expect(closeLiveChats).toHaveBeenCalledWith({ afterTurn: true });
    expect(typeof read === 'function' && await read()).toBe('app');
    await host.startTurn({ prompt: 'embedded settings', agentId: 'agent-b' });
    expect(prepareMcp).toHaveBeenLastCalledWith({ agentId: 'agent-b', allowed: false });
  } finally {
    await host.close({});
  }
});
