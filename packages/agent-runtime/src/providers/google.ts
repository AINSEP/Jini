import { trimCharsEnd } from '@jini-ai/core/text';
/**
 * @module providers/google
 *
 * URL-building helpers for the Google Generative Language (Gemini) REST
 * API. Product-neutral as found in the origin — zero imports, ported
 * verbatim.
 */

/** Strips any trailing `/v1`/`/v1beta` API-version segment and trailing slashes from a configured base URL. */
export function googleGenerativeLanguageBaseUrl({ baseUrl }: { baseUrl: string }, _optional: Record<string, never> = {}): string {
  const url = new URL(baseUrl);
  url.search = '';
  url.hash = '';
  const pathname = trimCharsEnd({ text: url.pathname, chars: '/' }).replace(/\/v\d+(?:beta)?$/i, '');
  url.pathname = pathname || '/';
  return trimCharsEnd({ text: url.toString(), chars: '/' });
}

/** Strips the `models/` prefix Google's API sometimes includes in a model id. */
export function normalizeGoogleModelId({ model }: { model: string }, _optional: Record<string, never> = {}): string {
  const trimmed = model.trim();
  return trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed;
}

/** URL-encodes a normalized model id for use as a path segment. */
export function googleModelPathSegment({ model }: { model: string }, _optional: Record<string, never> = {}): string {
  return encodeURIComponent(normalizeGoogleModelId({ model: model }));
}

/** Builds the non-streaming `generateContent` endpoint URL for a model. */
export function googleGenerateContentUrl({ baseUrl, model }: { baseUrl: string; model: string }, _optional: Record<string, never> = {}): string {
  return `${googleGenerativeLanguageBaseUrl({ baseUrl: baseUrl })}/v1beta/models/${googleModelPathSegment({ model: model })}:generateContent`;
}

/** Builds the SSE-streaming `streamGenerateContent` endpoint URL for a model. */
export function googleStreamGenerateContentUrl({ baseUrl, model }: { baseUrl: string; model: string }, _optional: Record<string, never> = {}): string {
  return `${googleGenerativeLanguageBaseUrl({ baseUrl: baseUrl })}/v1beta/models/${googleModelPathSegment({ model: model })}:streamGenerateContent?alt=sse`;
}

/** Keep the secret out of URLs, which proxies commonly log even on successful requests. */
export function googleCredentialHeaders({ apiKey }: { apiKey: string }, _options = {}): Record<string, string> {
  return { 'x-goog-api-key': apiKey };
}

/** Builds the model-catalog listing endpoint URL, with the API key attached as a query param. */
export function googleProviderModelsUrl({ baseUrl, apiKey }: { baseUrl: string; apiKey: string }, _optional: Record<string, never> = {}): string {
  const url = new URL(`${googleGenerativeLanguageBaseUrl({ baseUrl: baseUrl })}/v1beta/models`);
  url.searchParams.set('key', apiKey);
  return url.toString();
}
