import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readDefinedPlugin } from '../../runtime/plugin-export.js';
import type { PluginManifest } from '../manifest.js';
import type { PluginSdkBinding } from '../ports.js';
import type { LoadPluginRequired } from './loader.js';
import { createPluginModuleImporter } from './module-snapshot.js';
import { PackagedProviderPluginError } from './packaged-provider-errors.js';
import { hash } from './plugin-digest.js';

function noSite(): never {
  throw new Error('no site context in a headless provider host');
}

function providerBinding(hostSdkVersion: string): PluginSdkBinding {
  return {
    hookIds: [], hookSemantics: {}, beforeSaveHook: '', runtimeSdkVersion: hostSdkVersion,
    readDefinedPlugin, buildSdk: ({ sdk }) => sdk, definePlugin: definition => ({ definition }),
  };
}

/** Site installation and hook operations are unavailable. The loader owns provider capture. */
export function createPackagedProviderLoad(required: {
  manifest: PluginManifest; manifestPath: string; hostSdkVersion: string;
}): Omit<LoadPluginRequired, 'providerContributions'> {
  const { manifest, manifestPath, hostSdkVersion } = required;
  const { id, name, version, tier } = manifest;
  // Tier 1 would silently skip setup and tier 2 would look like a missing entry in loadPlugin.
  if (tier !== 'tier-3') throw new PackagedProviderPluginError({
    pluginId: id, manifestPath, code: 'PROVIDER_PLUGIN_TIER_UNSUPPORTED',
    message: `Provider plugin ${id} declares ${tier}. Only tier-3 is supported by the headless provider host.`,
  });
  return {
    manifest, entryPath: path.resolve(path.dirname(manifestPath), 'server/index.mjs'),
    record: { id, name, version, tier, source: 'built-in', status: 'valid', errors: [] },
    pluginSdkBinding: providerBinding(hostSdkVersion),
    tierPolicy: {
      execution: 'in-process', allowLoad: ({ manifest }) => manifest.tier === 'tier-3',
      siteErrors: noSite, checkInstall: noSite,
    },
    coreDeps: { getCurrentEntry: noSite, writeExtField: noSite, attachFilter: noSite },
    verifyDigest: async ({ absoluteFilePath }) => hash(await readFile(absoluteFilePath)),
    importModule: createPluginModuleImporter({ manifest, source: 'built-in' }),
  };
}
