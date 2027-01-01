import { OPENCODE_NO_FREE_MODEL, type AgentModelDiscoveryPort, type RuntimeModelOption } from '@jini-ai/core/contracts/agents';
import type { ModelCatalogSnapshot, ModelDiscoveryContext, ModelDiscoveryDeps } from '@jini-ai/core/contracts/agents';
import type { ConfigFile, ModelConfigAdapter } from '../../model-discovery-config-types.js';
import type { VerifiedModelSettings } from '../../model-discovery-types.js';
import { join } from 'node:path';
import { json, parseSettingsJson, qualified, scalar } from '../../model-discovery-config-types.js';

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

/** Ask OpenCode to apply its own layer precedence, substitutions, and project-config policy. */
export async function probeOpenCodeConfiguredSettings({ context, deps, signal }: {
  context: ModelDiscoveryContext;
  deps: ModelDiscoveryDeps;
  signal: AbortSignal;
}, _optional: Record<string, never> = {}): Promise<VerifiedModelSettings | undefined> {
  const { stdout } = await deps.process.run({ context, args: ['debug', 'config'], signal, timeoutMs: 2_000 });
  const settings = parseSettingsJson({ raw: stdout });
  // Unavailable or malformed output must never become evidence of an empty provider map.
  if (!settings) return undefined;
  const providers = settings.provider ?? {};
  // The native schema uses a keyed object. Never copy provider options (which can hold secrets).
  if (settings.provider === null || typeof providers !== 'object' || Array.isArray(providers)) return undefined;
  const configuredProviders = Object.keys(providers).sort().map(id => ({ id, source: 'config-file' as const }));
  const id = scalar({ value: settings.model });
  return { configuredProviders, ...(id ? { configuredDefaultModel: { id, source: 'config-file' } } : {}) };
}

/** Validate provider-qualified IDs against the catalog yielded by the launch environment. */
export function verifyOpenCodeLaunchModel({ model, catalog }: { model: string; catalog: ModelCatalogSnapshot }, _options = {}): string | null {
  const separator = model.indexOf('/');
  // Leave legacy unqualified selections on the normal model resolution path.
  if (separator < 0) return null;
  // Offline hints and failed probes cannot establish which providers are configured.
  // Neither can the on-disk database, which lists every known provider. An aged live list still can.
  if (catalog.freshness === 'offline-fallback' || catalog.source === 'cli-cache' || catalog.diagnostics.length > 0) {
    return 'OpenCode could not load the model catalog for the selected configuration.';
  }
  if (catalog.models.some(row => row.id === model)) return null;
  const providerPrefix = model.slice(0, separator + 1);
  // Scope the missing model diagnosis to a provider the CLI actually reported.
  return catalog.models.some(row => row.id.startsWith(providerPrefix))
    ? 'The selected model is unavailable from this OpenCode provider (' + model + '). Choose another model.'
    : 'The selected provider is missing from this OpenCode configuration (' + model + '). Choose another model.';
}

const preferred = 'opencode/big-pickle';
// Zero is also reported for unknown prices. Only OpenCode's identified offers count.
function pricing(row: RuntimeModelOption) {
  if ((row.cost?.input ?? 0) > 0 || (row.cost?.output ?? 0) > 0) return 'paid';
  if (row.id === preferred || /^opencode\/[^/\s]+-free$/.test(row.id)) return 'free';
  return 'unknown';
}

function live(catalog: ModelCatalogSnapshot) {
  return catalog.source === 'cli' && catalog.freshness === 'fresh' && !catalog.diagnostics.length;
}

function freeModel(catalog: ModelCatalogSnapshot, context: ModelDiscoveryContext) {
  if (!live(catalog)) return undefined;
  const offers = catalog.models.filter(row => pricing(row) === 'free');
  const saved = context.resumedModelWasDefault && offers.find(row => row.id === context.resumedModelId);
  if (saved) return saved.id;
  return offers.find(row => row.id === preferred)?.id ?? offers[0]?.id;
}

function picked(id?: string) {
  return id?.trim() && id !== 'default' ? id : undefined;
}

export function openCodePin(context: ModelDiscoveryContext) {
  return picked(context.model) ?? (context.resumedModelWasDefault ? undefined : picked(context.resumedModelId)) ?? picked(context.openCodeDefaultModel);
}

function openCodeCatalog(catalog: ModelCatalogSnapshot, context: ModelDiscoveryContext): ModelCatalogSnapshot {
  const rest = { ...catalog };
  Reflect.deleteProperty(rest, 'defaultSelectionId');
  const id = picked(context.openCodeDefaultModel) ?? freeModel(catalog, context);
  return {
    ...rest, ...(id ? { defaultSelectionId: id } : {}),
    models: catalog.models.map(row => ({ ...row, pricing: live(catalog) ? pricing(row) : 'unknown' })),
  };
}

export const resolveOpenCodeModel: AgentModelDiscoveryPort['resolveDefaultModel'] = async ({ context, catalog }) => {
  const id = openCodePin(context) ?? freeModel(catalog, context);
  if (!id) return { status: 'unresolved', reason: OPENCODE_NO_FREE_MODEL };
  const fallback = picked(context.openCodeDefaultModel) === id ? 'config-file' : catalog.source;
  const source = picked(context.resumedModelId) === id ? 'history' : fallback;
  return { status: 'resolved', id, selectionId: id, source, launchFingerprint: catalog.launchFingerprint, resolvedAt: catalog.fetchedAt };
};

// A new CLI may still serve its bundled list during a refresh. Share bounded
// negative evidence across the two transports in the runtime's existing cache.
function rejectedOffers(deps: ModelDiscoveryDeps, context: ModelDiscoveryContext) {
  const key = 'opencode-rejections:' + context.executable;
  const ids = deps.cache.get(key)?.rejectedOffers ?? new Map<string, number>();
  const now = deps.clock.now();
  for (const [id, expires] of ids) if (expires <= now) ids.delete(id);
  if (context.rejectedOpenCodeModel) {
    ids.set(context.rejectedOpenCodeModel, now + 15 * 60_000);
    deps.cache.set(key, { rejectedOffers: ids });
  }
  return ids;
}

export function currentOffers(catalog: ModelCatalogSnapshot, context: ModelDiscoveryContext, deps?: ModelDiscoveryDeps) {
  const excluded = deps && rejectedOffers(deps, context);
  const models = catalog.models.filter(row => row.id !== context.rejectedOpenCodeModel && !excluded?.has(row.id));
  return openCodeCatalog({ ...catalog, models }, context);
}
