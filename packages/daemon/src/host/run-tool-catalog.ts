import type { Principal, ToolDescriptor, ToolRegistry } from '@jini-ai/core';
import type { ToolCatalogEntry, ToolCatalogQuery, ToolCatalogSearchHit } from '../http/tool-catalog.js';
import type { Pad } from './ports.js';

/** Resolved once per run from trusted host identity and the captured scope, before agent dispatch. */
export type RunToolCatalogFor<Scope> = (
  required: { runId: string; principal: Principal; scope: Scope | null; registry: Pick<ToolRegistry, 'list'> },
  optional?: Pad,
) => ToolCatalogQuery | Promise<ToolCatalogQuery>;

function descriptorEffectHints({ original, readOnly, sideEffects }: {
  original: ToolCatalogEntry | null; readOnly: ToolDescriptor['readOnly']; sideEffects: ToolDescriptor['sideEffects'];
}, _optional: Pad = {}) {
  return {
    ...((!original || original.readOnly !== undefined) && readOnly !== undefined ? { readOnly } : {}),
    ...((!original || original.sideEffects !== undefined) && sideEffects !== undefined ? { sideEffects } : {}),
  };
}

function descriptorEntry(
  { tool, original }: { tool: ToolDescriptor; original: ToolCatalogEntry | null }, _optional: Pad = {},
): ToolCatalogEntry {
  // Existing catalog entries choose whether to publish effect hints. Pin their values to the
  // captured descriptor without adding fields to legacy responses; synthesized entries publish
  // the full descriptor. Approval metadata still comes from the captured host review.
  const { readOnly, sideEffects, ...descriptor } = tool;
  const { metadata: _adapterMetadata, ...entry } = original ?? {};
  return Object.freeze({ ...entry, ...descriptor,
    ...descriptorEffectHints({ original, readOnly, sideEffects }),
    description: tool.description ?? original?.description ?? '', source: original?.source ?? 'run',
  });
}

/** Only captured host metadata survives a ranked adapter's result. */
function discoveryMetadata({ entry }: { entry: ToolCatalogEntry }, _optional: Pad = {}) {
  const metadata = entry.metadata;
  if (!metadata?.approval && !metadata?.connector) return {};
  return { metadata: {
    ...(metadata.approval ? { approval: metadata.approval } : {}),
    ...(metadata.connector ? { connector: metadata.connector } : {}),
  } };
}

/** Fill gaps in the adapter's ranked search using only descriptors admitted to this run. */
function appendDescriptorMatches(
  { query, entries, found }: { query: string; entries: Iterable<ToolCatalogEntry>; found: Map<string, ToolCatalogSearchHit> },
  _optional: Pad = {},
): void {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  for (const entry of entries) {
    const text = `${entry.id} ${entry.description}`.toLocaleLowerCase();
    if (!found.has(entry.id) && terms.every(term => text.includes(term))) {
      found.set(entry.id, { id: entry.id, description: entry.description, source: entry.source, score: 0,
        ...(entry.readOnly === undefined ? {} : { readOnly: entry.readOnly }),
        ...(entry.sideEffects === undefined ? {} : { sideEffects: entry.sideEffects }),
        ...discoveryMetadata({ entry }),
      });
    }
  }
}

/** Pin concrete entries to the run's descriptors; an adapter catalog cannot reveal another site's ids. */
export function createRunToolCatalog(
  { registry, catalog }: { registry: Pick<ToolRegistry, 'list'>; catalog: ToolCatalogQuery },
  { authoritative = false }: { authoritative?: boolean } = {},
): ToolCatalogQuery {
  const entries = new Map<string, ToolCatalogEntry>();
  const tools = registry.list({});
  const registeredIds = new Set(tools.map(tool => tool.id));
  for (const tool of tools) {
    const original = catalog.describe({ id: tool.id });
    // Scoped omissions are policy decisions. Never synthesize a hidden local or remote tool.
    if (authoritative && !original) continue;
    entries.set(tool.id, descriptorEntry({ tool, original }));
  }
  const guidance = ({ id }: { id: string }): ToolCatalogEntry | null => {
    if (registeredIds.has(id)) return null;
    const entry = catalog.describe({ id }, { visibleToolIds: new Set(entries.keys()) });
    // Guidance may name several tools. Only expose it when all targets belong to this run.
    if (!entry?.targetToolIds?.length || !entry.targetToolIds.every(target => entries.has(target))) return null;
    return entry;
  };
  return {
    describe: ({ id }) => entries.get(id) ?? guidance({ id }),
    search: ({ query }, { limit = 8 } = {}) => {
      const found = new Map<string, ToolCatalogSearchHit>();
      for (const hit of catalog.search({ query }, { limit })) {
        const entry = entries.get(hit.id) ?? guidance({ id: hit.id });
        if (entry) {
          // Ranked adapters cannot replace the approval class captured by this run's host.
          const { metadata: _adapterMetadata, ...ranked } = hit;
          found.set(hit.id, { ...ranked, description: entry.description,
            ...discoveryMetadata({ entry }),
          });
        }
      }
      appendDescriptorMatches({ query, entries: entries.values(), found });
      return [...found.values()].slice(0, limit);
    },
  };
}
