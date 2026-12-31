import { listProviderModels } from '@jini-ai/agent-runtime/harness-hooks';
import type { ProviderModelsResponse } from '@jini-ai/core/contracts/agents';
import type { AgentHarnessModelCost, AgentHarnessProvider } from './contracts.js';

/** How each provider lists its models. Compatible servers and OpenRouter speak OpenAI's listing. */
export const listings = {
  openai: { protocol: 'openai', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  google: { protocol: 'google', baseUrl: 'https://generativelanguage.googleapis.com' },
  openrouter: { protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
  'openai-compatible': { protocol: 'openai', baseUrl: '' },
} as const;

/** The models this key can use at the provider, before any agent exists. */
export async function listModels(provider: AgentHarnessProvider, apiKey: string, baseUrl?: string): Promise<ProviderModelsResponse> {
  const listing = listings[provider];
  return listProviderModels({ protocol: listing.protocol, apiKey, baseUrl: baseUrl ?? listing.baseUrl });
}

export interface AgentModelInfo {
  reasoning: boolean;
  /** The effort values the model takes, for `reasoningEffort`. Empty when it takes none. */
  effortLevels: string[];
  imageInput: boolean;
  /** US dollars per million tokens, when the catalog knows it. */
  cost?: AgentHarnessModelCost;
}

/** The parts of a models.dev entry that are read here. */
export interface CatalogModel {
  reasoning?: boolean;
  reasoning_options?: { type: string; values?: string[] }[];
  modalities?: { input?: string[]; output?: string[] };
  kind?: string;
  type?: string;
  cost?: { input: number; output: number; cache_read?: number; cache_write?: number };
}

/** A provider's entry. `name`, `env` and `doc` describe how a person gives it a key. */
export type ModelCatalog = Record<string, { name?: string; env?: string[]; doc?: string; models?: Record<string, CatalogModel> } | undefined>;

const catalogUrl = 'https://models.dev/api.json';

/**
 * Download the published catalog.
 * @throws When the catalog cannot be reached or answers with an error.
 */
export async function fetchModelCatalog({ fetch: send = globalThis.fetch }: { fetch?: typeof fetch } = {}): Promise<ModelCatalog> {
  const response = await send(catalogUrl, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`The model catalog could not be read (HTTP ${response.status}).`);
  return await response.json() as ModelCatalog;
}

function effortLevels(entry: CatalogModel) {
  const options = entry.reasoning_options ?? [];
  const named = options.find(option => option.type === 'effort')?.values;
  if (named) return [...named];
  // Both engines turn these three into a thinking budget for models that only take a budget.
  return options.some(option => option.type === 'budget_tokens') ? ['low', 'medium', 'high'] : [];
}

export function modelCost({ cost }: CatalogModel): AgentHarnessModelCost | undefined {
  if (!cost) return undefined;
  const { input, output, cache_read: cacheRead, cache_write: cacheWrite } = cost;
  return { input, output, ...(cacheRead === undefined ? {} : { cacheRead }), ...(cacheWrite === undefined ? {} : { cacheWrite }) };
}

function modelInfo(entry: CatalogModel): AgentModelInfo {
  const cost = modelCost(entry);
  return {
    reasoning: entry.reasoning === true,
    effortLevels: effortLevels(entry),
    imageInput: entry.modalities?.input?.includes('image') ?? false,
    ...(cost ? { cost } : {}),
  };
}

/**
 * What the models.dev catalog knows about a model, or undefined for one it does not list.
 * The default loader shares one successful download.
 */
export async function getModelInfo(provider: AgentHarnessProvider, model: string,
  { loadCatalog = sharedCatalog }: { loadCatalog?: () => Promise<ModelCatalog> } = {}): Promise<AgentModelInfo | undefined> {
  const catalog = await loadCatalog();
  const entry = catalog[provider === 'openai-compatible' ? 'openai' : provider]?.models?.[model];
  return entry && modelInfo(entry);
}

let shared: Promise<ModelCatalog> | undefined;
export function sharedCatalog() {
  return shared ??= fetchModelCatalog().catch(error => {
    shared = undefined;
    throw error;
  });
}
