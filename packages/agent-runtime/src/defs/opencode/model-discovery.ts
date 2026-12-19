import type { ModelCatalogSnapshot } from '@jini-ai/core/contracts/agents';
import type { ConfigFile, ModelConfigAdapter } from '../../model-discovery-config-types.js';
import { join } from 'node:path';
import { json, qualified, scalar } from '../../model-discovery-config-types.js';

export function parseOpenCodeRecentModel(
  { model }: { model: unknown },
  _optional: Record<string, never> = {},
): string | undefined {
  if (!Array.isArray(model)) return scalar({ value: model });
  const first = model[0] as { providerID?: unknown; modelID?: unknown } | undefined;
  return qualified({ provider: scalar({ value: first?.providerID }), id: scalar({ value: first?.modelID }) });
}

const openCodeConfigFiles: NonNullable<ModelConfigAdapter['files']> = ({ env, user, configHome, root, local }) => {
  const files: ConfigFile[] = [
    json({ path: join(env.XDG_STATE_HOME || user('.local/state'), 'opencode/model.json') }, { key: 'recent' }),
    json({ path: join(configHome, 'opencode/opencode.json') }),
    json({ path: join(configHome, 'opencode/opencode.jsonc') }),
  ];
  // Fingerprint the selected override's contents, since edits at the same path can change provider membership.
  if (env.OPENCODE_CONFIG) files.push(json({ path: env.OPENCODE_CONFIG }));
  // OpenCode skips project settings when this flag is enabled.
  if (!['true', '1'].includes(env.OPENCODE_DISABLE_PROJECT_CONFIG?.toLowerCase() ?? '')) {
    files.push(json({ path: root('opencode.json') }), json({ path: root('opencode.jsonc') }),
      json({ path: local('opencode.json') }), json({ path: local('opencode.jsonc') }));
  }
  // The extra config directory is merged after project settings by the CLI.
  if (env.OPENCODE_CONFIG_DIR) files.push(json({ path: join(env.OPENCODE_CONFIG_DIR, 'opencode.json') }),
    json({ path: join(env.OPENCODE_CONFIG_DIR, 'opencode.jsonc') }));
  return files;
};

export const opencodeModelConfig: ModelConfigAdapter = {
  files: openCodeConfigFiles,
  projectRoot: true,
  inlineConfigEnv: 'OPENCODE_CONFIG_CONTENT',
};

/** Validate provider-qualified IDs against the catalog yielded by the launch environment. */
export function verifyOpenCodeLaunchModel({ model, catalog }: { model: string; catalog: ModelCatalogSnapshot }, _options = {}): string | null {
  const separator = model.indexOf('/');
  // Leave legacy unqualified selections on the normal model resolution path.
  if (separator < 0) return null;
  // Offline hints and failed probes cannot establish which providers are configured.
  if (catalog.freshness !== 'fresh' || catalog.diagnostics.length > 0) {
    return 'OpenCode could not load the model catalog for the selected configuration.';
  }
  if (catalog.models.some(row => row.id === model)) return null;
  const providerPrefix = model.slice(0, separator + 1);
  // Scope the missing model diagnosis to a provider the CLI actually reported.
  return catalog.models.some(row => row.id.startsWith(providerPrefix))
    ? 'The selected model is unavailable from this OpenCode provider.'
    : 'The selected provider is missing from this OpenCode configuration.';
}
