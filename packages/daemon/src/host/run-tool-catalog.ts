import { isDeepStrictEqual } from 'node:util';
import type { Principal, ToolDescriptor, ToolRegistry } from '@jini-ai/core';
import { discoveryInputSignature } from '@jini-ai/core/tool-call-text';
import type { ToolCatalogEntry, ToolCatalogQuery, ToolCatalogSearchHit } from '../http/tool-catalog.js';
import { checkedCommandExample } from '../tool-command-validation.js';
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

/** An authoritative catalog can narrow argument variants. Never reintroduce them from the registry. */
function narrowInputSchema({ original, authoritative }: { original: ToolCatalogEntry | null; authoritative: boolean }, _optional: Pad = {}) {
  return authoritative && original?.inputSchema !== undefined ? { inputSchema: original.inputSchema } : {};
}

function descriptorEntry(
  { tool, original, authoritative }: { tool: ToolDescriptor; original: ToolCatalogEntry | null; authoritative: boolean }, _optional: Pad = {},
): ToolCatalogEntry {
  // Existing catalog entries choose whether to publish effect hints. Pin their values to the
  // captured descriptor without adding fields to legacy responses; synthesized entries publish
  // the full descriptor. Approval metadata still comes from the captured host review.
  const { readOnly, sideEffects, ...descriptor } = tool;
  const entry = { ...original };
  delete entry.metadata;
  return Object.freeze({ ...entry, ...descriptor,
    ...narrowInputSchema({ original, authoritative }),
    ...descriptorEffectHints({ original, readOnly, sideEffects }),
    description: tool.description ?? original?.description ?? '', source: original?.source ?? 'run',
  });
}

type ScopedExample = { previousSchema: unknown; inputExample: ToolCatalogEntry['inputExample']; usageNotes: ToolCatalogEntry['usageNotes'] };

/** Check examples lazily against the final scoped schema, not the wider registry schema. */
function describeScopedEntry({ entry, scoped }: { entry: ToolCatalogEntry; scoped: ScopedExample }): ToolCatalogEntry {
  if (isDeepStrictEqual(entry.inputSchema, scoped.previousSchema)) return entry;
  const description = { ...entry };
  delete description.inputExample;
  delete description.usageNotes;
  const narrowed = { ...description, ...(scoped.usageNotes === undefined ? {} : { usageNotes: scoped.usageNotes }) };
  if (narrowed.inputSchema == null) return Object.freeze(narrowed);
  const candidate = { ...narrowed, ...(scoped.inputExample === undefined ? {} : { inputExample: scoped.inputExample }) };
  return Object.freeze({ ...candidate, ...checkedCommandExample(candidate) });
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

/** Ranked adapters cannot expose an unscoped schema or replace captured metadata. */
function rankedDiscoveryHit({ hit, entry }: { hit: ToolCatalogSearchHit; entry: ToolCatalogEntry }, _optional: Pad = {}): ToolCatalogSearchHit {
  const { id, score, source, readOnly, sideEffects, signature } = hit;
  const inputSignature = discoveryInputSignature({ inputSchema: entry.inputSchema });
  return { id, score, source, description: entry.description, inputSignature,
    ...(signature === undefined ? {} : { signature: inputSignature }),
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(sideEffects === undefined ? {} : { sideEffects }),
    ...discoveryMetadata({ entry }),
  };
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
        inputSignature: discoveryInputSignature({ inputSchema: entry.inputSchema }),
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
  const pendingScopedExamples = new Map<string, ScopedExample>();
  const tools = registry.list({});
  const registeredIds = new Set(tools.map(tool => tool.id));
  for (const tool of tools) {
    const original = catalog.describe({ id: tool.id });
    // Scoped omissions are policy decisions. Never synthesize a hidden local or remote tool.
    if (authoritative && !original) continue;
    entries.set(tool.id, descriptorEntry({ tool, original, authoritative }));
    if (authoritative && original?.inputSchema !== undefined && original.inputSchema !== tool.inputSchema) {
      pendingScopedExamples.set(tool.id, { previousSchema: tool.inputSchema, inputExample: original.inputExample, usageNotes: original.usageNotes });
    }
  }
  const guidance = ({ id }: { id: string }): ToolCatalogEntry | null => {
    if (registeredIds.has(id)) return null;
    const entry = catalog.describe({ id }, { visibleToolIds: new Set(entries.keys()) });
    // Guidance may name several tools. Only expose it when all targets belong to this run.
    if (!entry?.targetToolIds?.length || !entry.targetToolIds.every(target => entries.has(target))) return null;
    return entry;
  };
  return {
    describe: ({ id }) => {
      const entry = entries.get(id);
      if (!entry) return guidance({ id });
      const scoped = pendingScopedExamples.get(id);
      if (!scoped) return entry;
      const description = describeScopedEntry({ entry, scoped });
      entries.set(id, description);
      pendingScopedExamples.delete(id);
      return description;
    },
    search: ({ query }, { limit = 8 } = {}) => {
      const found = new Map<string, ToolCatalogSearchHit>();
      for (const hit of catalog.search({ query }, { limit })) {
        const entry = entries.get(hit.id) ?? guidance({ id: hit.id });
        if (entry) found.set(hit.id, rankedDiscoveryHit({ hit, entry }));
      }
      appendDescriptorMatches({ query, entries: entries.values(), found });
      return [...found.values()].slice(0, limit);
    },
  };
}
