import { bedrockCatalog, type FoundationList } from './bedrock-catalog.js';
import type { Dispatcher } from 'undici-types';
import { createProviderDeadline, providerStatusKind, providerNetworkErrorKind, extractParsedProviderErrorDetail } from './response-text.js';
import { redactSecrets } from '@jini-ai/core';
/**
 * @module providers/model-catalog
 *
 * Live model-catalog discovery for BYOK providers (OpenAI-compatible,
 * Anthropic, Google, AIHubMix, SenseAudio, plus static seeds for Bedrock and
 * an explicit "unsupported" response for Azure). Ported from OD's
 * `integrations/provider-models.ts` (`listProviderModels`) with its
 * upstream contracts-package type imports repointed at this package's own
 * vendored `types.ts`, and its `../connectionTest.js` SSRF-guard /
 * secret-redaction imports repointed at this package's own vendored
 * `connection-guard.ts` (see that module's doc comment for what was and
 * wasn't pulled from the 2,600-line origin file). Logic is otherwise
 * unchanged — product-neutral as found (a bare BYOK-protocol model lister,
 * no OD-branded strings).
 */

import type { ConnectionTestProtocol, ProviderModelOption, ProviderModelsQuery, ProviderModelsResponse, DnsLookupAddress } from '@jini-ai/core/contracts/agents';
import { defaultDnsLookup, validateBaseUrl, validateBaseUrlResolved } from './connection-guard.js';
import { type AIHubMixCatalogType, aihubmixCatalogUrl, aihubmixHeaders, parseAIHubMixCatalog } from './aihubmix.js';
import { appendVersionedApiPath } from './provider-url.js';
import { googleProviderModelsUrl, normalizeGoogleModelId } from './google.js';
import { type ProviderTimingHook, providerRequest } from './provider-request.js';

/** The core query plus this runtime's transport-only field (an undici dispatcher), which a universal contract cannot name. */
export interface ProviderModelsInput extends ProviderModelsQuery {
  /** Fired once per outbound request, before reading the response body. */
  onTiming?: ProviderTimingHook;

  /** Optional full-catalog projection before legacy chat filtering. */
  projectPage?: (data: unknown) => ProviderModelOption[];
  requestInit?: { dispatcher?: Dispatcher | undefined };
  aihubmixType?: AIHubMixCatalogType;
  listFoundationModels?: FoundationList;
  observability?: Parameters<typeof bedrockCatalog>[0]['observability'];
}

const PROVIDER_MODELS_TIMEOUT_MS = 12_000;

// Every protocol `providerModelsUrl` resolves an endpoint for EXCEPT
// `aihubmix` — its catalogue is public and `providerModelsHeaders` already
// sends no `Authorization` for a blank key (see that function's own
// comment). For the rest, an empty key is never a legitimate request: the
// provider will reject it, but with a generic "no credential" error that
// reads as a broken integration rather than a missing key. Failing fast
// here, before any network access, turns that into a clear local message
// instead — the same class of gap for every one of these protocols (not
// just Google, where an operator first reported it).
const PROTOCOLS_REQUIRING_API_KEY: ReadonlySet<ConnectionTestProtocol> = new Set<ConnectionTestProtocol>(['openai', 'senseaudio', 'anthropic', 'google']);

function missingApiKeyResponse(startedAt: number): ProviderModelsResponse {
  return {
    ok: false,
    kind: 'auth_failed',
    latencyMs: Date.now() - startedAt,
    detail: 'No API key saved. Save one to load models.',
  };
}
const BEDROCK_MODEL_OPTIONS: ProviderModelOption[] = [
  { id: 'anthropic.claude-3-5-sonnet-20241022-v2:0', label: 'Claude 3.5 Sonnet v2' },
  { id: 'anthropic.claude-3-5-haiku-20241022-v1:0', label: 'Claude 3.5 Haiku' },
  { id: 'anthropic.claude-3-haiku-20240307-v1:0', label: 'Claude 3 Haiku' },
  { id: 'amazon.nova-pro-v1:0', label: 'Amazon Nova Pro' },
  { id: 'amazon.nova-lite-v1:0', label: 'Amazon Nova Lite' },
  { id: 'amazon.nova-micro-v1:0', label: 'Amazon Nova Micro' },
];

function uniqueModels(models: ProviderModelOption[]): ProviderModelOption[] {
  const seen = new Set<string>();
  const out: ProviderModelOption[] = [];
  for (const model of models) {
    const id = model.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: model.label.trim() || id });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const NON_CHAT_MODEL_FRAGMENTS = ['embedding', 'moderation', 'rerank', 'whisper', 'tts', 'transcribe', 'speech', 'image', 'video', 'dall-e', 'stable-diffusion', 'flux'];

/** Whether an id's name says it chats. It only excludes, for listings that do not declare what a model does. */
export function isOpenAiChatModelId(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  if (!normalized) return false;
  if (
    NON_CHAT_MODEL_FRAGMENTS.some(fragment => normalized.includes(fragment)) ||
    (normalized.includes('wan') && /(?:^|[-_.:])(?:t2v|i2v|v2v)(?:[-_.:]|$)/u.test(normalized))
  ) {
    return false;
  }
  return !/(?:^|[-_.:])(?:t2i|i2i|t2v|i2v|v2v|tts|asr|ocr)(?:[-_.:]|$)/u.test(normalized);
}

function extractOpenAiModels(data: unknown): ProviderModelOption[] {
  const items = (data as { data?: unknown }).data;
  if (!Array.isArray(items)) return [];
  return items
      .map((item) => (item as { id?: unknown })?.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .filter(isOpenAiChatModelId)
      .map((id) => ({ id, label: id }));
}

function extractAnthropicModels(data: unknown): ProviderModelOption[] {
  const items = (data as { data?: unknown }).data;
  if (!Array.isArray(items)) return [];
  return items
      .map((item) => {
        const obj = item && typeof item === 'object'
          ? item as { id?: unknown; display_name?: unknown; displayName?: unknown }
          : null;
        const id = typeof obj?.id === 'string' ? obj.id : '';
        const label = [obj?.display_name, obj?.displayName].find((name): name is string => typeof name === 'string') ?? id;
        return id ? { id, label } : null;
      })
      .filter((item): item is ProviderModelOption => item != null);
}

function googleModelId(rawName: unknown, rawBaseModelId: unknown): string {
  if (typeof rawBaseModelId === 'string' && rawBaseModelId.trim()) {
    return normalizeGoogleModelId({ model: rawBaseModelId });
  }
  if (typeof rawName !== 'string') return '';
  return normalizeGoogleModelId({ model: rawName });
}

function supportsGoogleGenerateContent(item: unknown): boolean {
  const methods = (item as { supportedGenerationMethods?: unknown; supported_actions?: unknown })
    ?.supportedGenerationMethods
    ?? (item as { supported_actions?: unknown })?.supported_actions;
  return Array.isArray(methods) && methods.includes('generateContent');
}

function extractGoogleModels(data: unknown): ProviderModelOption[] {
  const items = (data as { models?: unknown }).models;
  if (!Array.isArray(items)) return [];
  return items
      // supportsGoogleGenerateContent only returns true for an item whose
      // (optionally-chained) supportedGenerationMethods/supported_actions
      // resolves to an array — a non-object item can never satisfy that, so
      // every item reaching .map() below is already known to be an object.
      // No redundant `typeof item === 'object'` re-check here.
      .filter(supportsGoogleGenerateContent)
      .map((item) => {
        const obj = item as { name?: unknown; baseModelId?: unknown; displayName?: unknown };
        const id = googleModelId(obj.name, obj.baseModelId);
        const label = typeof obj.displayName === 'string' && obj.displayName.trim()
          ? obj.displayName
          : id;
        return id ? { id, label } : null;
      })
      .filter((item): item is ProviderModelOption => item != null);
}

/** The query parameter each protocol's model listing pages with. */
function pageCursorParam(protocol: ConnectionTestProtocol): string {
  if (protocol === 'google') return 'pageToken';
  return protocol === 'anthropic' ? 'after_id' : 'cursor';
}

function providerModelsUrl(protocol: ConnectionTestProtocol, baseUrl: string, apiKey: string, type: AIHubMixCatalogType = 'llm'): string {
  if (protocol === 'aihubmix') {
    // AIHubMix exposes its chat catalogue on a dedicated endpoint
    // (GET /api/v1/models?type=llm), not the OpenAI /v1/models route.
    return aihubmixCatalogUrl({ baseUrl, type });
  }
  if (protocol === 'openai' || protocol === 'senseaudio') {
    return appendVersionedApiPath({ baseUrl, suffix: '/models' });
  }
  if (protocol === 'anthropic') {
    const url = new URL(appendVersionedApiPath({ baseUrl, suffix: '/models' }));
    url.searchParams.set('limit', '1000');
    return url.toString();
  }
  if (protocol === 'google') {
    return googleProviderModelsUrl({ baseUrl: baseUrl, apiKey: apiKey });
  }
  throw new Error(`Unsupported protocol: ${protocol}`);
}

function providerModelsHeaders(
  protocol: ConnectionTestProtocol,
  apiKey: string,
): Record<string, string> {
  if (protocol === 'openai' || protocol === 'senseaudio') {
    return { authorization: `Bearer ${apiKey}` };
  }
  if (protocol === 'aihubmix') {
    // The catalogue is public — only attach Bearer auth (+ APP-Code) when the
    // caller actually supplied a key. An empty `Bearer ` would be rejected by
    // some gateways, so send no headers when the key is blank.
    return apiKey.trim() ? aihubmixHeaders({ apiKey: apiKey }) : {};
  }
  if (protocol === 'anthropic') {
    return {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    };
  }
  return {};
}

// Only the protocols `providerModelsUrl` actually resolves a listing
// endpoint for — `listProviderModels` short-circuits `azure`/`bedrock`
// before this point, and `providerModelsUrl` itself throws for every other
// `ConnectionTestProtocol` value, so this function is only ever called with
// one of these five. Narrowing the parameter type (rather than accepting
// the full `ConnectionTestProtocol` union with a defensive `return []`
// fallback) keeps the if-chain exhaustive without an unreachable branch.
type ModelListProtocol = 'aihubmix' | 'openai' | 'senseaudio' | 'anthropic' | 'google';

function extractProviderModels(protocol: ModelListProtocol, data: unknown, type: AIHubMixCatalogType = 'llm'): ProviderModelOption[] {
  // SenseAudio's /v1/models response follows the OpenAI envelope
  // (`{ data: [{ id, ... }] }`), so the same extractor handles both.
  // Chat picker: drop media-generation rows. AIHubMix's `?type=llm` matches any
  // model whose `types` merely contains `llm`, so dual-tagged image models
  // (e.g. gpt-image-2 -> "image_generation,llm") would otherwise leak in. Those
  // belong to the dedicated image/video/audio pickers.
  if (protocol === 'aihubmix') return parseAIHubMixCatalog({ data }, { type });
  if (protocol === 'openai' || protocol === 'senseaudio') return extractOpenAiModels(data);
  if (protocol === 'anthropic') return extractAnthropicModels(data);
  return extractGoogleModels(data);
}

/**
 * Fetches the live model catalog for a BYOK provider connection. Validates
 * the base URL (sync + DNS-resolved SSRF guard) before issuing any request,
 * dispatches per-protocol (a static seed for Bedrock, an explicit
 * "unsupported" response for Azure), and normalizes every provider's
 * response envelope into a de-duplicated, alphabetized `{ id, label }[]`.
 */
// `result` + a trailing `return result;` after the try/catch/finally,
// rather than returning directly from inside `catch` (every return inside
// `try` stays a direct early return): a v8/istanbul coverage-instrumentation
// artifact, re-derived empirically for this exact shape (a minimal
// `try { return A } catch { return B } finally {}` repro reproduces an
// uncoverable phantom branch at the `finally` clause's own opening brace,
// regardless of which/how many try/catch paths a test exercises — verified
// with `success`, `try-throws-then-caught`, and `throw-from-inside-catch`
// scenarios, all leaving the same phantom branch at 0). Only `catch`
// needed to change: with `try`'s own returns direct and only `catch`
// falling through, the phantom branch doesn't appear (also re-derived).
// TypeScript accepts `result` as definitely assigned at the trailing
// `return` because every real path through `try` above already returns or
// throws — the only way to fall through to it is via `catch`, which
// assigns unconditionally.
export async function listProviderModels(requiredArgs: Pick<ProviderModelsInput, "protocol" | "baseUrl" | "apiKey">, optionalArgs: Omit<ProviderModelsInput, "protocol" | "baseUrl" | "apiKey"> = {}
): Promise<ProviderModelsResponse> {
  const input: ProviderModelsInput = { ...optionalArgs, ...requiredArgs };
  const start = Date.now();
  const preflight = await modelCatalogPreflight({ input, start });
  if ('response' in preflight) return preflight.response;

  let url: string;
  try {
    url = providerModelsUrl(input.protocol, input.baseUrl, input.apiKey, input.aihubmixType);
  } catch (err) {
    return {
      ok: false,
      kind: 'unsupported_protocol',
      latencyMs: Date.now() - start,
      // `providerModelsUrl`'s only throw site is `throw new Error(...)`; the
      // cast (rather than an `instanceof` guard) documents that the
      // non-Error case can't occur here without adding an untestable branch.
      detail: (err as Error).message,
    };
  }

  const deadline = createProviderDeadline({ timeoutMs: PROVIDER_MODELS_TIMEOUT_MS }, input);

  // Keep the catch result staging for the instrumentation reason documented above.
  let result: ProviderModelsResponse;
  try {
    return await collectModelPages({ input, start, url, signal: deadline.signal, pinnedAddress: preflight.pinnedAddress });
  } catch (err) {
    const latencyMs = Date.now() - start;
    const kind = providerNetworkErrorKind({ err });
    const message = err instanceof Error ? err.message : String(err);
    result = {
      ok: false,
      kind,
      latencyMs,
      detail: redactSecrets({ input: message }, { exactSecrets: [input.apiKey] }),
    };
  } finally {
    deadline.dispose();
  }
  return result;
}

type CatalogPreflight = { response: ProviderModelsResponse } | { pinnedAddress: DnsLookupAddress | undefined };

async function modelCatalogPreflight(
  { input, start }: { input: ProviderModelsInput; start: number },
): Promise<CatalogPreflight> {
  if (input.protocol === 'azure') {
    return { response: {
      ok: false,
      kind: 'unsupported_protocol',
      latencyMs: Date.now() - start,
      detail: 'Azure OpenAI deployment discovery is not supported from the inference endpoint.',
    } };
  }

  const missingKey = PROTOCOLS_REQUIRING_API_KEY.has(input.protocol) && !input.apiKey.trim();
  // Preserve syntax/host refusals, but a missing credential needs no DNS lookup that could mask it.
  // Requests that can proceed, including anonymous public catalogs, retain resolved SSRF checks.
  const validated = missingKey ? validateBaseUrl({ baseUrl: input.baseUrl })
    : await validateBaseUrlResolved({ baseUrl: input.baseUrl, lookup: input.dnsLookup ?? defaultDnsLookup });
  if (validated.error || !validated.parsed) {
    return { response: {
      ok: false,
      kind: validated.forbidden ? 'forbidden' : 'invalid_base_url',
      latencyMs: Date.now() - start,
      // Non-null assertion, not a runtime guard: every BaseUrlValidationResult
      // this branch's guard condition can produce sets `error` alongside a
      // missing `parsed` (connection-guard.ts never returns neither/both) —
      // `?? ''` would satisfy the `detail: string` type too, but per this
      // package's coverage-loop policy an assertion is more honest about
      // "TS requires an `undefined` guard here that can't actually occur".
      detail: validated.error!,
    } };
  }
  if (input.protocol === 'bedrock') {
    return { response: await bedrockCatalog(input, BEDROCK_MODEL_OPTIONS, start) };
  }
  if (missingKey) {
    return { response: missingApiKeyResponse(start) };
  }

  return { pinnedAddress: validated.pinnedAddress };
}

type CatalogPage = { data: unknown; status: number; latencyMs: number };
type CatalogPageResult = CatalogPage | { failure: ProviderModelsResponse };

function parseCatalogBody({ rawText }: { rawText: string }, _options = {}): { data: unknown; parseError?: string } {
  let data: unknown = {};
  let parseError: string | undefined;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch (err) {
    // JSON.parse only ever throws a SyntaxError (an Error); the cast
    // documents that rather than adding an untestable non-Error branch.
    parseError = (err as Error).message;
  }
  return { data, ...(parseError === undefined ? {} : { parseError }) };
}

async function fetchCatalogPage(
  { input, start, url, signal, pinnedAddress }: { input: ProviderModelsInput; start: number; url: string; signal: AbortSignal; pinnedAddress: DnsLookupAddress | undefined },
  _options = {},
): Promise<CatalogPageResult> {
  const response = await providerRequest(
    { url, init: { method: 'GET', headers: providerModelsHeaders(input.protocol, input.apiKey), signal }, pinnedAddress },
    { fetchFn: input.fetchFn, requestInit: input.requestInit, onTiming: input.onTiming },
  );
  const latencyMs = Date.now() - start;
  const rawText = await response.text();
  const { data, parseError } = parseCatalogBody({ rawText });

  if (!response.ok) {
    const detail = parseError
      ? rawText.trim().slice(0, 240) || parseError
      : extractParsedProviderErrorDetail({ data, rawText });
    return { failure: {
      ok: false,
      kind: providerStatusKind({ status: response.status }),
      latencyMs,
      status: response.status,
      detail: redactSecrets({ input: detail }, { exactSecrets: [input.apiKey] }),
    } };
  }

  if (parseError) {
    return { failure: {
      ok: false,
      kind: 'unknown',
      latencyMs,
      status: response.status,
      detail: redactSecrets({ input: parseError }, { exactSecrets: [input.apiKey] }),
    } };
  }

  return { data, status: response.status, latencyMs };
}

function catalogPageCursor(
  { protocol, envelope }: { protocol: ConnectionTestProtocol; envelope: { nextPageToken?: unknown; has_more?: unknown; last_id?: unknown; next_cursor?: unknown } },
  _options = {},
): string | undefined {
  if (protocol === 'google' && typeof envelope.nextPageToken === 'string') return envelope.nextPageToken;
  if (envelope.has_more === true && typeof envelope.last_id === 'string') return envelope.last_id;
  return typeof envelope.next_cursor === 'string' ? envelope.next_cursor : undefined;
}

function nextCatalogPage(
  { protocol, data, cursors, url, latencyMs }: { protocol: ConnectionTestProtocol; data: unknown; cursors: Set<string>; url: string; latencyMs: number },
  _options = {},
): string | ProviderModelsResponse | undefined {
  const envelope = data && typeof data === 'object' ? data as { nextPageToken?: unknown; has_more?: unknown; last_id?: unknown; next_cursor?: unknown } : {};
  const cursor = catalogPageCursor({ protocol, envelope });
  if (envelope.has_more === true && !cursor) return { ok: false, kind: 'unknown', latencyMs, detail: 'Provider omitted its pagination cursor.' };
  if (!cursor) return undefined;
  if (cursors.has(cursor)) return { ok: false, kind: 'unknown', latencyMs, detail: 'Provider repeated a pagination cursor.' };
  cursors.add(cursor);
  const next = new URL(url);
  next.searchParams.set(pageCursorParam(protocol), cursor);
  return next.toString();
}

function completedCatalog(
  { collected, status, latencyMs }: { collected: ProviderModelOption[]; status: number; latencyMs: number },
  _options = {},
): ProviderModelsResponse {
  const models = uniqueModels(collected);
  if (models.length === 0) {
    return {
      ok: false,
      kind: 'no_models',
      latencyMs,
      status,
      detail: 'Provider returned no usable text-generation models.',
    };
  }
  return {
    ok: true,
    kind: 'success',
    latencyMs,
    status,
    models,
  };
}

async function collectModelPages(
  { input, start, url, signal, pinnedAddress }: { input: ProviderModelsInput; start: number; url: string; signal: AbortSignal; pinnedAddress: DnsLookupAddress | undefined },
  _options = {},
): Promise<ProviderModelsResponse> {
  const extractModels = (protocol: ModelListProtocol, data: unknown) =>
    extractProviderModels(protocol, data, input.aihubmixType);
  const collected: ProviderModelOption[] = [];
  const cursors = new Set<string>();
  while (cursors.size < 100) {
    const page = await fetchCatalogPage({ input, start, url, signal, pinnedAddress });
    if ('failure' in page) return page.failure;
    const { data, latencyMs } = page;
    // Safe: `url` above only resolves for the five protocols
    // `ModelListProtocol` covers (providerModelsUrl throws for every other
    // ConnectionTestProtocol, and azure/bedrock already returned above).
    collected.push(...(input.projectPage?.(data) ?? extractModels(input.protocol as ModelListProtocol, data)));
    const next = nextCatalogPage({ protocol: input.protocol, data, cursors, url, latencyMs });
    if (typeof next !== 'string') return next ?? completedCatalog({ collected, status: page.status, latencyMs });
    url = next;
  }
  return { ok: false, kind: 'unknown', latencyMs: Date.now() - start, detail: 'Provider pagination exceeded its safety limit.' };
}
