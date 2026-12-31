import { orFallback } from '@jini-ai/core/errors/idioms';
import { abortable } from '@jini-ai/core/provider-entry';
import { fetchModelCatalog, getModelInfo } from './catalog.js';
import type { AgentHarnessOptions } from './contracts.js';

/** An unknown model can still accept effort, especially behind a compatible endpoint. */
export async function checkEffort(options: AgentHarnessOptions, signal: AbortSignal, knownReasoning?: boolean) {
  const { reasoningEffort: effort, provider, model, loadCatalog = fetchModelCatalog } = options;
  if (!effort) return;
  const catalog = await abortable(signal, () => orFallback({
    work: loadCatalog,
    fallback: undefined, step: 'read model reasoning support',
  }, { observe: () => {} }));
  const entry = catalog?.[provider === 'openai-compatible' ? 'openai' : provider]?.models?.[model];
  if ((entry?.reasoning ?? knownReasoning) === false) {
    throw new Error(`The model ${model} does not support reasoning effort. Leave reasoning effort unset.`);
  }
  if (!catalog || !entry) return;
  const info = await getModelInfo(provider, model, { loadCatalog: async () => catalog });
  const levels = info?.effortLevels;
  if (levels?.length && !levels.includes(effort)) {
    throw new Error(`The model ${model} does not support reasoning effort "${effort}". Choose ${levels.join(', ')}.`);
  }
}
