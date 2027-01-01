import { orFallback } from '@jini-ai/core/errors/idioms';
import { abortable } from '@jini-ai/core/provider-entry';
import { catalogEffortLevels, fetchModelCatalog, type ModelCatalog } from './catalog.js';
import type { AgentHarnessOptions } from './contracts.js';

export type EffortOptions = AgentHarnessOptions & { loadCatalog: () => Promise<ModelCatalog> };

const hour = 60 * 60_000;
const retryDelay = 30_000;

/** Share the download across turns. Cancelling one turn only stops its own wait. */
export function createEffortCatalog(load: (() => Promise<ModelCatalog>) | undefined, provider?: AgentHarnessOptions['provider']) {
  if (!load && provider === 'openai-compatible') return async () => ({});
  let lastGood: ModelCatalog | undefined;
  let refreshAt = 0;
  let pending: Promise<ModelCatalog> | undefined;

  async function refresh() {
    const catalog = await orFallback({
      work: load ?? fetchModelCatalog, fallback: undefined, step: 'read model reasoning support',
    }, { observe: () => {} });
    if (catalog) lastGood = catalog;
    refreshAt = Date.now() + (catalog ? hour : retryDelay);
    return lastGood ?? {};
  }

  return () => {
    if (Date.now() < refreshAt) return Promise.resolve(lastGood ?? {});
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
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
