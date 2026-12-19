/**
 * Built-in engines for the tool-search benchmark. Only the baseline lives here: it ranks with
 * today's `createMemoryCatalog` from `@jini-ai/core`, unchanged, so every candidate engine is
 * compared against what ships now. Candidate engines arrive through `--engine-module`, which keeps
 * the runner decoupled from any search-engine port until one lands.
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createMemoryCatalog } from '../../packages/core/src/tool-catalog-memory.js';
import type { EvalEngine, EvalTool } from './types.js';

export const memoryCatalogBaseline: EvalEngine = {
  name: 'memory-catalog-baseline',
  create(catalog: readonly EvalTool[]) {
    // Title is not a createMemoryCatalog field today; passing only what it reads keeps the
    // baseline identical to production rather than quietly improving it.
    const index = createMemoryCatalog(catalog.map(({ id, description, keywords, usageNotes }) => ({
      id, description,
      ...(keywords === undefined ? {} : { keywords }),
      ...(usageNotes === undefined ? {} : { usageNotes }),
    })));
    return {
      search: (query: string, limit: number) => index.search({ query }, { limit }).map(({ id, score }) => ({ id, score })),
    };
  },
};

export const BUILT_IN_ENGINES: readonly EvalEngine[] = [memoryCatalogBaseline];

function isEngine(value: unknown): value is EvalEngine {
  return typeof value === 'object' && value !== null
    && typeof (value as EvalEngine).name === 'string' && typeof (value as EvalEngine).create === 'function';
}

/**
 * Load candidate engines from a module whose default export (or `engines` export) is one engine or
 * an array of them: `{ name, create(catalog) => { search(query, limit) } }`.
 */
export async function loadEngineModule(path: string): Promise<EvalEngine[]> {
  const mod = await import(pathToFileURL(resolve(path)).href) as { default?: unknown; engines?: unknown };
  const exported = mod.engines ?? mod.default;
  const list = Array.isArray(exported) ? exported : [exported];
  if (list.length === 0 || !list.every(isEngine)) {
    throw new Error(`${path}: default or "engines" export must be an engine { name, create } or an array of them`);
  }
  return list;
}
