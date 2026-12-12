/** Provider artifacts outside a site reuse the ordered loader and the provider resource host. */
import path from 'node:path';
import { PLUGIN_MANIFEST_FILENAME } from '../plugin-format.js';
import { artifactLoadError, PackagedProviderPluginError } from './packaged-provider-errors.js';
import { createPluginContributionRegistry } from '../contributions.js';
import { InvalidProviderPortError } from '../provider-errors.js';
import { createPluginProviderHost, type PluginProviderContract } from '../provider-host.js';
import type { PluginProviderResource, HookPoints } from '@jini-ai/core/contracts/plugin-sdk';
import { loadPlugin, type LoadPluginRequired, type LoadPluginResult } from './loader.js';

/**
 * Load one already-discovered provider artifact and initialize its selected contract.
 * Required `load` supplies the existing SDK, digest, import and tier-admission ports; no site,
 * activation store or ambient provider state is required. Integrity still precedes import.
 * @returns The validated port and an idempotent shutdown that releases its provider host.
 * @throws On invalid discovery, failed load or initialization, after releasing owned resources.
 * @complexity O(artifact bytes) for existing integrity checks, plus plugin-defined setup work.
 */
export async function loadProviderPluginArtifact<H extends HookPoints>(required: {
  load: Omit<LoadPluginRequired<H>, 'providerContributions'>;
  contracts: readonly PluginProviderContract[];
  contract: string; id: string; input: Readonly<Record<string, unknown>>;
}, optional: {
  /** Supplied by the headless adapter after checking tier and entry existence. */
  checkedManifestPath?: string;
  factoryOptions?: Readonly<Record<string, unknown>>;
} = {}): Promise<PluginProviderResource> {
  const { record, manifest, entryPath, pluginSdkBinding } = required.load;
  const manifestPath = optional.checkedManifestPath ?? path.join(path.dirname(path.dirname(entryPath)), PLUGIN_MANIFEST_FILENAME);
  const location = { pluginId: record.id, manifestPath };
  if (record.status !== 'valid') throw new PackagedProviderPluginError({
    ...location, code: 'PROVIDER_PLUGIN_MANIFEST_INVALID',
    message: `Provider plugin manifest ${manifestPath} is invalid: ${record.errors[0]?.message ?? 'discovery failed'}.`,
  });
  const contributions = createPluginContributionRegistry({});
  const host = createPluginProviderHost({ contributions, contracts: required.contracts });
  try {
    const loaded = await loadPlugin({ ...required.load, providerContributions: { registry: contributions, isSelected: () => true } });
    assertProviderPluginLoaded(loaded, {
      location, sdkRange: manifest.sdkRange,
      hostSdkVersion: pluginSdkBinding.runtimeSdkVersion, checkedManifestPath: optional.checkedManifestPath,
    });
    const resource = await host.initialize({ contract: required.contract, id: required.id, input: required.input }, optional);
    if (!resource) throw new PackagedProviderPluginError({
      ...location, code: 'PROVIDER_PLUGIN_NOT_CONTRIBUTED',
      message: `Provider plugin ${record.id} does not contribute ${required.contract}/${required.id}.`,
    });
    return { port: resource.port, dispose: () => host.dispose({}) };
  } catch (error) {
    await host.dispose({});
    // Domain factories own their errors, including configuration codes and recovery details.
    if (error instanceof InvalidProviderPortError) throw new PackagedProviderPluginError({
      ...location, code: 'PROVIDER_PLUGIN_PORT_INVALID', message: error.message,
    }, { cause: error });
    throw error;
  }
}

/** Assert the ordered loader returned a loaded provider plugin, preserving rejection precedence. */
function assertProviderPluginLoaded(loaded: LoadPluginResult, required: {
  location: { pluginId: string; manifestPath: string };
  sdkRange: string; hostSdkVersion: string; checkedManifestPath: string | undefined;
}): void {
  // loadPlugin also reports importer exceptions as CODE_ENTRY_MISSING.
  if (!loaded.loaded && loaded.reason === 'CODE_ENTRY_MISSING' && required.checkedManifestPath) {
    throw new PackagedProviderPluginError({
      ...required.location, code: 'PROVIDER_PLUGIN_LOAD_FAILED',
      message: `Provider plugin ${required.location.pluginId} could not import server/index.mjs.`,
    });
  }
  if (!loaded.loaded) throw artifactLoadError({
    ...required.location, reason: loaded.reason, sdkRange: required.sdkRange, hostSdkVersion: required.hostSdkVersion,
  });
}
