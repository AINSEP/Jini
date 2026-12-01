import type { ToolRegistry } from '@jini-ai/core';
import type { ToolCatalogEntry, ToolCatalogQuery, ToolCatalogSearchHit } from '../http/tool-catalog.js';
import type { Pad } from './ports.js';

/** Pin concrete entries to the run's descriptors; an adapter catalog cannot reveal another site's ids. */
export function createRunToolCatalog(
  { registry, catalog }: { registry: Pick<ToolRegistry, 'list'>; catalog: ToolCatalogQuery }, _optional: Pad = {},
): ToolCatalogQuery {
  const entries = new Map<string, ToolCatalogEntry>();
  for (const tool of registry.list({})) {
    const original = catalog.describe({ id: tool.id });
    entries.set(tool.id, Object.freeze({ ...original, ...tool, description: tool.description ?? original?.description ?? '', source: original?.source ?? 'run' }));
  }
  const guidance = ({ id }: { id: string }): ToolCatalogEntry | null => {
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
        if (entry) found.set(hit.id, { ...hit, description: entry.description });
      }
      const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      for (const entry of entries.values()) {
        const text = `${entry.id} ${entry.description}`.toLocaleLowerCase();
        if (!found.has(entry.id) && terms.every(term => text.includes(term))) {
          found.set(entry.id, { id: entry.id, description: entry.description, source: entry.source, score: 0,
            ...(entry.readOnly === undefined ? {} : { readOnly: entry.readOnly }),
            ...(entry.sideEffects === undefined ? {} : { sideEffects: entry.sideEffects }),
          });
        }
      }
      return [...found.values()].slice(0, limit);
    },
  };
}
