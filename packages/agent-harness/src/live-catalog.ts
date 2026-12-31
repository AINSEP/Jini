import { listProviderModels } from '@jini-ai/agent-runtime/harness-hooks';
import { listings, modelCost, sharedCatalog, type CatalogModel, type ModelCatalog } from './catalog.js';
import type { AgentHarnessProvider } from './contracts.js';

interface Query {
  provider: AgentHarnessProvider;
  baseUrl?: string;
  readKey: () => Promise<string | undefined>;
}
interface Options {
  fetchFn?: typeof fetch;
  loadCatalog?: () => Promise<ModelCatalog>;
}

type Row = Record<string, unknown>;
function record(value: unknown): Row {
  return value && typeof value === 'object' ? value as Row : {};
}
function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(v => typeof v === 'string' && v.length > 0) ? value : undefined;
}
function price(value: unknown) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function prices(row: Row, entry: CatalogModel) {
  const pricing = record(row.pricing);
  const input = price(pricing.prompt);
  const output = price(pricing.completion);
  if (input !== undefined && output !== undefined) return { input: input * 1e6, output: output * 1e6 };
  const cost = record(row.cost);
  const prompt = price(cost.input);
  const completion = price(cost.output);
  if (prompt !== undefined && completion !== undefined) return { input: prompt, output: completion };
  return publishedPrices(entry);
}
function publishedPrices(entry: CatalogModel) {
  const cost = modelCost(entry);
  if (price(cost?.input) === undefined || price(cost?.output) === undefined) return null;
  return cost ?? null;
}
function efforts(row: Row, entry: CatalogModel) {
  const vendor = strings(row.supported_reasoning_efforts ?? row.effortLevels ?? row.effort_levels);
  const effort = record(record(row.capabilities).effort);
  const levels = Object.keys(effort).filter(k => record(effort[k]).supported === true);
  if (vendor) return vendor;
  if (levels.length) return levels;
  if (effort.supported === false) return [];
  return strings(entry.reasoning_options?.find(o => o.type === 'effort')?.values) ?? (entry.reasoning === false ? [] : null);
}
function project(data: unknown, rows: Map<string, Row>, google: boolean) {
  const items = google ? record(data).models : record(data).data;
  if (!Array.isArray(items)) throw new Error('Missing model list');
  return items.flatMap(item => {
    const row = record(item);
    const raw = google ? row.name : row.id;
    if (typeof raw !== 'string') return [];
    const id = (google ? raw.replace(/^models\//u, '') : raw).trim();
    if (!id || rows.has(id)) return [];
    rows.set(id, row);
    const label = row.display_name ?? row.displayName ?? row.name;
    return [{ id, label: typeof label === 'string' ? label : id }];
  });
}

async function discover(query: Query, apiKey: string, options: Options, metadata: () => Promise<ModelCatalog>) {
  const listing = listings[query.provider];
  const rows = new Map<string, Row>();
  const result = await listProviderModels({
    protocol: listing.protocol, apiKey, baseUrl: query.baseUrl ?? listing.baseUrl,
  }, { ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}), projectPage: data => project(data, rows, listing.protocol === 'google') });
  if (!result.ok) throw new Error(result.kind);
  const catalog = await metadata().catch((): ModelCatalog => ({}));
  const provider = query.provider === 'openai-compatible' ? 'openai' : query.provider;
  const models = (result.models ?? []).map(({ id, label }) => {
    const entry = catalog[provider]?.models?.[id] ?? {};
    const row = rows.get(id)!;
    return { id, label, kind: null, effortLevels: efforts(row, entry), prices: prices(row, entry) };
  });
  if (JSON.stringify(models).includes(apiKey)) throw new Error('invalid_response');
  return { models, fetchedAt: Date.now() };
}

/** Server-side discovery. Null means unknown. Prices are USD per million tokens. */
export function createModelCatalog(options: Options = {}) {
  let loaded: Promise<ModelCatalog> | undefined;
  const metadata = () => loaded ??= (options.loadCatalog ?? sharedCatalog)().catch(error => {
    loaded = undefined;
    throw error;
  });
  return {
    async list(query: Query) {
      const key = await query.readKey();
      if (!key) throw new Error('missing_key');
      return discover(query, key, options, metadata);
    },
  };
}
