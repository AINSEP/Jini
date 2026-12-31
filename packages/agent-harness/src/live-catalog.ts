import { reportCatalogFailure } from './catalog-diagnostics.js';
import type { ByokConfig } from '@jini-ai/core/contracts/execution';
import { createHash } from 'node:crypto';
import { isOpenAiChatModelId, listProviderModels } from '@jini-ai/agent-runtime/harness-hooks';
import { cachedCatalog, catalogEffortLevels, listings, modelCost, sharedCatalog, type CatalogModel, type ModelCatalog } from './catalog.js';
import type { AgentHarnessProvider } from './contracts.js';

interface Query {
  /** Stable host account or credential slot when storage is shared across users. */
  slot?: string;
  provider: AgentHarnessProvider;
  baseUrl?: string;
  readKey: () => string | undefined | Promise<string | undefined>;
}
interface Options {
  now?: () => number;
  ttlMs?: number;
  storage?: {
    get(id: string): Stored | undefined;
    set(id: string, value: Stored): unknown;
    delete(id: string): unknown;
  };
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
function efforts(row: Row, entry: CatalogModel, provider: string) {
  const vendor = strings(row.supported_reasoning_efforts ?? row.effortLevels ?? row.effort_levels);
  const effort = record(record(row.capabilities).effort);
  const levels = Object.keys(effort).filter(k => record(effort[k]).supported === true);
  if (vendor) return vendor;
  if (levels.length) return levels;
  if (effort.supported === false) return [];
  return catalogEffortLevels(entry, provider);
}
function timestamp(value: unknown) {
  if (typeof value === 'number') return value > 0 ? value * 1000 : null;
  const parsed = typeof value === 'string' ? Date.parse(value) : 0;
  return parsed > 0 ? parsed : null;
}
/** Epoch milliseconds. The catalog's release date is preferred over when the vendor created its listing. */
function releaseTime(row: Row, entry: CatalogModel) {
  return timestamp(entry.release_date) ?? timestamp(row.created_at ?? row.created);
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
  if (!result.ok) throw new CatalogFailure(result.kind, result.status);
  const catalog = await metadata().catch((error): ModelCatalog => {
    reportCatalogFailure('metadata', error);
    return {};
  });
  const provider = query.provider === 'openai-compatible' ? 'openai' : query.provider;
  const models = (result.models ?? []).map(({ id, label }) => {
    const entry = catalog[provider]?.models?.[id] ?? {};
    const row = rows.get(id)!;
    return { id, label, kind: modelKind(id, row, entry), effortLevels: efforts(row, entry, provider),
      prices: prices(row, entry), releasedAt: releaseTime(row, entry) };
  }).sort((a, b) => (b.releasedAt ?? 0) - (a.releasedAt ?? 0));
  if (JSON.stringify(models).includes(apiKey)) throw new Error('invalid_response');
  return { models, old: false, fetchedAt: (options.now ?? Date.now)() };
}

/**
 * Server-side discovery. Null means unknown. Prices are USD per million tokens. Models are newest
 * first, so a host that shows only some keeps the newest. Undated models come last.
 */
export function createModelCatalog(options: Options = {}) {
  const metadata = options.loadCatalog ? cachedCatalog({ load: options.loadCatalog, now: options.now }) : sharedCatalog;
  const storage = options.storage ?? new Map<string, Stored>();
  const generations = new Map<string, symbol>();
  const pending = new Map<string, { fingerprint: string; task: Promise<Snapshot> }>();

  function refresh(query: Query, key: string, id: string, fingerprint: string, previous?: Stored) {
    const running = pending.get(id);
    if (running?.fingerprint === fingerprint) return running.task;
    const task: Promise<Snapshot> = discover(query, key, options, metadata)
      .catch(error => failure(error, previous))
      .then(snapshot => {
        if (pending.get(id)?.task !== task) return empty('credential_changed');
        if (snapshot.fetchedAt !== null) storage.set(id, { fingerprint, snapshot: structuredClone(snapshot) });
        return snapshot;
      }).finally(() => {
        if (pending.get(id)?.task === task) pending.delete(id);
      });
    pending.set(id, { fingerprint, task });
    return task;
  }

  function invalidate(query: Query) {
    const id = bucket(query);
    generations.delete(id);
    pending.delete(id);
    storage.delete(id);
  }

  async function list(query: Query): Promise<Snapshot> {
    const id = bucket(query);
    const generation = generations.get(id) ?? Symbol();
    generations.set(id, generation);
    const key = await readCredential(query);
    if (generation !== generations.get(id)) return empty('credential_changed');
    if (!key?.trim()) {
      invalidate(query);
      return empty('missing_key');
    }
    return fromStorage(query, key, id);
  }

  function hasOtherCredential(id: string, fingerprint: string) {
    const running = pending.get(id);
    return running !== undefined && running.fingerprint !== fingerprint;
  }

  function fromStorage(query: Query, key: string, id: string): Snapshot | Promise<Snapshot> {
    const fingerprint = digest([id, key]);
    const saved = storage.get(id);
    if (!saved || saved.fingerprint !== fingerprint) {
      if (saved || hasOtherCredential(id, fingerprint)) invalidate(query);
      return refresh(query, key, id, fingerprint);
    }
    const snapshot = structuredClone(saved.snapshot);
    if (fresh(snapshot)) return snapshot;
    void refresh(query, key, id, fingerprint, saved).catch(error => reportCatalogFailure('refresh', error));
    return { ...snapshot, old: true, reason: snapshot.reason ?? 'refreshing' };
  }
  function fresh(snapshot: Snapshot) {
    const age = (options.now ?? Date.now)() - (snapshot.fetchedAt ?? 0);
    return age < (options.ttlMs ?? 300_000) && !snapshot.old;
  }

  async function lookup(query: Query, id: string) {
    const snapshot = await list(query);
    return { id, listed: snapshot.models.some(model => model.id === id) };
  }
  async function chat(query: Query) {
    const snapshot = await list(query);
    return { ...snapshot, models: snapshot.models.filter(m => m.kind === null || m.kind === "text") };
  }
  // Bind one instance per account when using the CMS probe or ExecutionPort directly.
  async function probe(config: ProbeConfig) {
    const { protocol, baseUrl, apiKey } = config;
    if (protocol === 'azure') return listProviderModels({ protocol, baseUrl, apiKey });
    const provider = config.providerId === 'openrouter' ? 'openrouter' : protocol;
    const snapshot = await chat({ provider, baseUrl, readKey: () => apiKey });
    return probeResult(snapshot);
  }

  async function listModels(config: ProbeConfig) {
    const result = await probe(config);
    if (!result.ok) throw Object.assign(new Error(result.detail), { providerStatus: result.status });
    return (result.models ?? []).map(model => model.id);
  }
  return { list, invalidate, lookup, chat, probe, listModels };
}

async function readCredential(query: Query) {
  try { return await query.readKey(); }
  catch (error) {
    reportCatalogFailure('credential', error);
    return undefined;
  }
}

type ProbeConfig = Pick<ByokConfig, 'protocol' | 'baseUrl' | 'apiKey'> & { providerId?: string | null };

function probeResult({ fetchedAt, models, reason, status }: Snapshot) {
  const kind = reason === 'missing_key' ? 'auth_failed' : reason ?? 'success';
  return {
    ok: fetchedAt !== null, kind, models,
    ...(reason ? { detail: reason } : {}),
    ...(status === undefined ? {} : { status }),
  };
}

class CatalogFailure extends Error {
  constructor(kind: string, readonly status?: number) { super(kind); }
}
type Snapshot = {
  models: Awaited<ReturnType<typeof discover>>['models'];
  fetchedAt: number | null;
  old: boolean;
  reason?: string;
  status?: number;
};
interface Stored { fingerprint: string; snapshot: Snapshot }
function digest(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function bucket(query: Query) {
  return digest([query.slot ?? '', query.provider, query.baseUrl ?? listings[query.provider].baseUrl]);
}
function empty(reason: string): Snapshot {
  return { models: [], fetchedAt: null, old: true, reason };
}
function failure(error: unknown, previous?: Stored): Snapshot {
  const reason = error instanceof CatalogFailure ? error.message : 'unavailable';
  if (previous) return { ...previous.snapshot, old: true, reason };
  const status = error instanceof CatalogFailure ? error.status : undefined;
  return status === undefined ? empty(reason) : { ...empty(reason), status };
}

function declaredKind(declaration: unknown) {
  const values = strings(declaration) ?? [declaration];
  if (values.includes('embedding') || values.includes('embeddings')) return 'embedding';
  if (values.includes('text') || values.includes('chat')) return 'text';
  if (values.includes('image') || values.includes('image_generation')) return 'image';
  if (values.includes('audio') || values.includes('speech')) return 'audio';
  return null;
}

/** What the vendor's own listing says a model is. */
function vendorKind(row: Row) {
  const declarations = [row.kind, row.type, row.output_modalities, record(row.architecture).output_modalities,
    record(row.modalities).output];
  for (const value of declarations) {
    const kind = declaredKind(value);
    if (kind) return kind;
  }
  const methods = strings(row.supportedGenerationMethods);
  if (!methods) return null;
  if (methods.includes('embedContent')) return 'embedding';
  return methods.includes('generateContent') ? null : 'other';
}

/** The type models.dev gives an entry, when it gives one. */
function listedKind({ kind, type }: CatalogModel) {
  const listed = kind ?? type;
  return listed === 'realtime' || listed === 'video' ? 'other' : declaredKind(listed);
}

/** The id is checked before trusting a "text" output, which models.dev also lists for models that do not chat. */
function guessedKind(id: string, output: ReturnType<typeof declaredKind>) {
  if (isOpenAiChatModelId(id) || (output && output !== 'text')) return output;
  return id.toLowerCase().includes('embed') ? 'embedding' : 'other';
}

function modelKind(id: string, row: Row, entry: CatalogModel) {
  return vendorKind(row) ?? listedKind(entry) ?? guessedKind(id, declaredKind(entry.modalities?.output));
}
