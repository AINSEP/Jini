import { expect, it } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { credential, fixture, stubExecutor } from './fixture.js';

it('the fixture catalog preserves schemas and supplies empty descriptions for undescribed tools', () => {
  const f = fixture();
  const registry = createToolRegistry({});
  const described = { id: 'described', description: 'Read scope', inputSchema: { type: 'object' } };
  const bare = { id: 'bare', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } };
  for (const descriptor of [described, bare]) registry.register({ descriptor, policy: { authorize: () => 'allow' }, handler: async () => null });
  const catalog = f.tools.catalog({ registry });
  expect(catalog.search({ query: '' })).toEqual([
    { id: 'described', description: 'Read scope', source: 'fixture-source', score: 0 },
    { id: 'bare', description: '', source: 'fixture-source', score: 0 },
  ]);
  expect(catalog.describe({ id: 'bare' })).toEqual({ id: 'bare', description: '', inputSchema: bare.inputSchema, source: 'fixture-source' });
  expect(catalog.describe({ id: 'described' })).toEqual({ ...described, source: 'fixture-source' });
  expect(catalog.describe({ id: 'missing' })).toBeNull();
});

it('transcript operations fail fast in the host-only conversation fixture', () => {
  const f = fixture();
  expect(() => f.conversations.list({})).toThrow('a host must not call transcript operations');
  expect(f.gaps).toEqual([]);
});

it.each(['never constructed', 'without options', 'empty options', 'without credential resolver'])(
  'an executor factory %s cannot issue a callback credential', mode => {
    const make = stubExecutor();
    const f = fixture();
    const required = { lifecycle: createRunLifecycle({ eventLog: f.eventLog }), hostEnv: {},
      runtime: f.required.run.runtime, agentRuntime: f.required.run.agentRuntime };
    if (mode === 'without options') make(required);
    if (mode === 'empty options') make(required, {});
    if (mode === 'without credential resolver') make(required, { mcpJsonInjection: { command: 'bridge', daemonUrl: 'http://127.0.0.1:4321' } });
    expect(() => credential(make)).toThrow('host did not configure a callback credential');
  },
);

it('the default executor accepts runs without claiming or delivering user messages', async () => {
  const f = fixture();
  const lifecycle = createRunLifecycle({ eventLog: f.eventLog });
  const executor = stubExecutor()({ lifecycle, hostEnv: {}, runtime: f.required.run.runtime, agentRuntime: f.required.run.agentRuntime });
  await executor.run({ runId: 'run', agentId: 'fixture-agent', prompt: 'hello', cwd: '/work' });
  await expect(executor.sendUserMessage({ runId: 'run', text: 'next' })).resolves.toBe('not-running');
  expect(executor.claimUserMessages({ runId: 'run', via: 'check_messages' })).toEqual([]);
  expect(await f.eventLog.listRunIds({})).toEqual([]);
});
