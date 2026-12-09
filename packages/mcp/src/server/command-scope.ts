import { orFallback } from '@jini-ai/core/errors/idioms';
import type { ToolDescriptor } from '@jini-ai/core';
import type { ToolCatalogBinding, ToolCatalogDescriptor } from './tools/tool-catalog-tools.js';
import type { CommandAdmission, CommandSurfaceHost } from './command-surface-types.js';
import type { PreparedSnapshot } from './command-surface-snapshot.js';

type Hits = NonNullable<Awaited<ReturnType<ToolCatalogBinding['search']>>>;
type Entry = NonNullable<ReturnType<PreparedSnapshot['byId']['get']>>;

export const UNAVAILABLE_COMMAND = 'This command is unavailable for this caller.';

const DISCOVERY_FIELDS = ['description', 'readOnly', 'inputSchema', 'inputExample', 'usageNotes', 'unavailableReason'] as const;

function publicDescriptor(descriptor: ToolCatalogDescriptor): ToolDescriptor {
  const fields = DISCOVERY_FIELDS.flatMap(key => descriptor[key] === undefined ? [] : [[key, descriptor[key]]]);
  const { sideEffects } = descriptor;
  const effect = sideEffects === undefined || sideEffects === 'unknown' ? {} : { sideEffects };
  return { ...Object.fromEntries(fields), id: descriptor.id, ...effect };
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
  async function describe({ id }: { id: string }): Promise<ToolDescriptor | null> {
    const entry = await allowed(id);
    if (!entry) return null;
    const descriptor = publicDescriptor(entry.availability.descriptor);
    if (!legacy || !host.catalog) return descriptor;
    const bound = await host.catalog.describe({ id });
    if (bound?.id !== id) return null;
    return { ...publicDescriptor(bound), ...descriptor, ...(bound.readOnly === false ? { readOnly: false } : {}) };
  }
  async function search({ query }: { query: string }, { limit = 10 } = {}): Promise<Hits> {
    // Rank before projecting. Ask for the whole candidate set so denied high-ranked rows cannot
    // consume the visible limit. Search text, vendor metadata and injected descriptions stay private.
    const options = { limit: snapshot.byId.size };
    const candidates = await (host.catalog ?? snapshot.index).search({ query }, options);
    const hits = await Promise.all((candidates ?? []).map(async ({ id, score, source }) => {
      const entry = await allowed(id);
      const indexed = snapshot.index.describe({ id });
      if (!entry || !indexed) return undefined;
      const { description = id, readOnly } = entry.availability.descriptor;
      return { id, description, score, source, inputSignature: indexed.inputSignature,
        ...(readOnly === undefined ? {} : { readOnly }) };
    }));
    return uniqueHits(hits, limit);
  }
  return { allowed, admission, describe, search };
}

function uniqueHits(hits: readonly (Hits[number] | undefined)[], limit: number): Hits {
  const seen = new Set<string>();
  const result = [];
  for (const hit of hits) {
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    result.push(hit);
    if (result.length >= limit) break;
  }
  return result;
}
