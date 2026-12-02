import { createToolRegistry } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { credential, finish, fixture, stubExecutor, URL } from './fixture.js';

it('the fixture catalog supplies empty descriptions and refuses unknown tool ids', () => {
  const f = fixture();
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: 'bare-tool', inputSchema: { type: 'object' } },
    policy: { authorize: () => 'allow' }, handler: async () => 'unused' });
  const catalog = f.tools.catalog({ registry });
  expect(catalog.search({ query: 'anything' })).toEqual([
    { id: 'bare-tool', description: '', source: 'fixture-source', score: 0 },
  ]);
  expect(catalog.describe({ id: 'bare-tool' })).toEqual({
    id: 'bare-tool', description: '', inputSchema: { type: 'object' }, source: 'fixture-source',
  });
  expect(catalog.describe({ id: 'not-registered' })).toBeNull();
});

it('the credential helper fails fast before construction and when injection has no credential', () => {
  const f = fixture();
  const make = stubExecutor();
  const required = { lifecycle: createRunLifecycle({ eventLog: f.eventLog }), hostEnv: {},
    runtime: f.required.run.runtime, agentRuntime: f.required.run.agentRuntime };
  expect(() => credential(make)).toThrow('host did not configure a callback credential');
  make(required);
  expect(() => credential(make)).toThrow('host did not configure a callback credential');
  const withoutCredential = stubExecutor();
  withoutCredential(required, { mcpJsonInjection: { command: 'bridge', daemonUrl: URL } });
  expect(() => credential(withoutCredential)).toThrow('host did not configure a callback credential');
});

it('the scripted executor forwards default options and the exact lifecycle to its run callback', async () => {
  const f = fixture();
  const lifecycle = createRunLifecycle({ eventLog: f.eventLog });
  const run = vi.fn<NonNullable<Parameters<typeof stubExecutor>[0]>>(async () => {});
  const executor = stubExecutor(run)({ lifecycle, hostEnv: {}, runtime: f.required.run.runtime,
    agentRuntime: f.required.run.agentRuntime });
  const input = { runId: 'fixture-run', agentId: 'agent-a', prompt: 'hello', cwd: '/work' };
  await executor.run(input);
  expect(run.mock.calls).toEqual([[input, {}, lifecycle]]);
});

it('the default executor leaves terminal ownership to the test and refuses to claim message delivery', async () => {
  const f = fixture();
  const lifecycle = createRunLifecycle({ eventLog: f.eventLog });
  const executor = stubExecutor()({ lifecycle, hostEnv: {}, runtime: f.required.run.runtime,
    agentRuntime: f.required.run.agentRuntime });
  const { run } = await lifecycle.start({ contextRef: 'fixture-default' });
  await executor.run({ runId: run.id, agentId: 'agent-a', prompt: 'hold', cwd: '/work' });
  expect((await lifecycle.get({ runId: run.id }))?.state).toBe('running');
  expect(await executor.sendUserMessage({ runId: run.id, text: 'steer' })).toBe('not-running');
  expect(executor.claimUserMessages({ runId: run.id, via: 'check_messages' })).toEqual([]);
  expect((await lifecycle.get({ runId: run.id }))?.state).toBe('running');
  await finish(lifecycle, run.id);
});
