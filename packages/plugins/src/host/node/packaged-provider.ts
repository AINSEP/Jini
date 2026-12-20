import { PLUGIN_PROVIDER_CAPABILITY, type PluginProviderResource } from '@jini-ai/core/contracts/plugin-sdk';
import { loadProviderPluginArtifact, loadProviderPluginArtifacts } from './provider-artifact.js';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { readDefinedPlugin } from '../../core/plugin-export.js';
import { validateManifest, type PluginManifest } from '../manifest.js';
import type { DeclarativeContentTypesPort, PluginSdkBinding } from '../ports.js';
import type { LoadPluginRequired } from './loader.js';
import { createPluginModuleImporter } from './module-snapshot.js';
import { PackagedProviderPluginError } from './packaged-provider-errors.js';
import type { PluginProviderContract } from '../provider-host.js';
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

const noDeclarations: DeclarativeContentTypesPort = {
  validateManifest: ({ manifest }) => ({ errors: manifest.contentTypes == null ? [] : [{
    code: 'CONTENT_TYPE_DECL_INVALID', file: null, message: 'headless providers cannot declare content types',
  }] }),
  parse: noSite, plan: noSite, apply: noSite,
};

interface PackagedProviderRequest {
  manifestPath: string;
  hostSdkVersion: string;
  contract: string;
  id: string;
  settings: Readonly<Record<string, unknown>>;
}

async function readManifest({ manifestPath, hostSdkVersion }: Pick<PackagedProviderRequest, 'manifestPath' | 'hostSdkVersion'>): Promise<PluginManifest> {
  const text = await readFile(manifestPath, 'utf8').catch((cause: unknown) => {
    throw new PackagedProviderPluginError({
      pluginId: undefined, manifestPath, code: 'PROVIDER_PLUGIN_MANIFEST_UNREADABLE',
      message: `Could not read the provider plugin manifest at ${manifestPath}.`,
    }, { cause });
  });
  const invalid = (pluginId: string | undefined, reason: string) => new PackagedProviderPluginError({
    pluginId, manifestPath, code: 'PROVIDER_PLUGIN_MANIFEST_INVALID',
    message: `Provider plugin manifest ${manifestPath} is invalid: ${reason}.`,
  });
  let raw: unknown;
  try { raw = JSON.parse(text); }
  catch { throw invalid(undefined, 'malformed JSON'); }
  const id = (raw as { id?: unknown } | null)?.id;
  const pluginId = typeof id === 'string' ? id : undefined;
  // Packaged directories are versioned. There is no site install folder to compare with the id.
  const { errors } = validateManifest({
    manifest: raw, folderName: pluginId ?? '', builtInIds: [], identityNamespace: 'jini', coreOwnerName: 'Jini core',
    pluginSdkBinding: providerBinding(hostSdkVersion), capabilityVocabulary: [PLUGIN_PROVIDER_CAPABILITY],
    declarativeContentTypes: noDeclarations,
  });
  if (errors[0]) throw invalid(pluginId, errors[0].message);
  const manifest = raw as PluginManifest;
  if (typeof manifest.sdkRange !== 'string') throw invalid(pluginId, 'sdkRange must be a string');
  return manifest;
}

async function checkEntry(required: { manifest: PluginManifest; manifestPath: string; entryPath: string }) {
  const { manifest, manifestPath, entryPath } = required;
  const pluginId = manifest.id;
  const entry = await stat(entryPath).catch(() => undefined);
  if (!entry?.isFile()) throw new PackagedProviderPluginError({
    pluginId, manifestPath, code: 'PROVIDER_PLUGIN_ENTRY_MISSING',
    message: `Provider plugin ${pluginId} has no server/index.mjs next to its manifest.`,
  });
  // Compiled-in plugins can omit hashes. A filesystem package must cover its executable.
  if (!Object.hasOwn(manifest.integrity, 'server/index.mjs')) throw new PackagedProviderPluginError({
    pluginId, manifestPath, code: 'PROVIDER_PLUGIN_INTEGRITY_FAILED',
    message: `Provider plugin ${pluginId}: manifest has no digest for server/index.mjs. Reinstall the package.`,
  });
}

/**
 * Load a single provider from a trusted installed package without a site or daemon.
 * @returns The validated provider port and its idempotent disposer.
 * @throws PackagedProviderPluginError for host refusals. Factory errors propagate unchanged.
 * @complexity O(manifest and listed file bytes) plus plugin setup and initialization.
 * @example await loadPackagedProviderPlugin({ manifestPath, hostSdkVersion, contract, id, settings });
 */
export async function loadPackagedProviderPlugin(required: PackagedProviderRequest, optional: {
  factoryOptions?: Readonly<Record<string, unknown>>;
  validate?: (required: { provider: unknown }) => string | undefined;
} = {}): Promise<PluginProviderResource> {
  const { manifestPath, hostSdkVersion, contract, id, settings } = required;
  const load = await readPackagedProviderLoad({ manifestPath, hostSdkVersion });
  const validate = optional.validate ?? (({ provider }) =>
    typeof provider === 'object' && provider !== null ? undefined : 'expected a non-null object');
  return loadProviderPluginArtifact({ load, contracts: [{ contract, validate }], contract, id, input: settings },
    { ...optional, checkedManifestPath: manifestPath });
}

async function readPackagedProviderLoad({ manifestPath, hostSdkVersion }: Pick<PackagedProviderRequest, 'manifestPath' | 'hostSdkVersion'>) {
  const manifest = await readManifest({ manifestPath, hostSdkVersion });
  const load = createPackagedProviderLoad({ manifest, manifestPath, hostSdkVersion });
  await checkEntry({ manifest, manifestPath, entryPath: load.entryPath });
  return load;
}

/** Set up a trusted packaged plugin once for multiple contracts in a shared provider host. */
export async function loadPackagedProviderPlugins(
  { manifestPath, hostSdkVersion, contracts, id, settings }: Omit<PackagedProviderRequest, 'contract'> & { contracts: readonly PluginProviderContract[] },
  options: { factoryOptions?: Readonly<Record<string, unknown>> } = {},
): Promise<{ ports: ReadonlyMap<string, unknown>; dispose(): Promise<void> }> {
  const load = await readPackagedProviderLoad({ manifestPath, hostSdkVersion });
  return loadProviderPluginArtifacts({ load, contracts, selectedContracts: contracts.map(({ contract }) => contract), id, input: settings },
    { ...options, checkedManifestPath: manifestPath });
}
