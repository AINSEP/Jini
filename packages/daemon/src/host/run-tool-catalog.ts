import { canExposeRunTool } from '../core/tool-target.js';
import { isDeepStrictEqual } from 'node:util';
import type { Principal, ToolDescriptor, ToolRegistry } from '@jini-ai/core';
import { DEFAULT_TOOL_SEARCH_LIMIT, discoveryInputSignature, toolSearchHitText } from '@jini-ai/core/tool-call-text';
import type { ToolCatalogEntry, ToolCatalogQuery, ToolCatalogSearchHit } from '../http/tool-catalog.js';
import { inspectCommand } from '../tool-command-validation.js';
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

type CatalogCommandInspection = ReturnType<typeof inspectCommand<ToolCatalogEntry>>;
type CapturedEntry = { readonly entry: ToolCatalogEntry; readonly command?: CatalogCommandInspection };

export interface RunToolCatalog extends ToolCatalogQuery {
  readonly has: (required: { id: string }) => boolean;
  readonly commandFor: (required: { id: string }) => CatalogCommandInspection | undefined;
}

function descriptorEntry(
  { tool, original, narrowed }: { tool: ToolDescriptor; original: ToolCatalogEntry | null; narrowed: boolean }, _optional: Pad = {},
): ToolCatalogEntry {
  // Existing catalog entries choose whether to publish effect hints. Pin their values to the
  // captured descriptor without adding fields to legacy responses; synthesized entries publish
  // the full descriptor. Approval metadata still comes from the captured host review.
  const { readOnly, sideEffects, ...descriptor } = tool;
  const entry = { ...original };
  delete entry.metadata;
  if (narrowed) {
    delete descriptor.inputExample;
    delete descriptor.usageNotes;
  }
  return Object.freeze({ ...entry, ...descriptor,
    ...(narrowed ? { inputSchema: original?.inputSchema } : {}),
    ...descriptorEffectHints({ original, readOnly, sideEffects }),
    description: tool.description ?? original?.description ?? '', source: original?.source ?? 'run',
  });
}

/** Authoritative catalogs can narrow argument variants. Compare once at capture: equal copies
 * keep the registry example and validator, and a real restriction owns one contract for both paths. */
function captureEntry({ tool, original, authoritative }: {
  tool: ToolDescriptor; original: ToolCatalogEntry | null; authoritative: boolean;
}): CapturedEntry {
  // An authoritative catalog can narrow argument variants. Never reintroduce them from the registry.
  const narrowed = authoritative && original?.inputSchema !== undefined && !isDeepStrictEqual(original.inputSchema, tool.inputSchema);
  const entry = descriptorEntry({ tool, original, narrowed });
  if (!narrowed) return { entry };
  // An explicitly informational scoped entry still blocks a generic invoke of the wider tool.
  if (entry.inputSchema == null) {
    const command = inspectCommand({ ...entry, unavailableReason: `Command "${entry.id}" is unavailable because this run published no input schema.` });
    return { entry, command };
  }
  const command = inspectCommand(entry);
  return { entry: Object.freeze(command.descriptor), command };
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
  return { id, score, source, description: toolSearchHitText(entry), inputSignature,
    ...(signature === undefined ? {} : { signature: inputSignature }),
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(sideEffects === undefined ? {} : { sideEffects }),
    ...discoveryMetadata({ entry }),
  };
}

/** Fill gaps in the adapter's ranked search using only descriptors admitted to this run. */
function appendDescriptorMatches(
  { query, entries, found }: { query: string; entries: Iterable<CapturedEntry>; found: Map<string, ToolCatalogSearchHit> },
  _optional: Pad = {},
): void {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  for (const { entry } of entries) {
    const hitText = toolSearchHitText(entry);
    const text = `${entry.id} ${entry.purpose ?? ''} ${entry.description}`.toLocaleLowerCase();
    if (!found.has(entry.id) && terms.every(term => text.includes(term))) {
      found.set(entry.id, { id: entry.id, description: hitText, source: entry.source, score: 0,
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
): RunToolCatalog {
  const entries = new Map<string, CapturedEntry>();
  const tools = registry.list({});
  const registeredIds = new Set(tools.map(tool => tool.id));
  for (const tool of tools.filter(tool => canExposeRunTool({ tool }))) {
    const original = catalog.describe({ id: tool.id });
    // Scoped omissions are policy decisions. Never synthesize a hidden local or remote tool.
    if (authoritative && original?.id !== tool.id) continue;
    // A descriptor and its scoped catalog row must both allow this tool. Never project
    // the host's explanation or let fallback search reconstruct an unavailable entry.
    if (original?.unavailableReason !== undefined) continue;
    entries.set(tool.id, captureEntry({ tool, original, authoritative }));
  }
  const visibleToolIds = new Set(entries.keys());
  const guidance = ({ id }: { id: string }): ToolCatalogEntry | null => {
    if (registeredIds.has(id)) return null;
    const entry = catalog.describe({ id }, { visibleToolIds });
    // Guidance may name several tools. Only expose it when all targets belong to this run.
    if (entry?.id !== id || entry.unavailableReason !== undefined) return null;
    if (!entry.targetToolIds?.length || !entry.targetToolIds.every(target => entries.has(target))) return null;
    return entry;
  };
  return {
    has: ({ id }) => entries.has(id),
    commandFor: ({ id }) => entries.get(id)?.command,
    describe: ({ id }) => entries.get(id)?.entry ?? guidance({ id }),
    search: ({ query }, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}) => {
      const found = new Map<string, ToolCatalogSearchHit>();
      for (const hit of catalog.search({ query }, { limit })) {
        const entry = entries.get(hit.id)?.entry ?? guidance({ id: hit.id });
        if (entry) found.set(hit.id, rankedDiscoveryHit({ hit, entry }));
      }
      appendDescriptorMatches({ query, entries: entries.values(), found });
      return [...found.values()].slice(0, limit);
    },
  };
}
