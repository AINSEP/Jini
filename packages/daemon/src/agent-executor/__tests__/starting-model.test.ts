import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import type { attachAcpSession, attachPiRpcSession } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { createAgentExecutor as publicCreateAgentExecutor } from '../../index.js';
import { createAgentExecutor, AgentExecutorError } from '../index.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { fixtureModelDiscovery } from './model-discovery-fixture.js';
import { runtimeFixture, agentRuntimeFixture } from './runtime-fixture.js';

function def(): RuntimeAgentDef {
  return { ...fixtureModelDiscovery, id: 'fixture', name: 'Fixture', bin: 'fixture', versionArgs: [], fallbackModels: [], streamFormat: 'plain', promptViaStdin: true,
    async resolveDefaultModel() { return { status: 'resolved', id: 'cli-pinned', source: 'rpc', resolvedAt: '2026-10-06T00:00:00.000Z', launchFingerprint: 'fixture' }; },
    buildArgs: (_required, { options = {} } = {}) => ['--model', options.model!],
  };
}
const launch = { selectedPath: '/fake', pathResolvedPath: '/fake', configuredOverridePath: null, launchPath: '/fake', launchKind: 'selected' as const, childPathPrepend: [], diagnostic: null };

it.each(['acp-json-rpc', 'pi-rpc'])('fails an empty %s result despite the transport reporting success', async streamFormat => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def(); agent.streamFormat = streamFormat;
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
  const spawn = (() => { queueMicrotask(() => child.emit('spawn')); return child as unknown as ChildProcess; }) as typeof nodeSpawn;
  const acp: typeof attachAcpSession = () => ({ hasFatalError: () => false, getDurableSessionId: () => null, completedSuccessfully: () => true, abort() {} });
  const pi: typeof attachPiRpcSession = () => ({ hasFatalError: () => false, getLastSessionPath: () => null, abort() {} });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env, attachAcpSession: acp, attachPiRpcSession: pi }) });
  const { run } = await lifecycle.start({ contextRef: 'empty-rpc' });
  await executor.run({ runId: run.id, agentId: agent.id, cwd: '/workspace', prompt: 'hello' });
  child.emit('close', 0, null);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
  const messages: string[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => { if (event.kind === 'error') messages.push(event.payload.message); } });
  expect(messages.join('\n')).toContain('no assistant text or tool activity');
});

describe('starting-model launch agreement', () => {
  it('uses the definition selected synchronously at run call time after a registry replacement', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    let registered = def();
    let lookups = 0;
    const args: string[][] = [];
    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: ((_command: string, argv: readonly string[]) => { args.push([...argv]); throw new Error('Fixture stops before a real process'); }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => { lookups++; return registered; }, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
    const { run } = await lifecycle.start({ contextRef: 'registry-replacement' });
    const pending = executor.run({ runId: run.id, agentId: registered.id, cwd: '/workspace', prompt: 'hello' });
    // Replace the registry entry in the caller's same turn, before any launch continuation resumes.
    registered = { ...def(), buildArgs: () => ['--replacement'] };
    expect(lookups).toBe(1);
    await expect(pending).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(args).toEqual([['--model', 'cli-pinned']]);
    expect(lookups).toBe(1);
  });

  it('passes the resolved default into the native model-selection flag', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const agent = def(); const args: string[][] = [];
    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: ((_command: string, argv: readonly string[]) => { args.push([...argv]); throw new Error('Fixture stops before a real process'); }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
    const { run } = await lifecycle.start({ contextRef: 'fixture' });
    await expect(executor.run({ runId: run.id, agentId: 'fixture', cwd: '/workspace', prompt: 'hello' })).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
    expect(args).toEqual([['--model', 'cli-pinned']]);
  });
  it('does not spawn or send a prompt when the concrete default is unresolved', async () => {
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const agent = def(); let spawned = false;
    agent.resolveDefaultModel = async () => ({ status: 'unresolved', selectionId: 'adaptive', reason: 'No concrete evidence' });
    const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: (() => { spawned = true; throw new Error('Must not spawn'); }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
    const { run } = await lifecycle.start({ contextRef: 'fixture' });
    const starting = executor.run({ runId: run.id, agentId: 'fixture', cwd: '/workspace', prompt: 'hello' });
    await expect(starting).rejects.toBeInstanceOf(AgentExecutorError);
    await expect(starting).rejects.toMatchObject({
      code: 'AGENT_MODEL_UNRESOLVED',
      message: 'AgentExecutor: choose a concrete model and supported effort from this agent’s model list; the selection could not be resolved for this launch.',
      cause: expect.any(Error),
    });
    expect(spawned).toBe(false);
  });
});

// Exercise both entry paths so the public compatibility facade stays wired to the split
// implementation and model-receipt assertions continue to cover consumer behavior.
for (const [name, create] of [['split', createAgentExecutor], ['public', publicCreateAgentExecutor]] as const) {
  describe(`${name} executor launch-scoped model receipts`, () => {
    for (const format of ['claude-stream-json', 'acp-json-rpc', 'pi-rpc']) {
      it(`uses catalog aliases for ${format} receipts and retains real switches`, async () => {
        const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
        const agent = def(); agent.streamFormat = format;
        agent.discoverModels = async ({ context }) => ({
          ...(await fixtureModelDiscovery.discoverModels({ context })),
          models: [
            { id: 'vendor-model', label: 'Vendor Model', identityKind: 'alias', resolvedId: 'cli-pinned' },
            { id: 'vendor-next', label: 'Vendor Next', identityKind: 'alias', resolvedId: 'cli-next' },
          ],
        });
        const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
        const spawn = (() => { queueMicrotask(() => child.emit('spawn')); return child as unknown as ChildProcess; }) as typeof nodeSpawn;
        let report: (model: string) => void = () => { throw new Error('Transport was not attached'); };
        const acp: typeof attachAcpSession = ({ send }) => {
          report = model => send({ event: 'agent', payload: { type: 'status', label: 'model', model } });
          return { hasFatalError: () => false, getDurableSessionId: () => null, completedSuccessfully: () => true, abort() {} };
        };
        const pi: typeof attachPiRpcSession = ({ send }) => {
          report = model => send({ event: 'agent', payload: { type: 'status', label: 'model', model } });
          return { hasFatalError: () => false, getLastSessionPath: () => null, abort() {} };
        };
        const executor = create({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {},
          applyAgentLaunchEnv: ({ env }) => env, attachAcpSession: acp, attachPiRpcSession: pi }) });
        const { run } = await lifecycle.start({ contextRef: 'aliases' });
        await executor.run({ runId: run.id, agentId: agent.id, cwd: '/workspace', prompt: 'hello' });
        if (format === 'claude-stream-json') report = model => child.stdout.emit('data', `${JSON.stringify({ type: 'system', subtype: 'init', model, tools: [] })}\n`);
        for (const model of ['vendor-model', 'cli-pinned', 'vendor-next', 'cli-next']) report(model);
        child.emit('close', 0, null);
        await lifecycle.waitForTerminal({ runId: run.id });
        const receipts: unknown[] = [];
        await lifecycle.stream({ runId: run.id, onEvent: event => {
          if (event.kind === 'agent' && event.payload.type === 'status' && ['starting_model', 'model_switch', 'observed_model'].includes(event.payload.label)) receipts.push(event.payload);
        } });
        expect(receipts).toEqual([
          { type: 'status', label: 'starting_model', model: 'cli-pinned' },
          { type: 'status', label: 'model_switch', model: 'cli-next', previousModel: 'cli-pinned', detail: 'Previous model: cli-pinned' },
        ]);
      });
    }
  });
}

it.each(['default', 'native-routing-alias'])('trusted parity leaves default or explicit model selection to the native CLI (%s)', async model => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def(); let selections = 0; const args: string[][] = [];
  agent.buildArgs = (_input, { options = {} } = {}) => options.model && options.model !== 'default' ? ['--model', options.model] : [];
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: ((_command: string, argv: readonly string[]) => { args.push([...argv]); throw new Error('fixture stops before spawn'); }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, resolveModelForLaunch: async () => { selections++; throw new Error('No concrete model evidence'); }, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: 'parity' });
  await expect(executor.run({ runId: run.id, agentId: agent.id, cwd: '/workspace', prompt: 'hello' },
    { cliParity: true, nativeToolAccess: true, nativeCapabilities: { userMcp: true }, permissionMode: 'bypass', model })).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  expect(selections).toBe(0); expect(args).toEqual([model === 'default' ? [] : ['--model', model]]);
});

it('checks an explicit effort before a trusted parity launch sends a prompt', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def(); let spawned = false;
  agent.discoverModels = async ({ context }) => ({ ...(await fixtureModelDiscovery.discoverModels({ context })),
    models: [{ id: 'cli-pinned', label: 'Pinned', identityKind: 'concrete', reasoning: [{ id: 'high', label: 'High' }] }] });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: (() => { spawned = true; throw new Error('Must not spawn'); }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: 'parity-effort' });
  await expect(executor.run({ runId: run.id, agentId: agent.id, cwd: '/workspace', prompt: 'hello' },
    { cliParity: true, nativeToolAccess: true, nativeCapabilities: { userMcp: true }, permissionMode: 'bypass', model: 'cli-pinned', reasoning: 'turbo' }))
    .rejects.toMatchObject({ code: 'AGENT_MODEL_UNRESOLVED', message: "AgentExecutor: Unknown effort 'turbo' for 'fixture'. Available effort levels: high." });
  expect(spawned).toBe(false);
});

// A saved "Default" or "Max" from before those options left the picker launches at the model's
// own default level, and the CLI is told that level explicitly.
it.each([undefined, 'default', 'max'])('hands buildArgs the model default level for the saved effort %j', async reasoning => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def(); const efforts: unknown[] = [];
  agent.discoverModels = async ({ context }) => ({ ...(await fixtureModelDiscovery.discoverModels({ context })),
    models: [{ id: 'cli-pinned', label: 'Pinned', identityKind: 'concrete', reasoning: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultReasoning: 'high' }] });
  agent.buildArgs = (_input, { options = {} } = {}) => { efforts.push(options.reasoning); return ['--model', options.model!]; };
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: (() => { throw new Error('Fixture stops before a real process'); }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: `legacy-effort-${String(reasoning)}` });
  await expect(executor.run({ runId: run.id, agentId: agent.id, cwd: '/workspace', prompt: 'hello' }, { model: 'cli-pinned', ...(reasoning === undefined ? {} : { reasoning }) }))
    .rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  expect(efforts).toEqual(['high']);
});

it.each([false, true])('W5 forwards launch-scoped discovery context and declared env (parity %s)', async cliParity => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def();
  agent.env = { ENABLE_TOOL_SEARCH: 'false', DECLARED: 'default' };
  const contexts: unknown[] = [];
  const spawnEnvs: unknown[] = [];
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn: ((_command: string, _args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
      spawnEnvs.push(options.env); throw new Error('Stop before process creation');
    }) as unknown as typeof nodeSpawn }), agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, resolveModelForLaunch: async ({ context }) => {
      contexts.push(context);
      return { model: 'selected', catalog: await fixtureModelDiscovery.discoverModels({ context }),
        resolution: { status: 'resolved', id: 'selected', source: 'rpc', resolvedAt: '2026-10-06T00:00:00.000Z', launchFingerprint: 'fixture' } };
    }, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: 'w5-model-context' });
  await expect(executor.run({ runId: run.id, agentId: agent.id, prompt: 'hello', cwd: '/workspace' }, {
    cliParity, permissionMode: 'bypass', model: 'default', resumeSessionId: 'prior', newSessionId: 'new',
    settingSources: [], settings: '{}', env: { DECLARED: 'override' },
  })).rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  expect(contexts).toEqual(cliParity ? [] : [{ executable: '/fake', cwd: '/workspace', env: { ENABLE_TOOL_SEARCH: 'false', DECLARED: 'override' }, resumeSessionId: 'prior', settingSources: [], settings: '{}' }]);
  expect(spawnEnvs).toEqual([cliParity ? { DECLARED: 'override' } : { ENABLE_TOOL_SEARCH: 'false', DECLARED: 'override' }]);
  expect((await lifecycle.waitForTerminal({ runId: run.id })).state).toBe('failed');
});

it.each([{ reasoning: 'high' }, { disallowedTools: ['Write'] }])('keeps CLI default when discovery lacks a pick with %o', async policy => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def();
  agent.resolveDefaultModel = async () => ({ status: 'unresolved', reason: 'No default' });
  const args: string[][] = [];
  agent.buildArgs = (_, { options = {} } = {}) => [
    ...(options.model ? ['--model', options.model] : []),
    ...(options.reasoning ? ['--effort', options.reasoning] : []),
    ...(options.disallowedTools ?? []),
  ];
  const spawn = ((_command: string, argv: readonly string[]) => {
    args.push([...argv]);
    throw new Error('Stop at spawn');
  }) as unknown as typeof nodeSpawn;
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }),
    agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch,
      ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: 'fixture' });
  await expect(executor.run({ runId: run.id, agentId: agent.id, cwd: process.cwd(), prompt: 'hello' }, policy))
    .rejects.toMatchObject({ code: 'AGENT_SPAWN_FAILED' });
  expect(args).toEqual(['reasoning' in policy ? ['--effort', 'high'] : ['Write']]);
});

it.each(['resume', 'unsupported effort'] as const)('keeps the refusal for %s without a model pick', async scenario => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const agent = def();
  agent.discoverModels = async ({ context }) => ({ ...(await fixtureModelDiscovery.discoverModels({ context })),
    models: [{ id: 'cli-pinned', label: 'Pinned', identityKind: 'concrete', reasoning: [{ id: 'low', label: 'Low' }] }] });
  if (scenario === 'resume') agent.resolveDefaultModel = async () => ({ status: 'unresolved', reason: 'Session metadata missing' });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({}),
    agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch,
      ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env }) });
  const { run } = await lifecycle.start({ contextRef: 'fixture' });
  await expect(executor.run({ runId: run.id, agentId: agent.id, cwd: process.cwd(), prompt: 'hello' },
    { reasoning: 'high', ...(scenario === 'resume' ? { resumeSessionId: 'prior' } : {}) }))
    .rejects.toMatchObject({ code: 'AGENT_MODEL_UNRESOLVED', ...(scenario === 'resume' ? {} : { message: expect.stringContaining("Unknown effort 'high'") }) });
});

/** Starts a run that stops at the spawn, and returns its argv or its refusal. */
async function resumedRun(optional: NonNullable<Parameters<ReturnType<typeof createAgentExecutor>['run']>[1]>, change: Partial<RuntimeAgentDef> = {},
  ports: Parameters<typeof agentRuntimeFixture>[0] = {}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const args: string[][] = [];
  // The real launch resolver, over a CLI that lists no models and names no default.
  const agent: RuntimeAgentDef = { id: 'fixture', name: 'Fixture', bin: 'fixture', versionArgs: [], streamFormat: 'plain', promptViaStdin: true,
    fallbackModels: [{ id: 'default', label: 'Default' }],
    buildArgs: (_required, { options = {} } = {}) => options.model ? ['--model', options.model] : [], ...change };
  const spawn = ((_command: string, argv: readonly string[]) => { args.push([...argv]); throw new Error('Stop at spawn'); }) as unknown as typeof nodeSpawn;
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: runtimeFixture({ spawn }),
    agentRuntime: agentRuntimeFixture({ getAgentDef: () => agent, resolveAgentLaunch: () => launch, ensureAgentCapabilities: async () => {}, applyAgentLaunchEnv: ({ env }) => env, ...ports }) });
  const { run } = await lifecycle.start({ contextRef: 'resume' });
  const error = await executor.run({ runId: run.id, agentId: agent.id, cwd: process.cwd(), prompt: 'hello' },
    { resumeSessionId: 'prior', ...optional }).then(() => undefined, (reason: unknown) => reason as AgentExecutorError);
  const codes: unknown[] = [];
  await lifecycle.stream({ runId: run.id, onEvent: event => { if (event.kind === 'error') codes.push((event.payload.error as { code?: unknown } | undefined)?.code); } });
  return { args, code: error?.code, codes };
}

describe('resuming a session', () => {
  const parities = [{ cliParity: false }, { cliParity: true, permissionMode: 'bypass' as const }];

  it.each(parities)('names the saved model on the command line, so the CLI cannot switch it: %o', async parity => {
    expect((await resumedRun({ ...parity, resumedModelId: 'vendor-model-9' })).args).toEqual([['--model', 'vendor-model-9']]);
  });

  it.each(parities)('resumes on the CLI default when the session started there: %o', async parity => {
    for (const saved of [{ resumedModelId: 'default' }, { resumedModelId: 'default', resumedModelWasDefault: true }, { resumedModelWasDefault: true }]) {
      expect((await resumedRun({ ...parity, ...saved })).args).toEqual([[]]);
    }
  });

  const parity = { cliParity: true, permissionMode: 'bypass' as const };
  const listing: Partial<RuntimeAgentDef> = {
    discoverModels: async ({ context }) => ({ ...(await fixtureModelDiscovery.discoverModels({ context })),
      models: [{ id: 'listed-model', label: 'Listed', identityKind: 'concrete', reasoning: [{ id: 'high', label: 'High' }] }] }),
    resolveDefaultModel: async () => ({ status: 'unresolved', reason: 'Not listed' }),
    buildArgs: (_required, { options = {} } = {}) => [options.model, options.reasoning, options.selectionSource].filter((value): value is string => Boolean(value)),
  };

  it('names an automatic choice where no discovery runs, and leaves its effort to the CLI', async () => {
    const saved = { ...parity, resumedModelId: 'vendor-model-9', resumedModelWasDefault: true };
    expect((await resumedRun(saved)).args).toEqual([['--model', 'vendor-model-9']]);
    expect((await resumedRun(saved, listing)).args).toEqual([['vendor-model-9', 'discovery']]);
    expect((await resumedRun({ ...saved, model: 'picked' }, listing)).args).toEqual([['picked']]);
  });

  it.each([{ cliParity: false }, parity])('keeps a saved model the list no longer names beside an explicit effort: %o', async mode => {
    expect(await resumedRun({ ...mode, resumedModelId: 'vendor-model-9', reasoning: 'high' }, listing))
      .toEqual({ args: [['vendor-model-9', 'high']], code: 'AGENT_SPAWN_FAILED', codes: ['AGENT_SPAWN_FAILED'] });
  });

  it('does not treat a saved pick as an automatic choice', async () => {
    expect((await resumedRun({ cliParity: false, resumedModelId: 'vendor-model-9' }, listing)).args).toEqual([['vendor-model-9']]);
  });

  it.each([
    [{ resumedModelId: 'vendor-model-9' }, 'vendor-model-9'], [{ resumedModelId: 'vendor-model-9', resumedModelWasDefault: true }, 'vendor-model-9'],
    [{ resumedModelId: 'vendor-model-9', model: 'picked' }, 'picked'], [{ resumedModelId: 'default' }, undefined],
  ])('prepares the launch environment for the model of %o', async (saved, model) => {
    const applied: unknown[] = [];
    await resumedRun({ ...parity, ...saved }, {}, { applyAgentLaunchEnv: required => { applied.push(required.model); return required.env; } });
    expect(applied).toEqual([model]);
  });

  it('asks the CLI record when the host saved nothing, and refuses with its own code when that is silent', async () => {
    const recorded = await resumedRun({ cliParity: false }, { readSessionModel: async ({ sessionId }) => `recorded-for-${sessionId}` });
    expect(recorded.args).toEqual([['--model', 'recorded-for-prior']]);
    const unknown = await resumedRun({ cliParity: false }, { readSessionModel: async () => undefined });
    expect(unknown).toEqual({ args: [], code: 'AGENT_RESUMED_MODEL_UNKNOWN', codes: ['AGENT_RESUMED_MODEL_UNKNOWN'] });
  });
});
