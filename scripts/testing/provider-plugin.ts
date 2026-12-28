/** Shared pack-test access to the provider builder (workspace source; the published provider-plugins package ships only payloads). */
export { buildProviderPlugin, ADAPTER_FILE, POSTHOG_SDK_INTEGRITY, SDK_FILE } from '../../packages/provider-plugins/scripts/build.js';

import { readFileSync } from 'node:fs';
import { expect } from 'vitest';

/**
 * Only host subpaths use these libraries. Sealed plugin payloads are tested with all of them absent.
 * The shared distribution's tsrs-emitted host subpaths (dist/xai/routes.js, dist/model-proxy-*) run in the host's process
 * and import core's route kit and proxy-provider kit at runtime, so the package declares core and protocol as
 * host-supplied peers (one host-owned core instance, never a private copy; 8cff6fb196, 73ab131069). better-sqlite3 is an
 * optional peer for the default local trace. The packed package installs alone, with no runtime dependencies of its own.
 * Packages version independently, so each peer range follows that peer's own release, not this distribution's.
 */
export function assertProviderDistributionDependencies(pkg: {
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}): void {
  const peerVersion = (name: string): string => {
    const manifest = new URL(`../../packages/${name}/package.json`, import.meta.url);
    return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version;
  };
  expect(pkg.devDependencies?.['@jini-ai/plugins']).toBe('workspace:^');
  expect(pkg.dependencies).toBeUndefined();
  expect(pkg.optionalDependencies).toBeUndefined();
  expect(pkg.peerDependencies).toEqual({
    '@jini-ai/core': `^${peerVersion('core')}`,
    '@jini-ai/protocol': `^${peerVersion('protocol')}`,
    'better-sqlite3': '^13.0.0',
  });
  expect(pkg.peerDependenciesMeta).toEqual({ 'better-sqlite3': { optional: true } });
}
