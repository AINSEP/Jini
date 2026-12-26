import type { ToolDescriptor } from '@jini-ai/core';
import { catalogProvenance, type ToolCatalogProvenance } from '@jini-ai/core/tool-search-ranker';
import { commandSource } from './tools/tool-catalog-tools.js';
import { DEFAULT_TOOL_SEARCH_LIMIT, toolSearchHitText } from '@jini-ai/core/tool-call-text';
import type { CommandCatalogMember, ToolCatalogBinding, ToolCatalogDescriptor } from './command-surface-types.js';
import type { CommandContext, CommandSurfaceHost } from './command-surface-types.js';
import type { PreparedSnapshot } from './command-surface-snapshot.js';
import { META_TOOLS } from './command-meta.js';

type Hits = NonNullable<Awaited<ReturnType<ToolCatalogBinding['search']>>>;
type Entry = NonNullable<ReturnType<PreparedSnapshot['byId']['get']>>;

export const COMMAND_NOT_FOUND = 'Command not found. Use search_tools to find a registered command.';

const DISCOVERY_FIELDS = ['description', 'purpose', 'readOnly', 'inputSchema', 'usageNotes', 'keywords', 'unavailableReason'] as const;
const META_TOOL_IDS: ReadonlySet<string> = new Set<string>(Object.values(META_TOOLS));

function publicDescriptor(descriptor: ToolCatalogDescriptor, { checkedExample = false } = {}): ToolDescriptor {
  const fields = DISCOVERY_FIELDS.flatMap(key => descriptor[key] === undefined ? [] : [[key, descriptor[key]]]);
  const { sideEffects } = descriptor;
  const effect = sideEffects === undefined || sideEffects === 'unknown' ? {} : { sideEffects };
  const inputExample = checkedExample ? descriptor.inputExample : undefined;
  return { ...Object.fromEntries(fields), id: descriptor.id, ...effect, ...(inputExample === undefined ? {} : { inputExample }) };
}

function memberDiscovery(member: CommandCatalogMember, parent: Entry | undefined) {
  if (!parent) return null;
  const { original, availability } = parent;
  // A member's ranking can outlive its parent. Use the current registered contract to check the example.
  if ('reason' in availability || availability.descriptor.unavailableReason !== undefined) return null;
  if (availability.command.validate(member.parentInput).length !== 0) return null;
  return {
    id: member.id, description: member.description, readOnly: availability.descriptor.readOnly === true,
    ...catalogProvenance(commandSource(original), availability.descriptor.metadata),
  };
}

function registeredHit(
  { id, score, source }: Hits[number],
  indexed: ReturnType<PreparedSnapshot['index']['describe']>,
  descriptor: ToolDescriptor | null,
): Hits[number] | undefined {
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

export function createCommandScope<Ctx>({ snapshot, host, context, signal, reservedId }: {
  snapshot: PreparedSnapshot; host: CommandSurfaceHost<Ctx>; context: Ctx; signal: AbortSignal | undefined;
  reservedId: string;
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

  async function resolveMember(id: string) {
    if (id === reservedId || META_TOOL_IDS.has(id)) return null;
    const member = await host.catalog?.describeMember?.({ id, context });
    if (member?.id !== id) return null;
    const discovery = memberDiscovery(member, snapshot.byId.get(member.parentToolId));
    return discovery && { member, discovery };
  }

  async function describeForCatalog({ id }: { id: string }): Promise<ToolCatalogDescriptor | null> {
    // Registered IDs always win, including registered commands with an unavailable diagnostic.
    const registered = describe({ id });
    if (registered) return registered;
    const resolved = await resolveMember(id);
    if (!resolved) return null;
    const { member, discovery } = resolved;
    const { parentToolId, parentInput, usageNotes } = member;
    return {
      ...discovery, parentCall: { toolId: parentToolId, input: parentInput },
      ...(usageNotes === undefined ? {} : { usageNotes }),
    };
  }

  async function project(candidate: Hits[number]): Promise<Hits[number] | undefined> {
    const { id, score, source } = candidate;
    if (snapshot.byId.has(id)) return registeredHit(candidate, snapshot.index.describe({ id }), describe({ id }));
    const resolved = await resolveMember(id);
    if (!resolved) return undefined;
    return { ...resolved.discovery, score, source, parentToolId: resolved.member.parentToolId };
  }

  async function search({ query }: { query: string }, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}): Promise<Hits> {
    const ranked = await host.catalog?.search({ query }, { limit }) ?? [];
    const indexed = snapshot.index.search({ query }, { limit });
    const hits = new Map<string, Hits[number]>();
    // The built-in index fills gaps when a host ranking adapter omits a registered match.
    for (const candidate of [...ranked, ...indexed]) {
      const { id } = candidate;
      if (!hits.has(id)) {
        const hit = await project(candidate);
        if (hit) hits.set(hit.id, hit);
      }
      if (hits.size >= limit) break;
    }
    return [...hits.values()];
  }
  return { lookup: (id: string) => snapshot.byId.get(id), commandContext, describe, describeForCatalog, search };
}
