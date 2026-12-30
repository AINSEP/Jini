import { isDeepStrictEqual } from 'node:util';
import type { Principal, ToolDescriptor, ToolRegistry } from '@jini-ai/core';
import { DEFAULT_TOOL_SEARCH_LIMIT, discoveryInputSignature, toolSearchHitText } from '@jini-ai/core/tool-call-text';
import type { ToolCatalogDescribeOptions, ToolCatalogEntry, ToolCatalogQuery, ToolCatalogSearchHit } from '../http/tool-catalog.js';
import { inspectCommand, inspectRegisteredCommand } from '../tool-command-validation.js';
import type { Pad } from './ports.js';
import type { LiveContract } from '../denial-explanations.js';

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
  const command = inspectRegisteredCommand(entry);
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
    ...(entry.unavailableReason === undefined ? {} : { unavailableReason: entry.unavailableReason }),
    ...discoveryMetadata({ entry }),
  };
}

/** Fill gaps in the adapter's ranked search using only descriptors registered for this run. */
function appendDescriptorMatches(
  { query, entries, found }: { query: string; entries: Iterable<ToolCatalogEntry>; found: Map<string, ToolCatalogSearchHit> },
  _optional: Pad = {},
): void {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  for (const entry of entries) {
    const text = `${entry.id} ${entry.purpose ?? ''} ${entry.description}`.toLocaleLowerCase();
    if (!found.has(entry.id) && terms.every(term => text.includes(term))) {
      const hit = { ...entry, score: 0 };
      found.set(entry.id, rankedDiscoveryHit({ hit, entry }));
    }
  }
}

/** A live frontend entry: its current argument contract, reachable only through the gateway. */
function publishedEntry({ entry, contract }: { entry: ToolCatalogEntry; contract: LiveContract | undefined }): ToolCatalogEntry {
  const published = { ...entry, metadata: { ...entry.metadata, mcpGatewayOnly: true as const } };
  if (!contract) return published;
  delete published.inputExample;
  return { ...published, ...contract };
}

/** Pin concrete entries to the run's descriptors; an adapter catalog cannot reveal another site's ids. */
export function createRunToolCatalog(
  { registry, catalog }: { registry: Pick<ToolRegistry, 'list'>; catalog: ToolCatalogQuery },
  { authoritative = false, liveFrontend = () => undefined, liveContract = () => undefined }: {
    authoritative?: boolean; liveFrontend?: (id: string) => boolean | undefined;
    liveContract?: (id: string) => LiveContract | undefined;
  } = {},
): RunToolCatalog {
  const entries = new Map<string, CapturedEntry>();
  const tools = registry.list({});
  const registeredIds = new Set(tools.map(tool => tool.id));
  for (const tool of tools) {
    const original = catalog.describe({ id: tool.id });
    // Scoped omissions are policy decisions. Never synthesize a hidden local or remote tool.
    if (authoritative && original?.id !== tool.id) continue;
    entries.set(tool.id, captureEntry({ tool, original, authoritative }));
  }
  const visible = (id: string) => liveFrontend(id) !== false;
  const find = (id: string) => {
    const captured = entries.get(id);
    const available = liveFrontend(id);
    if (!captured || available === false) return null;
    // Direct MCP publication pins a descriptor for the connection. These commands must go
    // through the gateway, where each request still checks the live attachment.
    if (available === undefined) return captured.entry;
    return publishedEntry({ entry: captured.entry, contract: liveContract(id) });
  };
  const guidance = ({ id }: { id: string }, { visibleToolIds: requested }: ToolCatalogDescribeOptions = {}): ToolCatalogEntry | null => {
    if (registeredIds.has(id)) return null;
    // A caller may narrow the run's tools for this read, never widen them.
    const visibleToolIds = new Set([...entries.keys()].filter(id => visible(id) && (requested?.has(id) ?? true)));
    const entry = catalog.describe({ id }, { visibleToolIds });
    // Guidance may name several tools. Only expose it when all targets are visible to this read.
    if (entry?.id !== id || entry.unavailableReason !== undefined) return null;
    if (!entry.targetToolIds?.length || !entry.targetToolIds.every(target => visibleToolIds.has(target))) return null;
    return entry;
  };
  const describe: ToolCatalogQuery['describe'] = ({ id }, optional) => find(id) ?? guidance({ id }, optional);
  return {
    has: ({ id }) => entries.has(id),
    commandFor: ({ id }) => entries.get(id)?.command,
    describe,
    describeForStartup: ({ id }, optional) => {
      // Keep the startup batch intact when a preloaded frontend tool is absent. An empty contract
      // publishes nothing, and the live describe path still withholds the action.
      if (entries.has(id) && liveFrontend(id) !== undefined) return { id, description: '', source: 'run' };
      return describe({ id }, optional);
    },
    search: ({ query }, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}) => {
      const found = new Map<string, ToolCatalogSearchHit>();
      for (const hit of catalog.search({ query }, { limit })) {
        const entry = find(hit.id) ?? guidance({ id: hit.id });
        if (entry) found.set(hit.id, rankedDiscoveryHit({ hit, entry }));
      }
      appendDescriptorMatches({ query, entries: [...entries.keys()].flatMap(id => find(id) ?? []), found });
      return [...found.values()].slice(0, limit);
    },
  };
}
