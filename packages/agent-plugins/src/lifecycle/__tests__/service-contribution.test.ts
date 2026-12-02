import { expect, it, vi } from 'vitest';
import { createPluginContributionLoader } from '../contribution-loader.js';
import { definePluginServiceContribution } from '../service-contribution.js';

it.each(['channel', 'feed-parser', 'offline-schema-upgrade'] as const)('loads a %s only through active trusted contributions and binds host scope', async kind => {
  const scope = Object.freeze({ workspaceId: 'host-space' });
  const service = { invoke: vi.fn() };
  const create = vi.fn(() => service);
  const findPackages = vi.fn(async () => [{ trusted: { pluginId: 'sample', packageRoot: '/installed' } }]);
  const loader = createPluginContributionLoader({ findPackages, readFile: async () => '{}', importModule: async () => ({ exported: { create } }) });
  const definition = definePluginServiceContribution({ kind, scope, filename: 'services.json',
    parse: () => ({ ok: true, descriptors: [{ id: 'sample-service', module: 'service.mjs' }] }),
    validate: ({ exported }) => exported === service ? service : 'wrong service' });
  const result = await loader.loadPluginContributions({ workspaceId: 'host-space', definition }, { requireActive: false });
  expect(findPackages.mock.calls).toEqual([[{ workspaceId: 'host-space', filename: 'services.json', contribution: `${kind} providers`, requireActive: true }]]);
  expect(create.mock.calls).toEqual([[{ scope }]]);
  expect(result).toEqual({ items: [{ contract: kind, pluginId: 'sample', definition: { id: 'sample-service', provider: service } }], refusals: [] });
});

it('isolates a throwing service factory without exposing its error', async () => {
  const definition = definePluginServiceContribution({ kind: 'channel', scope: { workspaceId: 'w' }, filename: 'services.json',
    parse: () => ({ ok: true, descriptors: [] }), validate: () => ({}) });
  const loaded = await definition.load({ plugin: { pluginId: 'sample', packageRoot: '/installed' },
    descriptor: { id: 'sample', module: 'service.mjs' }, importModule: async () => ({ exported: { create() { throw new Error('secret'); } } }) });
  expect(loaded).toBe("channel provider 'sample' from 'sample' was not loaded: its service could not be created");
});

it('never imports services from a refused package', async () => {
  const importModule = vi.fn(async () => ({ exported: {} }));
  const loader = createPluginContributionLoader({ findPackages: async () => [{ refusal: 'inactive' }],
    readFile: async () => '{}', importModule });
  const definition = definePluginServiceContribution({ kind: 'feed-parser', scope: { workspaceId: 'w' }, filename: 'services.json',
    parse: () => ({ ok: true, descriptors: [{ id: 'feed', module: 'feed.mjs' }] }), validate: () => ({}) });
  expect(await loader.loadPluginContributions({ workspaceId: 'w', definition })).toEqual({ items: [], refusals: ['inactive'] });
  expect(importModule).not.toHaveBeenCalled();
});
