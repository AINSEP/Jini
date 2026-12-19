import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROVIDER_ID_PATTERN } from '@jini-ai/core/provider-registry';
import { validateManifest, type ManifestHostPorts, type PluginSdkBinding } from '@jini-ai/plugins/host';

// Root: the trace plugin shipped a provider id with a hyphen that core's frozen provider-id grammar
// refuses, and no test ran packaged manifests through the host validator. Every packaged manifest
// goes through the real validator here, so an id the host refuses fails this file, not a nightly.
const srcRoot = fileURLToPath(new URL('..', import.meta.url));
const binding: PluginSdkBinding = {
  hookIds: [], hookSemantics: {}, beforeSaveHook: 'unused', runtimeSdkVersion: '0.1.0',
  buildSdk: ({ sdk }) => sdk, definePlugin: definition => ({ definition }), readDefinedPlugin: () => null,
};
const folders = readdirSync(srcRoot, { withFileTypes: true }).filter(entry => entry.isDirectory())
  .map(entry => entry.name).filter(name => {
    try { readFileSync(path.join(srcRoot, name, 'jini.plugin.json')); return true; } catch { return false; }
  });

function read(folder: string): { id: string; capabilities?: string[]; contributes?: { providers?: { contract: string; id: string }[] } } {
  return JSON.parse(readFileSync(path.join(srcRoot, folder, 'jini.plugin.json'), 'utf8'));
}

it('finds the packaged manifests this guard is meant to cover', () => {
  expect(folders.length).toBeGreaterThanOrEqual(11);
});

describe.each(folders)('packaged manifest %s', folder => {
  it('passes the host manifest validator with zero errors', () => {
    const manifest = read(folder);
    const host: ManifestHostPorts = {
      identityNamespace: 'jini', pluginSdkBinding: binding, capabilityVocabulary: manifest.capabilities ?? [], coreOwnerName: 'host',
      declarativeContentTypes: {
        validateManifest: () => ({ errors: [] }), parse: () => ({ decls: [], errors: [] }),
        plan: async () => ({ conflicts: [], items: [] }), apply: async () => {},
      },
    };
    // Chart manifests name client assets that only exist, digest-covered, after `build.ts` packs them,
    // so BROWSER_PROVIDER_INVALID is that build's check (artifact.integration.test.ts). Everything else must be clean.
    const errors = validateManifest({ ...host, manifest, folderName: manifest.id, builtInIds: [] }).errors
      .filter(error => error.code !== 'BROWSER_PROVIDER_INVALID');
    expect(errors).toEqual([]);
  });

  it('declares only provider ids and contracts that match the frozen core grammar', () => {
    for (const { contract, id } of read(folder).contributes?.providers ?? []) {
      expect({ contract, ok: PROVIDER_ID_PATTERN.test(contract) }).toEqual({ contract, ok: true });
      expect({ id, ok: PROVIDER_ID_PATTERN.test(id) }).toEqual({ id, ok: true });
    }
  });
});
