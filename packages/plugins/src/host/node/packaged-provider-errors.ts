import type { PluginLoadFailureReason } from './loader.js';

type Failure = 'MANIFEST_UNREADABLE' | 'MANIFEST_INVALID' | 'ENTRY_MISSING' | 'INTEGRITY_FAILED'
  | 'SDK_RANGE_UNSATISFIED' | 'NOT_CONTRIBUTED' | 'PORT_INVALID' | 'TIER_UNSUPPORTED' | 'ADMISSION_FAILED' | 'LOAD_FAILED';

export interface ArtifactLocation {
  pluginId: string | undefined;
  manifestPath: string;
}

/** A host refusal identifies the artifact even when its manifest cannot supply an id. */
export class PackagedProviderPluginError extends Error {
  readonly code: `PROVIDER_PLUGIN_${Failure}`;
  readonly pluginId: string | undefined;
  readonly manifestPath: string;

  constructor(required: ArtifactLocation & { code: `PROVIDER_PLUGIN_${Failure}`; message: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
    this.name = 'PackagedProviderPluginError';
    this.code = required.code;
    this.pluginId = required.pluginId;
    this.manifestPath = required.manifestPath;
  }
}

/** Preserve the ordered loader's reason even where several refusals share a recovery path. */
export function artifactLoadError(required: ArtifactLocation & {
  reason: PluginLoadFailureReason; sdkRange: string; hostSdkVersion: string;
}) {
  const { pluginId, manifestPath, reason, sdkRange, hostSdkVersion } = required;
  const failure = (code: PackagedProviderPluginError['code'], message: string) =>
    new PackagedProviderPluginError({ pluginId, manifestPath, code, message });
  switch (reason) {
    case 'INTEGRITY_FAILED':
      return failure('PROVIDER_PLUGIN_INTEGRITY_FAILED', `Provider plugin ${pluginId}: server/index.mjs does not match its manifest digest. Reinstall the package.`);
    case 'SDK_RANGE_UNSATISFIED':
      return failure('PROVIDER_PLUGIN_SDK_RANGE_UNSATISFIED', `Provider plugin ${pluginId} needs plugin SDK ${sdkRange}; this host provides ${hostSdkVersion}.`);
    case 'CODE_ENTRY_MISSING':
      return failure('PROVIDER_PLUGIN_ENTRY_MISSING', `Provider plugin ${pluginId} has no server/index.mjs next to its manifest.`);
    case 'PLUGIN_EXPORT_INVALID':
    case 'PLUGIN_SETUP_FAILED':
      return failure('PROVIDER_PLUGIN_LOAD_FAILED', `Provider plugin ${pluginId} failed to load: ${reason}.`);
    default:
      return failure('PROVIDER_PLUGIN_ADMISSION_FAILED', `Provider plugin ${pluginId} was refused admission: ${reason}.`);
  }
}
