import type { ProviderModelsResponse } from '@jini-ai/core/contracts/agents';
import type { AgentHarnessModelCost, AgentHarnessProvider } from './contracts.js';

/** How each provider lists its models. Compatible servers and OpenRouter speak OpenAI's listing. */
const listings = {
  openai: { protocol: 'openai', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  google: { protocol: 'google', baseUrl: 'https://generativelanguage.googleapis.com' },
  openrouter: { protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
  'openai-compatible': { protocol: 'openai', baseUrl: '' },
} as const;

/** The models this key can use at the provider, before any agent exists. */
export async function listModels(provider: AgentHarnessProvider, apiKey: string, baseUrl?: string): Promise<ProviderModelsResponse> {
  // Loaded on use, so importing the shared root stays light.
  const { listProviderModels } = await import('@jini-ai/agent-runtime');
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
interface CatalogModel {
  reasoning?: boolean;
  reasoning_options?: { type: string; values?: string[] }[];
  modalities?: { input?: string[] };
  cost?: { input: number; output: number; cache_read?: number; cache_write?: number };
}

export type ModelCatalog = Record<string, { models?: Record<string, CatalogModel> } | undefined>;

const catalogUrl = 'https://models.dev/api.json';
let published: Promise<ModelCatalog> | undefined;

async function fetchCatalog(): Promise<ModelCatalog> {
  const response = await fetch(catalogUrl, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`The model catalog could not be read (HTTP ${response.status}).`);
  return await response.json() as ModelCatalog;
}

/** One download per process. A failed one is tried again on the next call. */
function publishedCatalog() {
  published ??= fetchCatalog().catch((error: unknown) => {
    published = undefined;
    throw error;
  });
  return published;
}

function effortLevels(entry: CatalogModel) {
  const options = entry.reasoning_options ?? [];
  const named = options.find(option => option.type === 'effort')?.values;
  if (named) return [...named];
  // Both engines turn these three into a thinking budget for models that only take a budget.
  return options.some(option => option.type === 'budget_tokens') ? ['low', 'medium', 'high'] : [];
}

function modelCost({ cost }: CatalogModel): AgentHarnessModelCost | undefined {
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
 * `loadCatalog` replaces the download, for a host that keeps its own copy.
 */
export async function getModelInfo(provider: AgentHarnessProvider, model: string,
  { loadCatalog = publishedCatalog }: { loadCatalog?: () => Promise<ModelCatalog> } = {}): Promise<AgentModelInfo | undefined> {
  const catalog = await loadCatalog();
  const entry = catalog[provider === 'openai-compatible' ? 'openai' : provider]?.models?.[model];
  return entry && modelInfo(entry);
}
