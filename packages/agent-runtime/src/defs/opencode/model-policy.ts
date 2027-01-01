import type {
  AgentModelDiscoveryPort, ModelCatalogSnapshot, ModelDiscoveryContext, RuntimeModelOption,
} from '@jini-ai/core/contracts/agents';

const preferred = 'opencode/big-pickle';
export const noFreeModel = 'No free OpenCode model was found. Pick a model to continue.';

export function isOpenCode(id: string | undefined) {
  return id === 'opencode' || id === 'opencode-acp';
}

// Zero is also reported for unknown prices. Only OpenCode's identified offers count.
function pricing(row: RuntimeModelOption) {
  if ((row.cost?.input ?? 0) > 0 || (row.cost?.output ?? 0) > 0) return 'paid';
  if (row.id === preferred || /^opencode\/[^/\s]+-free$/.test(row.id)) return 'free';
  return 'unknown';
}

function live(catalog: ModelCatalogSnapshot) {
  return catalog.source === 'cli' && catalog.freshness === 'fresh' && !catalog.diagnostics.length;
}

function freeModel(catalog: ModelCatalogSnapshot) {
  if (!live(catalog)) return undefined;
  const offers = catalog.models.filter(row => pricing(row) === 'free');
  return offers.find(row => row.id === preferred)?.id ?? offers[0]?.id;
}

function picked(id?: string) {
  return id?.trim() && id !== 'default' ? id : undefined;
}

export function openCodePin(context: ModelDiscoveryContext) {
  return picked(context.model) ?? picked(context.resumedModelId) ?? picked(context.openCodeDefaultModel);
}

export function openCodeCatalog(catalog: ModelCatalogSnapshot, context: ModelDiscoveryContext): ModelCatalogSnapshot {
  const { defaultSelectionId: _native, ...rest } = catalog;
  const id = picked(context.openCodeDefaultModel) ?? freeModel(catalog);
  return {
    ...rest, ...(id ? { defaultSelectionId: id } : {}),
    models: catalog.models.map(row => ({ ...row, pricing: live(catalog) ? pricing(row) : 'unknown' })),
  };
}

export const resolveOpenCodeModel: AgentModelDiscoveryPort['resolveDefaultModel'] = async ({ context, catalog }) => {
  const id = openCodePin(context) ?? freeModel(catalog);
  if (!id) return { status: 'unresolved', reason: noFreeModel };
  const source = picked(context.resumedModelId) === id ? 'history' : picked(context.openCodeDefaultModel) === id ? 'config-file' : catalog.source;
  return { status: 'resolved', id, selectionId: id, source, launchFingerprint: catalog.launchFingerprint, resolvedAt: catalog.fetchedAt };
};
