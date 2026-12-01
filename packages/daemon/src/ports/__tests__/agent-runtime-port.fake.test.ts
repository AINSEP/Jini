/** Self-checks of the port fake: a launcher test relies on its call log, so the log must show what was really passed. */
import { expect, it } from 'vitest';
import { fakeAgentDef, fakeAgentRuntimePort } from './agent-runtime-port.fake.js';
import { createFakeChild } from './fakes/process.js';
import type { ChildProcess } from 'node:child_process';

it('records each call with its required and optional arguments, in order', async () => {
  const port = fakeAgentRuntimePort();
  const def = port.defs.get({ id: 'fixture' })!;
  port.launch.resolve({ def }, { configuredEnv: { A: '1' } });
  await port.launch.preparePromptFile({ def, prompt: 'p', label: 'l' });
  expect(port.calls.map(call => call.member)).toEqual(['defs.get', 'launch.resolve', 'launch.preparePromptFile']);
  expect(port.calls[1]).toEqual({ member: 'launch.resolve', required: { def }, optional: { configuredEnv: { A: '1' } } });
});

it('answers undefined for an unprobed capability map and the map a test seeded on defs', () => {
  const port = fakeAgentRuntimePort({}, { capabilities: new Map([['fixture', { appendSystemPrompt: false }]]) });
  expect(port.defs.capabilities({ defId: 'other' })).toBeUndefined();
  expect(port.defs.capabilities({ defId: 'fixture' })).toEqual({ appendSystemPrompt: false });
});

it('lets a test replace one group and keeps the others recording', () => {
  const port = fakeAgentRuntimePort({}, { failures: { startupMessage: () => 'custom' } });
  expect(port.failures.startupMessage({ stage: 'spawn', error: new Error('x') })).toBe('custom');
  expect(fakeAgentDef({ id: 'a' }).buildArgs({ prompt: 'hello', imagePaths: [] })).toEqual(['hello']);
  expect(port.launch.hostEnvNames()).toEqual([]);
  expect(port.calls.map(call => call.member)).toEqual(['launch.hostEnvNames']);
});

it('fails with plain words when a test reaches a session it did not supply', () => {
  const port = fakeAgentRuntimePort();
  expect(() => port.sessions.attachPiRpc({ child: {} as never, prompt: 'p', send: () => {} })).toThrow(
    'fakeAgentRuntimePort: sessions.attachPiRpc was called but the test supplied no session. Pass { sessions: { ... } } to fakeAgentRuntimePort.');
});

it('binds the supplied definition and records capability preparation without inventing capabilities', async () => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'custom' }, { bin: 'custom-cli' });
  const probe = { def, launchPath: '/opt/custom-cli', env: { TOKEN: 'fixture' } };
  expect(port.defs.bind({ def })).toBe(def);
  expect(await port.defs.ensureCapabilities(probe)).toBeUndefined();
  expect(port.defs.capabilities({ defId: def.id })).toBeUndefined();
  expect(port.calls).toEqual([
    { member: 'defs.bind', required: { def }, optional: undefined },
    { member: 'defs.ensureCapabilities', required: probe, optional: undefined },
    { member: 'defs.capabilities', required: { defId: 'custom' }, optional: undefined },
  ]);
});

it('copies launch env and records toolchain and native policy inputs unchanged', () => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'custom' });
  const env = { PATH: '/host/bin', TOKEN: 'fixture' };
  const launch = { childPathPrepend: ['/agent/bin'] };
  const options = { nodeBinDir: '/node/bin', appendPathDirs: ['/tools/bin'] };
  const applied = port.launch.applyEnv({ env, launch }, options);
  expect(applied).toEqual({ PATH: '/host/bin', TOKEN: 'fixture' });
  expect(applied).not.toBe(env);
  applied.PATH = '/changed';
  expect(env.PATH).toBe('/host/bin');
  expect(port.launch.toolchainBinDirs({}, { env })).toEqual([]);
  const policy = { nativeToolAccess: false, permissionMode: 'restricted' as const };
  expect(port.launch.planRun({ def, policy })).toEqual({ verdict: 'RUN', loadsOwn: false, bridged: false });
  expect(port.launch.resolveNativeToolPolicy({ def, policy })).toBe(policy);
  expect(port.calls).toEqual([
    { member: 'launch.applyEnv', required: { env, launch }, optional: options },
    { member: 'launch.toolchainBinDirs', required: {}, optional: { env } },
    { member: 'launch.planRun', required: { def, policy }, optional: undefined },
    { member: 'launch.resolveNativeToolPolicy', required: { def, policy }, optional: undefined },
  ]);
});

it('records budget and log requests and declines to stage unnecessary files', async () => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'custom' });
  const prompt = { def, composed: { args: ['hello'] } };
  const binary = { def, resolvedBin: 'custom.cmd', args: ['hello'] };
  expect(port.launch.promptArgvBudget(prompt, { platform: 'win32' })).toBeNull();
  expect(port.launch.windowsCmdShimBudget(binary)).toBeNull();
  expect(port.launch.windowsDirectExeBudget(binary)).toBeNull();
  expect(await port.launch.prepareLogFile({ def, label: 'run-7' })).toBeNull();
  expect(port.calls).toEqual([
    { member: 'launch.promptArgvBudget', required: prompt, optional: { platform: 'win32' } },
    { member: 'launch.windowsCmdShimBudget', required: binary, optional: undefined },
    { member: 'launch.windowsDirectExeBudget', required: binary, optional: undefined },
    { member: 'launch.prepareLogFile', required: { def, label: 'run-7' }, optional: undefined },
  ]);
});

it('records filesystem probes and returns detached directories and the requested runtime path', async () => {
  const port = fakeAgentRuntimePort();
  const input = { filesystemRoot: '/workspace', cwd: '/workspace/sub' };
  const dirs = ['/reference', '/docs'];
  const probe = { agentId: 'custom', launchPath: '/bin/custom', env: { A: 'b' } };
  expect(port.filesystem.validateLaunch(input)).toBe('/workspace');
  const validated = port.filesystem.validateReadOnlyExtraDirs({ filesystemRoot: '/workspace', dirs }, { homeDir: '/home/test' });
  expect(validated).toEqual(['/reference', '/docs']);
  expect(validated).not.toBe(dirs);
  expect(await port.filesystem.assertSupport(probe)).toBe(true);
  expect(await port.filesystem.createSupportProbe()(probe)).toBe(true);
  expect(port.filesystem.runtimePaths({ launchPath: '/bin/custom' })).toEqual(['/bin/custom']);
  const settings = { options: { filesystemRoot: '/workspace', model: 'fixture-model' } };
  expect(port.filesystem.settings(settings, { platform: 'linux' })).toBe('{}');
  expect(port.calls).toEqual([
    { member: 'filesystem.validateLaunch', required: input, optional: undefined },
    { member: 'filesystem.validateReadOnlyExtraDirs', required: { filesystemRoot: '/workspace', dirs }, optional: { homeDir: '/home/test' } },
    { member: 'filesystem.assertSupport', required: probe, optional: undefined },
    { member: 'filesystem.createSupportProbe', required: undefined, optional: undefined },
    { member: 'filesystem.supportProbe', required: probe, optional: undefined },
    { member: 'filesystem.runtimePaths', required: { launchPath: '/bin/custom' }, optional: undefined },
    { member: 'filesystem.settings', required: settings, optional: { platform: 'linux' } },
  ]);
});

it.each([undefined, 'chosen-model', ''])('resolves the offline catalog with model %j and records launch context', async model => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'custom' });
  const context = { executable: '/bin/custom', cwd: '/work', env: {}, ...(model === undefined ? {} : { model }) };
  const signal = new AbortController().signal;
  const result = await port.models.resolveForLaunch({ def, context }, { signal });
  const expected = model === undefined ? 'fake-model' : model;
  expect(result).toEqual({
    model: expected,
    resolution: { status: 'resolved', id: expected, source: 'offline-fallback', resolvedAt: '1970-01-01T00:00:00.000Z', launchFingerprint: 'fake' },
    catalog: { models: [], source: 'offline-fallback', freshness: 'offline-fallback', fetchedAt: '1970-01-01T00:00:00.000Z', expiresAt: '1970-01-01T00:00:00.000Z', coverage: 'configured', launchFingerprint: 'fake', diagnostics: [] },
  });
  expect(port.models.identityKind({ id: expected })).toBe('concrete');
  expect(port.calls).toEqual([
    { member: 'models.resolveForLaunch', required: { def, context }, optional: { signal } },
    { member: 'models.identityKind', required: { id: expected }, optional: undefined },
  ]);
});

it('records all stream factories without emitting fabricated parser events', () => {
  const port = fakeAgentRuntimePort();
  const events: Record<string, unknown>[] = [];
  const onEvent = (event: Record<string, unknown>) => { events.push(event); };
  const input = { onEvent };
  const jsonInput = { kind: 'custom-json', onEvent };
  const options = { costBasis: 'run' as const };
  const streams = [port.streams.claude(input, options), port.streams.qoder(input), port.streams.jsonEvents(jsonInput)];
  for (const stream of streams) { stream.feed({ chunk: '{"type":"text"}\n' }); stream.flush(); }
  expect(events).toEqual([]);
  expect(port.calls).toEqual([
    { member: 'streams.claude', required: input, optional: options },
    { member: 'streams.qoder', required: input, optional: undefined },
    { member: 'streams.jsonEvents', required: jsonInput, optional: undefined },
  ]);
});

it('records an unsupplied ACP session before refusing and formats startup failures', () => {
  const port = fakeAgentRuntimePort();
  const input = { child: createFakeChild({ pid: 42 }) as unknown as ChildProcess, prompt: 'start', send: () => {} };
  const options = { cwd: '/work' };
  expect(() => port.sessions.attachAcp(input, options)).toThrow(new Error(
    'fakeAgentRuntimePort: sessions.attachAcp was called but the test supplied no session. Pass { sessions: { ... } } to fakeAgentRuntimePort.'));
  expect(port.failures.startupMessage({ stage: 'spawn', error: 'permission denied' }, { notice: 'retry' })).toBe('spawn: permission denied');
  expect(port.calls).toEqual([
    { member: 'sessions.attachAcp', required: input, optional: options },
    { member: 'failures.startupMessage', required: { stage: 'spawn', error: 'permission denied' }, optional: { notice: 'retry' } },
  ]);
});
