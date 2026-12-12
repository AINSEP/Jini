import { expect, it } from 'vitest';
import type { PluginManifest } from '../../manifest.js';
import { createPackagedProviderLoad } from '../../node/packaged-provider.js';

it('refuses tier-2 before handing a worker plugin to the in-process importer', () => {
  const manifest: PluginManifest = {
    id: 'worker', name: 'Worker', version: '1.0.0', sdkRange: '^1.0.0', engine: 1, tier: 'tier-2',
    capabilities: ['providers.register'], hooks: [], fields: [], integrity: {},
  };
  expect(() => createPackagedProviderLoad({ manifest, manifestPath: '/worker/jini.plugin.json', hostSdkVersion: '1.0.0' }))
    .toThrow(expect.objectContaining({
      name: 'PackagedProviderPluginError', code: 'PROVIDER_PLUGIN_TIER_UNSUPPORTED', pluginId: 'worker',
      message: 'Provider plugin worker declares tier-2. Only tier-3 is supported by the headless provider host.',
    }));
});
