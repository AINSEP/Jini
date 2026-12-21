/** Shared pack-test access to the provider builder (workspace source; the published provider-plugins package ships only payloads). */
export { buildProviderPlugin, ADAPTER_FILE, POSTHOG_SDK_INTEGRITY, SDK_FILE } from '../../packages/provider-plugins/scripts/build.js';

import { readFileSync } from 'node:fs';
import { expect } from 'vitest';

/** Only host subpaths use these libraries. Sealed plugin payloads are tested with all of them absent. */
export function assertProviderDistributionDependencies(pkg: {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}): void {
  const peerVersion = (name: string): string => {
    const manifest = new URL(`../../packages/${name}/package.json`, import.meta.url);
    return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version;
  };
  expect(pkg.dependencies).toEqual({
    '@jini-ai/analytics': 'workspace:^',
    '@jini-ai/diagnostics': 'workspace:^',
    '@jini-ai/plugins': 'workspace:^',
  });
  expect(pkg.optionalDependencies ?? {}).toEqual({});
  expect(pkg.peerDependencies).toEqual({
    '@jini-ai/core': `^${peerVersion('core')}`,
    '@jini-ai/protocol': `^${peerVersion('protocol')}`,
    'better-sqlite3': '^13.0.0',
  });
  expect(pkg.peerDependenciesMeta).toEqual({ 'better-sqlite3': { optional: true } });
}
