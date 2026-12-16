/** Self-checks of the port fake: a launcher test relies on its call log, so the log must show what was really passed. */
import { expect, it } from 'vitest';
import { fakeAgentDef, fakeAgentRuntimePort } from './agent-runtime-port.fake.js';
import type { AgentRuntimePort } from '../agent-runtime.js';
import { EventEmitter } from 'node:events';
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

it('binds the supplied definition and records a capability probe without seeding capabilities', async () => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'fixture' });
  const probe = { def, launchPath: '/tools/fixture', env: { TOKEN: 'test' } };
  expect(port.defs.bind({ def })).toBe(def);
  await port.defs.ensureCapabilities(probe);
  expect(port.defs.capabilities({ defId: 'fixture' })).toBeUndefined();
  expect(port.calls).toEqual([
    { member: 'defs.bind', required: { def }, optional: undefined },
    { member: 'defs.ensureCapabilities', required: probe, optional: undefined },
    { member: 'defs.capabilities', required: { defId: 'fixture' }, optional: undefined },
  ]);
});

it('copies a launch environment so edits to a child environment do not change the input', () => {
  const port = fakeAgentRuntimePort();
  const required = { env: { PATH: '/original' }, launch: { childPathPrepend: ['/tools'] } };
  const optional = { nodeBinDir: '/node', appendPathDirs: ['/extra'] };
  const env = port.launch.applyEnv(required, optional);
  expect(env).toEqual({ PATH: '/original' });
  env.PATH = '/changed';
  expect(required.env).toEqual({ PATH: '/original' });
  expect(port.calls).toEqual([{ member: 'launch.applyEnv', required, optional }]);
});

it('returns its neutral run plan and preserves the exact native policy supplied by a test', () => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'fixture' });
  const policy = { nativeToolAccess: false, nativeCapabilities: { shell: false, web: true } };
  const required = { def, policy };
  expect(port.launch.planRun(required)).toEqual({ verdict: 'RUN', loadsOwn: false, bridged: false });
  expect(port.launch.resolveNativeToolPolicy(required)).toBe(policy);
  expect(port.calls).toEqual([
    { member: 'launch.planRun', required, optional: undefined },
    { member: 'launch.resolveNativeToolPolicy', required, optional: undefined },
  ]);
});

it('records all budget and log-file requests while returning the no-staging defaults', async () => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'fixture' });
  const prompt = { def, composed: { prompt: 'hello' } };
  const windows = { def, resolvedBin: 'C:\\agent.cmd', args: ['hello'] };
  const log = { def, label: 'run-7' };
  expect(port.launch.promptArgvBudget(prompt, { platform: 'win32' })).toBeNull();
  expect(port.launch.windowsCmdShimBudget(windows)).toBeNull();
  expect(port.launch.windowsDirectExeBudget(windows)).toBeNull();
  expect(await port.launch.prepareLogFile(log)).toBeNull();
  expect(port.calls).toEqual([
    { member: 'launch.promptArgvBudget', required: prompt, optional: { platform: 'win32' } },
    { member: 'launch.windowsCmdShimBudget', required: windows, optional: undefined },
    { member: 'launch.windowsDirectExeBudget', required: windows, optional: undefined },
    { member: 'launch.prepareLogFile', required: log, optional: undefined },
  ]);
});

it('records filesystem inputs and returns copies of allowed directories', async () => {
  const port = fakeAgentRuntimePort();
  const launch = { filesystemRoot: '/workspace', cwd: '/workspace/project' };
  const extra = { filesystemRoot: '/workspace', dirs: ['/docs', '/assets'] };
  expect(port.filesystem.validateLaunch(launch)).toBe('/workspace');
  const dirs = port.filesystem.validateReadOnlyExtraDirs(extra, { homeDir: '/user' });
  expect(dirs).toEqual(['/docs', '/assets']);
  dirs.push('/local');
  expect(extra.dirs).toEqual(['/docs', '/assets']);
  const probe = { agentId: 'fixture', launchPath: '/bin/fixture', env: {} };
  expect(await port.filesystem.assertSupport(probe)).toBe(true);
  expect(await port.filesystem.localFullSupport(probe)).toBe('protected');
  expect(port.filesystem.runtimePaths({ launchPath: '/bin/fixture' })).toEqual(['/bin/fixture']);
  const settings = { options: { filesystemRoot: '/workspace' } };
  expect(port.filesystem.settings(settings, { platform: 'linux', uid: 123 })).toBe('{}');
  expect(port.calls).toEqual([
    { member: 'filesystem.validateLaunch', required: launch, optional: undefined },
    { member: 'filesystem.validateReadOnlyExtraDirs', required: extra, optional: { homeDir: '/user' } },
    { member: 'filesystem.assertSupport', required: probe, optional: undefined },
    { member: 'filesystem.localFullSupport', required: probe, optional: undefined },
    { member: 'filesystem.runtimePaths', required: { launchPath: '/bin/fixture' }, optional: undefined },
    { member: 'filesystem.settings', required: settings, optional: { platform: 'linux', uid: 123 } },
  ]);
});

it.each([
  [{}, 'fake-model'], [{ model: 'chosen-model' }, 'chosen-model'], [{ model: '' }, ''],
] as const)('model resolution uses context %j and returns a pinned offline catalog', async (selection, expected) => {
  const port = fakeAgentRuntimePort();
  const def = fakeAgentDef({ id: 'fixture' });
  const context = { executable: '/bin/fixture', cwd: '/workspace', env: {}, ...selection };
  const required = { def, context, effort: 'high' };
  const optional = { signal: new AbortController().signal };
  expect(await port.models.resolveForLaunch(required, optional)).toEqual({
    model: expected,
    resolution: { status: 'resolved', id: expected, source: 'offline-fallback', resolvedAt: '1970-01-01T00:00:00.000Z', launchFingerprint: 'fake' },
    catalog: { models: [], source: 'offline-fallback', freshness: 'offline-fallback', fetchedAt: '1970-01-01T00:00:00.000Z', expiresAt: '1970-01-01T00:00:00.000Z', coverage: 'configured', launchFingerprint: 'fake', diagnostics: [] },
  });
  expect(port.models.identityKind({ id: expected })).toBe('concrete');
  expect(port.calls).toEqual([
    { member: 'models.resolveForLaunch', required, optional },
    { member: 'models.identityKind', required: { id: expected }, optional: undefined },
  ]);
});

it.each(['claude', 'qoder', 'jsonEvents'] as const)('%s streams record their sink and remain idle when fed and flushed', kind => {
  const port = fakeAgentRuntimePort();
  const events: Record<string, unknown>[] = [];
  const required = { onEvent: (event: Record<string, unknown>) => { events.push(event); }, kind: 'fixture' };
  const stream = port.streams[kind](required);
  stream.feed({ chunk: '{"type":"message","text":"hello"}\n' });
  stream.flush();
  expect(events).toEqual([]);
  expect(port.calls).toEqual([{ member: `streams.${kind}`, required, optional: undefined }]);
});

it('records startup failures with optional context and formats the stage and thrown value', () => {
  const port = fakeAgentRuntimePort();
  const required = { stage: 'spawn', error: new Error('permission denied') };
  const optional = { exactSecrets: ['token'], notice: 'diagnostic' };
  expect(port.failures.startupMessage(required, optional)).toBe('spawn: Error: permission denied');
  expect(port.calls).toEqual([{ member: 'failures.startupMessage', required, optional }]);
});

it('an unsupplied ACP session records both argument objects before failing with the named member', () => {
  const port = fakeAgentRuntimePort();
  // The unsupplied-session contract fails before using a transport; no subprocess is needed.
  const required: Parameters<AgentRuntimePort['sessions']['attachAcp']>[0] = {
    child: new EventEmitter() as ChildProcess, prompt: 'resume this', send: () => {},
  };
  const optional = { cwd: '/workspace' };
  expect(() => port.sessions.attachAcp(required, optional)).toThrow('fakeAgentRuntimePort: sessions.attachAcp was called but the test supplied no session. Pass { sessions: { ... } } to fakeAgentRuntimePort.');
  expect(port.calls).toEqual([{ member: 'sessions.attachAcp', required, optional }]);
});
