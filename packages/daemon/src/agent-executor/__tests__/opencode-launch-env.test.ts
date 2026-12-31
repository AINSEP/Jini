import { createAgentRuntimeBindings, createNativeAgentRuntime } from '@jini-ai/agent-runtime';
import { createProviderEnvResolver } from '@jini-ai/agent-runtime/provider-env';
import type { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { createAgentExecutor } from '../index.js';
import { fixtureLaunchModel } from './model-discovery-fixture.js';
import { createFakeChild, launchAt } from './r8a-rig.js';
import { agentRuntimeFixture, runtimeFixture } from './runtime-fixture.js';

async function launch(hostEnv: NodeJS.ProcessEnv, model: string, credentialEnv?: Record<string, string>) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const child = createFakeChild(4305);
  const select = vi.fn(fixtureLaunchModel);
  let env: NodeJS.ProcessEnv = {};
  const start = (_command: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
    env = options.env;
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  const native = createNativeAgentRuntime({ env: hostEnv }, {
    providerEnv: { cliProviderKeys: { opencode: ['OPENCODE_API_KEY'] }, loginShell: null },
  });
  const real = createAgentRuntimeBindings({ runtime: native });
  const fixture = agentRuntimeFixture({ ensureAgentCapabilities: async () => {}, resolveModelForLaunch: select }, { env: {} });
  const executor = createAgentExecutor({
    lifecycle, hostEnv, runtime: runtimeFixture({ spawn: start as unknown as typeof spawn }),
    agentRuntime: { ...fixture, launch: { ...real.launch, resolve: launchAt('opencode') } },
  });
  const { run } = await lifecycle.start({ contextRef: 'opencode' });
  await executor.run({ runId: run.id, agentId: 'opencode', prompt: 'hi', cwd: tmpdir() }, {
    model, ...(credentialEnv ? { credentialEnv } : {}), permissionMode: 'restricted', nativeToolAccess: false,
    openCodeIsolatedProviders: { opencode: {}, openai: {} },
  });
  onTestFinished(async () => {
    child.emit('close', 0, null);
    await lifecycle.waitForTerminal({ runId: run.id });
  });
  return { env, probe: select.mock.calls[0]![0].context.env };
}

it.each([true, false])('gives discovery and the run only the host model cache (XDG override %s)', async override => {
  const home = mkdtempSync(join(tmpdir(), 'model-cache-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const cache = join(home, override ? 'custom' : '.cache');
  const dir = join(cache, 'opencode');
  mkdirSync(dir, { recursive: true });
  const catalog = JSON.stringify({ opencode: { models: { 'new-free': {} } } });
  writeFileSync(join(dir, 'models.json'), catalog);
  writeFileSync(join(dir, 'auth.json'), '{}');
  writeFileSync(join(dir, 'opencode.json'), '{}');
  const { env, probe } = await launch({ HOME: home, ...(override ? { XDG_CACHE_HOME: cache } : {}) }, 'opencode/new-free');
  expect(probe.XDG_CACHE_HOME).toBe(env.XDG_CACHE_HOME);
  const owner = JSON.parse(readFileSync(join(env.XDG_CACHE_HOME!, "..", ".jini-owner.json"), "utf8"));
  expect(owner).toMatchObject({ pid: process.pid, start: expect.any(String) });
  const staged = join(env.XDG_CACHE_HOME!, 'opencode');
  expect(staged).not.toBe(dir);
  expect(readdirSync(staged)).toEqual(['models.json']);
  expect(readFileSync(join(staged, 'models.json'), 'utf8')).toBe(catalog);
});

it.each(['opencode', 'openai'])('keeps the delegated OpenCode key only for its selected provider (%s)', async provider => {
  const key = 'fixture-from-shell';
  const resolver = createProviderEnvResolver({
    cliProviderKeys: { opencode: ['OPENCODE_API_KEY'] }, baseEnv: {},
    loginShell: async () => ({ OPENCODE_API_KEY: key }),
  });
  const { env: credentials } = await resolver.credentialEnv({ agentId: 'opencode' });
  const { env, probe } = await launch({}, provider + '/model', credentials);
  expect(probe.OPENCODE_API_KEY).toBe(provider === 'opencode' ? key : undefined);
  expect(env.OPENCODE_API_KEY).toBe(probe.OPENCODE_API_KEY);
  expect(env.OPENCODE_CONFIG_CONTENT).not.toContain(key);
});

it.each(['opencode', 'openai'])('uses the picker runtime’s opted-in environment for %s', async provider => {
  const key = 'fixture-from-env';
  const { env, probe } = await launch({ OPENCODE_API_KEY: key }, provider + '/model');
  expect(probe.OPENCODE_API_KEY).toBe(provider === 'opencode' ? key : undefined);
  expect(env.OPENCODE_API_KEY).toBe(probe.OPENCODE_API_KEY);
  expect(env.OPENCODE_CONFIG_CONTENT).not.toContain(key);
});
