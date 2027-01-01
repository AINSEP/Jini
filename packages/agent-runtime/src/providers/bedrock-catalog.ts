import { recordFallback } from '@jini-ai/core/contracts/observability-module';
import type { ProviderModelsResponse, ProviderModelOption } from '@jini-ai/core/contracts/agents';
import { createProviderDeadline } from './response-text.js';

interface Summary {
  modelId?: string;
  modelName?: string;
  inputModalities?: readonly string[];
  outputModalities?: readonly string[];
}

/** Bind the regional client's ListFoundationModels operation in the host. */
export type FoundationList = (request: { byOutputModality: 'TEXT' }, options: { abortSignal: AbortSignal }) =>
  Promise<{ modelSummaries?: readonly Summary[] }>;

function textModels(rows: readonly Summary[]) {
  const models = new Map<string, ProviderModelOption>();
  for (const row of rows) {
    if (row.inputModalities && !row.inputModalities.includes('TEXT')) continue;
    if (row.outputModalities && !row.outputModalities.includes('TEXT')) continue;
    const id = row.modelId?.trim();
    if (id) models.set(id, { id, label: row.modelName?.trim() || id });
  }
  return [...models.values()];
}

export async function bedrockCatalog(input: { observability?: Parameters<typeof recordFallback>[0]['port']; listFoundationModels?: FoundationList; signal?: AbortSignal },
  seed: ProviderModelOption[], start: number): Promise<ProviderModelsResponse> {
  const fallback = (): ProviderModelsResponse => ({
    ok: true, kind: 'success', source: 'offline-fallback', models: seed.map(row => ({ ...row })),
    latencyMs: Date.now() - start, detail: 'Offline fallback. Bedrock model listing unavailable.',
  });
  if (!input.listFoundationModels) return fallback();
  const deadline = createProviderDeadline({ timeoutMs: 12_000 }, input);
  try {
    const result = await input.listFoundationModels({ byOutputModality: 'TEXT' }, { abortSignal: deadline.signal });
    if (!result.modelSummaries) return fallback();
    const models = textModels(result.modelSummaries);
    return { ok: models.length > 0, kind: models.length ? 'success' : 'no_models',
      latencyMs: Date.now() - start, source: 'provider-api', models };
  } catch (error) {
    if (input.signal?.aborted) return { ok: false, kind: 'timeout', latencyMs: Date.now() - start };
    recordFallback({ port: input.observability, error, wanted: 'bedrock.models', used: 'offline-fallback', reasonCode: 'MODEL_LIST_UNAVAILABLE' });
    return fallback();
  } finally {
    deadline.dispose();
  }
}
