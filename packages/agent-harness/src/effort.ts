import { orFallback } from '@jini-ai/core/errors/idioms';
import { abortable } from '@jini-ai/core/provider-entry';
import { cachedCatalog, catalogEffortLevels, sharedCatalog, type ModelCatalog } from './catalog.js';
import type { AgentHarnessOptions } from './contracts.js';

export type EffortOptions = AgentHarnessOptions & { loadCatalog: () => Promise<ModelCatalog> };

const retryDelay = 30_000;

/**
 * The catalog for effort checks. It shares the one cached download with model details and lists, or caches a
 * host's own loader the same way. A run continues without the catalog when it cannot be loaded, and for a
 * moment later turns do not wait for it either.
 * Share the download across turns. Cancelling one turn only stops its own wait.
 */
export function createEffortCatalog(load: (() => Promise<ModelCatalog>) | undefined, provider?: AgentHarnessOptions['provider']) {
  if (!load && provider === 'openai-compatible') return async () => ({});
  const cached = load ? cachedCatalog({ load, retryMs: retryDelay }) : sharedCatalog;
  let refreshAt = 0;
  return async (): Promise<ModelCatalog> => {
    if (Date.now() < refreshAt) return {};
    const catalog = await orFallback({
      work: cached, fallback: undefined, step: 'read model reasoning support',
    }, { observe: () => {} });
    if (!catalog) refreshAt = Date.now() + retryDelay;
    return catalog ?? {};
  };
}

/** An unknown model can still accept effort, especially behind a compatible endpoint. */
export async function checkEffort(options: EffortOptions, signal: AbortSignal, { knownReasoning }: { knownReasoning?: boolean | undefined } = {}) {
  const { reasoningEffort: effort, provider, model, loadCatalog } = options;
  if (!effort) return;
  const catalog = await abortable(signal, loadCatalog);
  const entry = catalogEntry(options, catalog);
  const levels = supportedLevels(entry, provider);
  if (unsupportedEffort({ reasoning: entry?.reasoning ?? knownReasoning, levels })) {
    throw new Error(`The model ${model} does not support reasoning effort. Leave reasoning effort unset.`);
  }
  if (levels?.includes(effort) === false) {
    throw new Error(`The model ${model} does not support reasoning effort "${effort}". Choose ${levels.join(', ')}.`);
  }
}

function unsupportedEffort({ reasoning, levels }: { reasoning: boolean | undefined; levels: readonly string[] | null }) {
  return reasoning === false || levels?.length === 0;
}

function supportedLevels(entry: ReturnType<typeof catalogEntry>, provider: string) {
  return entry ? catalogEffortLevels(entry, provider) : null;
}

function catalogEntry({ provider, model }: AgentHarnessOptions, catalog?: ModelCatalog) {
  return catalog?.[provider === 'openai-compatible' ? 'openai' : provider]?.models?.[model];
}
