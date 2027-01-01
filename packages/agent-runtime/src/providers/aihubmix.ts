/**
 * @module providers/aihubmix
 *
 * AIHubMix BYOK provider — shared identity + outbound header helper.
 *
 * AIHubMix (https://aihubmix.com) is an OpenAI-wire-compatible aggregator
 * gateway: a single API key fronts OpenAI / Anthropic / Gemini models, routed
 * by model name on the upstream side (`claude*` -> Anthropic, `gemini*` / `imagen*`
 * -> Gemini, everything else -> OpenAI). Because the wire shape is identical to
 * OpenAI's, chat proxies, connection tests, model discovery and media
 * renderers all reuse the OpenAI call shape — the ONLY thing that differs is
 * the outbound headers, which is why every outbound call point funnels through
 * `aihubmixHeaders()` rather than hand-building `Authorization` inline.
 *
 * The distinctive AIHubMix detail is the `APP-Code` attribution header: a
 * fixed per-integration code that grants a usage discount (the same mechanism
 * cherry-studio and the dify plugin use). Injecting it in one helper keeps the
 * invariant "every AIHubMix request carries the APP-Code" enforceable in one
 * place instead of being re-derived at each call site.
 *
 * This is a third-party gateway's own wire protocol, not a product-owned
 * integration — ported verbatim (zero imports, no product-identity strings
 * in the origin).
 */

// Fixed App Code for this integration (from https://aihubmix.com/appstore).
// Sent as the APP-Code attribution header on every AIHubMix request to grant
// the integration's usage discount. When empty, the header is omitted and the
// integration still works (just without the discount).
export const AIHUBMIX_APP_CODE = 'DMCY9912';

// Default base URL a caller can assume when its BYOK form leaves the field
// blank. Kept here as the single source of truth so a chat proxy, media
// renderer and connection test can all default to the same origin.
export const AIHUBMIX_DEFAULT_BASE_URL = 'https://aihubmix.com/v1';

/**
 * Builds the outbound header set for an AIHubMix request: Bearer auth plus the
 * fixed `APP-Code` attribution header. Callers spread the result into their
 * `fetch` headers and may add `content-type` etc. on top.
 */
export function aihubmixHeaders({ apiKey }: { apiKey: string }, _optional: Record<string, never> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${apiKey}`,
    ...aihubmixAppCodeHeader(),
  };
}

/**
 * The APP-Code attribution header on its own (no auth). For the Anthropic /
 * Gemini routes, which carry their own auth header (`x-api-key` /
 * `x-goog-api-key`) — spread this alongside it so every AIHubMix request,
 * whatever the wire protocol, still carries APP-Code.
 *
 * `AIHUBMIX_APP_CODE` is a fixed non-empty literal (not a runtime-configurable
 * value), so this always returns the header — no conditional/empty-string
 * branch to test.
 */
export function aihubmixAppCodeHeader(): Record<string, string> {
  return { 'APP-Code': AIHUBMIX_APP_CODE };
}

/**
 * Origin of the configured AIHubMix base URL — the three protocol clients all
 * derive their endpoint from it:
 *   openai    -> `${origin}/v1`
 *   anthropic -> `${origin}` (+ /v1/messages)
 *   gemini    -> `${origin}/gemini` (+ /v1beta/models/{model}:...)
 */
export function aihubmixOriginFromBase({ baseUrl }: { baseUrl: string }, _optional: Record<string, never> = {}): string {
  try {
    return new URL(baseUrl || AIHUBMIX_DEFAULT_BASE_URL).origin;
  } catch {
    return 'https://aihubmix.com';
  }
}

// AIHubMix publishes its catalogue on a NON-OpenAI endpoint:
//   GET https://aihubmix.com/api/v1/models?type=llm
//   GET https://aihubmix.com/api/v1/models?type=image_generation
// (public, no auth required) returning `{ data: [{ model_id, model_name,
// types, ... }] }` — note `model_id`/`model_name`, not the OpenAI `id`. This
// lives under the host's `/api/v1` path, not the chat base's `/v1`, so the
// origin is derived from the configured base URL and the catalogue path
// appended.
export type AIHubMixCatalogType = 'llm' | 'image_generation' | 'tts' | 'video';

export function aihubmixCatalogUrl({ baseUrl, type }: { baseUrl: string; type: AIHubMixCatalogType }, _optional: Record<string, never> = {}): string {
  const origin = aihubmixOriginFromBase({ baseUrl });
  return `${origin}/api/v1/models?type=${type}`;
}

export interface AIHubMixCatalogModel {
  id: string;
  label: string;
}

// AIHubMix tags every catalogue row with a comma-separated `types` field
// (e.g. "llm", "llm,search", "image_generation,llm"). These are the
// media-generation capabilities that belong to dedicated image/video/audio
// pickers — NOT the chat model picker.
const AIHUBMIX_MEDIA_GENERATION_TYPES: ReadonlySet<string> = new Set(['image_generation', 'video', 'tts']);

function aihubmixRowTypes(row: unknown): string[] {
  const raw = (row as { types?: unknown })?.types;
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function aihubmixRowString(
  { row, key }: { row: unknown; key: 'model_id' | 'model_name' }, _options = {},
): string {
  const value = (row as Record<string, unknown>)?.[key];
  return typeof value === 'string' ? value : '';
}

function shouldSkipAIHubMixRow(
  { id, seen, row }: { id: string; seen: Set<string>; row: unknown },
  type: AIHubMixCatalogType = 'llm',
): boolean {
  if (!id || seen.has(id)) return true;
  if (type !== 'llm') return !aihubmixRowTypes(row).includes(type);
  return aihubmixRowTypes(row).some((type) => AIHUBMIX_MEDIA_GENERATION_TYPES.has(type));
}

/** Parses the AIHubMix catalogue envelope into { id, label } options. Reads
 *  `model_id` (the wire name sent as `model`) and `model_name` (display). */
export function parseAIHubMixCatalog({ data }: { data: unknown }, { type }: { type?: AIHubMixCatalogType } = {}
): AIHubMixCatalogModel[] {
  const rows = (data as { data?: unknown })?.data;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: AIHubMixCatalogModel[] = [];
  for (const row of rows) {
    const id = aihubmixRowString({ row, key: 'model_id' });
    if (shouldSkipAIHubMixRow({ id, seen, row }, type)) continue;
    seen.add(id);
    const name = aihubmixRowString({ row, key: 'model_name' });
    out.push({ id, label: name || id });
  }
  return out;
}
