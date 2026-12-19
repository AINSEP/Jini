import { orFallback } from '@jini-ai/core/errors/idioms';
import type { ToolDescriptor } from '@jini-ai/core';
import { DEFAULT_TOOL_SEARCH_LIMIT, toolSearchHitText } from '@jini-ai/core/tool-call-text';
import type { ToolCatalogBinding, ToolCatalogDescriptor } from './command-surface-types.js';
import type { CommandAdmission, CommandSurfaceHost } from './command-surface-types.js';
import type { PreparedSnapshot } from './command-surface-snapshot.js';

type Hits = NonNullable<Awaited<ReturnType<ToolCatalogBinding['search']>>>;
type Entry = NonNullable<ReturnType<PreparedSnapshot['byId']['get']>>;

export const UNAVAILABLE_COMMAND = 'This command is unavailable for this caller. Use search_tools to find a command you can access.';

const DISCOVERY_FIELDS = ['description', 'purpose', 'readOnly', 'inputSchema', 'usageNotes', 'unavailableReason'] as const;

function publicDescriptor(descriptor: ToolCatalogDescriptor, { checkedExample = false } = {}): ToolDescriptor {
  const fields = DISCOVERY_FIELDS.flatMap(key => descriptor[key] === undefined ? [] : [[key, descriptor[key]]]);
  const { sideEffects } = descriptor;
  const effect = sideEffects === undefined || sideEffects === 'unknown' ? {} : { sideEffects };
  const inputExample = checkedExample ? descriptor.inputExample : undefined;
  return { ...Object.fromEntries(fields), id: descriptor.id, ...effect, ...(inputExample === undefined ? {} : { inputExample }) };
}

/** An admitted caller sees why a command is unavailable, so it can act on the reason.
 * A blank reason gives it nothing to act on. That command stays indistinguishable from an absent one. */
function withAuthoredReason(descriptor: ToolDescriptor): ToolDescriptor | null {
  const reason = descriptor.unavailableReason;
  return reason === undefined || reason.trim() !== '' ? descriptor : null;
}

function isCallable(descriptor: ToolDescriptor | null): boolean {
  return descriptor !== null && descriptor.unavailableReason === undefined;
}

export function createCommandScope<Ctx>({ snapshot, host, context, signal, legacy }: {
  snapshot: PreparedSnapshot; host: CommandSurfaceHost<Ctx>; context: Ctx; signal: AbortSignal | undefined; legacy: boolean;
}) {
  const permissions = new Map<string, Promise<boolean>>();
  const admit = host.admit;
  function admission({ original }: Entry): CommandAdmission<Ctx> {
    return { toolId: original.id, command: original, context, ...(signal === undefined ? {} : { signal }) };
  }
  async function allowed(id: string): Promise<Entry | undefined> {
    const entry = snapshot.byId.get(id);
    if (!entry || !admit) return entry;
    const check = permissions.get(id) ?? orFallback({
      work: () => admit(admission(entry)), fallback: false, step: 'Check command admission',
    });
    permissions.set(id, check);
    return await check === true ? entry : undefined;
  }
  async function describe({ id }: { id: string }): Promise<ToolDescriptor | null> {
    const entry = await allowed(id);
    if (!entry) return null;
    const descriptor = publicDescriptor(entry.availability.descriptor, { checkedExample: true });
    if (!legacy || !host.catalog) return withAuthoredReason(descriptor);
    const bound = await host.catalog.describe({ id });
    if (bound?.id !== id) return null;
    // Ranking adapters do not author the command contract. In particular, absence of a checked
    // example must not expose a conflicting or unvalidated catalog example.
    // The registration's own refusal wins. Otherwise the caller-scoped catalog row may refuse it.
    return withAuthoredReason({ ...publicDescriptor(bound), ...descriptor, ...(bound.readOnly === false ? { readOnly: false } : {}) });
  }
  async function search({ query }: { query: string }, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}): Promise<Hits> {
    // Rank before projecting so denied high-ranked rows cannot consume the visible limit.
    // Search text, vendor metadata and injected descriptions stay private.
    return collectRankedHits({ catalog: host.catalog ?? snapshot.index, query, limit, project: async ({ id, score, source }) => {
      const entry = await allowed(id);
      const indexed = snapshot.index.describe({ id });
      if (!entry || 'reason' in entry.availability || !indexed) return undefined;
      // In the legacy binding describe also gates execution. A stale ranked hit cannot
      // restore a revoked descriptor. Structural hosts use their catalog for ranking only.
      // Search lists only commands the caller can run. An unavailable command stays describable.
      if (legacy && !isCallable(await describe({ id }))) return undefined;
      const { readOnly } = entry.availability.descriptor;
      return { id, description: toolSearchHitText(indexed), score, source, inputSignature: indexed.inputSignature,
        ...(readOnly === undefined ? {} : { readOnly }) };
    } });
  }
  return { allowed, admission, describe, search };
}

async function collectRankedHits({ catalog, query, limit, project }: {
  catalog: ToolCatalogBinding; query: string; limit: number; project: (hit: Hits[number]) => Promise<Hits[number] | undefined>;
}): Promise<Hits> {
  const seen = new Set<string>();
  const result: Hits[number][] = [];
  // Catalogs accept a ranked limit, not a cursor. Grow the prefix only when admission leaves space.
  for (let width = limit; ; width *= 2) {
    const page = await catalog.search({ query }, { limit: width }) ?? [];
    if (await appendVisibleHits({ page, seen, result, limit, project }) || page.length < width) return result;
  }
}

async function appendVisibleHits({ page, seen, result, limit, project }: {
  page: Hits; seen: Set<string>; result: Hits[number][]; limit: number;
  project: (hit: Hits[number]) => Promise<Hits[number] | undefined>;
}): Promise<boolean> {
  for (const candidate of page) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const hit = await project(candidate);
    if (hit) result.push(hit);
    if (result.length >= limit) return true;
  }
  return false;
}
