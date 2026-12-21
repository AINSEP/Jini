import type { ToolDescriptor } from '@jini-ai/core';
import { catalogProvenance, type ToolCatalogProvenance } from '@jini-ai/core/tool-search-ranker';
import { commandSource } from './tools/tool-catalog-tools.js';
import { DEFAULT_TOOL_SEARCH_LIMIT, toolSearchHitText } from '@jini-ai/core/tool-call-text';
import type { ToolCatalogBinding, ToolCatalogDescriptor } from './command-surface-types.js';
import type { CommandContext, CommandSurfaceHost } from './command-surface-types.js';
import type { PreparedSnapshot } from './command-surface-snapshot.js';

type Hits = NonNullable<Awaited<ReturnType<ToolCatalogBinding['search']>>>;
type Entry = NonNullable<ReturnType<PreparedSnapshot['byId']['get']>>;

export const COMMAND_NOT_FOUND = 'Command not found. Use search_tools to find a registered command.';

const DISCOVERY_FIELDS = ['description', 'purpose', 'readOnly', 'inputSchema', 'usageNotes', 'keywords', 'unavailableReason'] as const;

function publicDescriptor(descriptor: ToolCatalogDescriptor, { checkedExample = false } = {}): ToolDescriptor {
  const fields = DISCOVERY_FIELDS.flatMap(key => descriptor[key] === undefined ? [] : [[key, descriptor[key]]]);
  const { sideEffects } = descriptor;
  const effect = sideEffects === undefined || sideEffects === 'unknown' ? {} : { sideEffects };
  const inputExample = checkedExample ? descriptor.inputExample : undefined;
  return { ...Object.fromEntries(fields), id: descriptor.id, ...effect, ...(inputExample === undefined ? {} : { inputExample }) };
}

export function createCommandScope<Ctx>({ snapshot, host, context, signal }: {
  snapshot: PreparedSnapshot; host: CommandSurfaceHost<Ctx>; context: Ctx; signal: AbortSignal | undefined;
}) {
  function commandContext({ original }: Entry): CommandContext<Ctx> {
    return { toolId: original.id, command: original, context, ...(signal === undefined ? {} : { signal }) };
  }
  function describe({ id }: { id: string }): (ToolDescriptor & ToolCatalogProvenance) | null {
    const entry = snapshot.byId.get(id);
    if (!entry) return null;
    const registered = entry.availability.descriptor;
    const descriptor = { ...publicDescriptor(registered, { checkedExample: true }), ...catalogProvenance(commandSource(entry.original), registered.metadata) };
    // Invalid schemas have a diagnostic, but exposing the contract would suggest it can be used.
    if (!('reason' in entry.availability)) return descriptor;
    const { inputSchema: _schema, ...diagnostic } = descriptor;
    return diagnostic;
  }
  async function search({ query }: { query: string }, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}): Promise<Hits> {
    function project({ id, score, source }: Hits[number]): Hits[number] | undefined {
      const indexed = snapshot.index.describe({ id });
      const descriptor = describe({ id });
      // A ranking adapter can contain stale or foreign IDs. The registry authors the result.
      if (!indexed || !descriptor) return undefined;
      const { readOnly, unavailableReason } = descriptor;
      const { provenance, serverName, sendsDataOffBox } = indexed;
      return { id, description: toolSearchHitText(indexed), score, source, inputSignature: indexed.inputSignature,
        ...(provenance === undefined ? {} : { provenance }),
        ...(serverName === undefined ? {} : { serverName }),
        ...(sendsDataOffBox === undefined ? {} : { sendsDataOffBox }),
        ...(readOnly === undefined ? {} : { readOnly }),
        ...(unavailableReason === undefined ? {} : { unavailableReason }) };
    }
    const ranked = await host.catalog?.search({ query }, { limit }) ?? [];
    const indexed = snapshot.index.search({ query }, { limit });
    const hits = new Map<string, Hits[number]>();
    // The built-in index fills gaps when a host ranking adapter omits a registered match.
    for (const candidate of [...ranked, ...indexed]) {
      const hit = hits.has(candidate.id) ? undefined : project(candidate);
      if (hit) hits.set(hit.id, hit);
      if (hits.size >= limit) break;
    }
    return [...hits.values()];
  }
  return { lookup: (id: string) => snapshot.byId.get(id), commandContext, describe, search };
}
