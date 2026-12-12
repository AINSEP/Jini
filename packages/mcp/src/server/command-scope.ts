import { orFallback } from '@jini-ai/core/errors/idioms';
import type { ToolDescriptor } from '@jini-ai/core';
import type { ToolCatalogBinding, ToolCatalogDescriptor } from './command-surface-types.js';
import type { CommandAdmission, CommandSurfaceHost } from './command-surface-types.js';
import { missingToolInputError } from './tools/tool-catalog-tools.js';
import type { PreparedSnapshot } from './command-surface-snapshot.js';

type Hits = NonNullable<Awaited<ReturnType<ToolCatalogBinding['search']>>>;
type Entry = NonNullable<ReturnType<PreparedSnapshot['byId']['get']>>;

export const UNAVAILABLE_COMMAND = 'This command is unavailable for this caller.';

const DISCOVERY_FIELDS = ['description', 'readOnly', 'inputSchema', 'usageNotes', 'unavailableReason'] as const;

function publicDescriptor(descriptor: ToolCatalogDescriptor, { checkedExample = false } = {}): ToolDescriptor {
  const fields = DISCOVERY_FIELDS.flatMap(key => descriptor[key] === undefined ? [] : [[key, descriptor[key]]]);
  const { sideEffects } = descriptor;
  const effect = sideEffects === undefined || sideEffects === 'unknown' ? {} : { sideEffects };
  const inputExample = checkedExample ? descriptor.inputExample : undefined;
  return { ...Object.fromEntries(fields), id: descriptor.id, ...effect, ...(inputExample === undefined ? {} : { inputExample }) };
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
    return await check ? entry : undefined;
  }
  async function missing(id: string): Promise<null> {
    // Explicit admission denials stay opaque. Only consult this caller's own catalog when
    // a tool is absent from the turn, and never return its schema or dispatch it.
    if (snapshot.byId.has(id)) return null;
    const row = await host.catalog?.describe({ id });
    // Without a caller-visible match, a distinct response would let a caller probe for vetoed ids.
    if (admit && row?.id !== id) return null;
    throw missingToolInputError({ id, known: row?.id === id, reason: row?.id === id ? row.unavailableReason : undefined });
  }
  async function describe({ id }: { id: string }): Promise<ToolDescriptor | null> {
    const entry = await allowed(id);
    if (!entry) return missing(id);
    const descriptor = publicDescriptor(entry.availability.descriptor, { checkedExample: true });
    if (!legacy || !host.catalog) return descriptor;
    const bound = await host.catalog.describe({ id });
    if (bound?.id !== id || bound.unavailableReason !== undefined) {
      throw missingToolInputError({ id, known: true, reason: bound?.id === id ? bound.unavailableReason : undefined });
    }
    // Ranking adapters do not author the command contract. In particular, absence of a checked
    // example must not expose a conflicting or unvalidated catalog example.
    return { ...publicDescriptor(bound), ...descriptor, ...(bound.readOnly === false ? { readOnly: false } : {}) };
  }
  async function search({ query }: { query: string }, { limit = 10 } = {}): Promise<Hits> {
    // Rank before projecting so denied high-ranked rows cannot consume the visible limit.
    // Search text, vendor metadata and injected descriptions stay private.
    return collectRankedHits({ catalog: host.catalog ?? snapshot.index, query, limit, project: async ({ id, score, source }) => {
      const entry = await allowed(id);
      const indexed = snapshot.index.describe({ id });
      if (!entry || 'reason' in entry.availability || !indexed) return undefined;
      const { description = id, readOnly } = entry.availability.descriptor;
      return { id, description, score, source, inputSignature: indexed.inputSignature,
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
