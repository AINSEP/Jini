import { expect, test, vi } from 'vitest';
import { createPluginHost, type PluginHostDeps } from '../plugin-host/index.js';

test('a batch of installs shares one lock and one admission inventory', async () => {
  const discoverPlugins = vi.fn(async () => []);
  const listInstalled = vi.fn(async () => []);
  let locks = 0;
  const deps = {
    discoverPlugins, lifecycle: { listInstalled }, warn: () => {}, mcp: {}, mcpPorts: {},
    withLock: ({ run }: { run: () => Promise<unknown> }) => { locks += 1; return run(); },
  } as unknown as PluginHostDeps<never>;
  const host = createPluginHost({ deps });
  const candidate = { id: 'acme/mail', family: 'agent-plugin' as const, localId: 'mail' };
  await host.withInstallIdentityBatch({ run: async admit => {
    expect(await admit({ candidate, run: async () => 'first' })).toBe('first');
    await admit({ candidate: { ...candidate, id: 'acme/chat', localId: 'chat' }, run: async () => 'second' });
    const run = vi.fn(async () => 'never');
    // Another local name may not claim an id this batch has just published.
    await expect(admit({ candidate: { ...candidate, localId: 'alias' }, run })).rejects.toThrow("Duplicate plugin id 'acme/mail'.");
    expect(run).not.toHaveBeenCalled();
  } });
  expect([locks, discoverPlugins.mock.calls.length, listInstalled.mock.calls.length]).toEqual([1, 1, 1]);
});
