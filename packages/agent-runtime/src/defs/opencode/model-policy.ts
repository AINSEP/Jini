import { OPENCODE_NO_FREE_MODEL } from '@jini-ai/core/contracts/agents';
import type {
  AgentModelDiscoveryPort, ModelCatalogSnapshot, ModelDiscoveryContext, ModelDiscoveryDeps, RuntimeModelOption,
} from '@jini-ai/core/contracts/agents';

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

export function openCodeCatalog(catalog: ModelCatalogSnapshot, context: ModelDiscoveryContext): ModelCatalogSnapshot {
  const { defaultSelectionId: _native, ...rest } = catalog;
  const id = picked(context.openCodeDefaultModel) ?? freeModel(catalog, context);
  return {
    ...rest, ...(id ? { defaultSelectionId: id } : {}),
    models: catalog.models.map(row => ({ ...row, pricing: live(catalog) ? pricing(row) : 'unknown' })),
  };
}

export const resolveOpenCodeModel: AgentModelDiscoveryPort['resolveDefaultModel'] = async ({ context, catalog }) => {
  const id = openCodePin(context) ?? freeModel(catalog, context);
  if (!id) return { status: 'unresolved', reason: OPENCODE_NO_FREE_MODEL };
  const source = picked(context.resumedModelId) === id ? 'history' : picked(context.openCodeDefaultModel) === id ? 'config-file' : catalog.source;
  return { status: 'resolved', id, selectionId: id, source, launchFingerprint: catalog.launchFingerprint, resolvedAt: catalog.fetchedAt };
};

// A new CLI may still serve its bundled list during a refresh. Share bounded
// negative evidence across the two transports in the runtime's existing cache.
export function rejectedOffers(deps: ModelDiscoveryDeps, context: ModelDiscoveryContext) {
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
