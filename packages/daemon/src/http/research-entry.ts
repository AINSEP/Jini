import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { redactSecrets } from '@jini-ai/core';
import {
  webSearchContract, webSearchPort, type ResearchSearchRequest, type ResearchSource,
  type WebSearchEntry, type WebSearchPort,
} from '@jini-ai/core/contracts/web-search';
import { defineProviderEntry } from '@jini-ai/core/provider-entry';
import {
  providerOk, providerRejected, providerUnknown, type ProviderDefinition,
} from '@jini-ai/core/provider-registry';

export interface ResearchProviderCredentials {
  readonly apiKey?: string;
  readonly baseUrl?: string;
}

/**
 * Research transport contract: the route owns validation/HTTP errors; adapters own vendor I/O.
 * The compatibility entry also validates requests and normalizes failures for registry callers.
 */
export interface ResearchTransport {
  readonly id: string;
  search(required: { apiKey: string; credentials: ResearchProviderCredentials; request: ResearchSearchRequest },
    optional: Record<string, never>): Promise<{ readonly answer: string; readonly sources: readonly ResearchSource[] }>;
}

function supports(request: unknown): boolean {
  return typeof request === 'object' && request !== null && 'query' in request
    && typeof request.query === 'string' && request.query.trim().length > 0
    && (!('maxSources' in request) || validSourceLimit(request.maxSources));
}

export function validSourceLimit(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0);
}

/**
 * A copy of a provider failure with `apiKey` redacted from its message, name and stack, safe for the error sink.
 * The entry passes this copy to the host's failure callback and returns a generic failure to the caller.
 */
function redactProviderError(error: unknown, apiKey: string): Error {
  const redact = (input: string): string => redactSecrets({ input }, { exactSecrets: [apiKey] });
  const safeError = new Error(redact(error instanceof Error ? error.message : String(error)));
  if (error instanceof Error) {
    safeError.name = redact(error.name);
    if (error.stack === undefined) delete safeError.stack;
    else safeError.stack = redact(error.stack);
  }
  return safeError;
}

/** One credential scope per definition. Never put secret values on the descriptor. */
export function createResearchProviderEntry(
  { transport, credentials }: { transport: ResearchTransport; credentials: ResearchProviderCredentials },
  { id = transport.id, onFailure }: { id?: string; onFailure?: (error: Error) => void } = {},
): ProviderDefinition<WebSearchEntry> {
  const credentialKey = transport.id === 'tavily' ? 'TAVILY_API_KEY' : 'apiKey';
  const { apiKey } = credentials;
  const search: WebSearchPort['search'] = async (request, { signal }) => {
    if (signal?.aborted) return providerRejected({ code: 'invalid_request', message: 'Cancelled before dispatch.' });
    if (!apiKey?.trim()) return providerRejected({ code: 'not_configured', message: `Missing credentials for ${id}: ${credentialKey}.` });
    if (!supports(request)) return providerRejected({ code: 'unsupported', message: 'Search requires a query and a positive source limit when specified.' });
    try {
      const { answer, sources } = await transport.search({ apiKey, credentials, request }, {});
      return providerOk({ value: { schemaVersion: 1, answer, sources } });
    } catch (error) {
      // A host provider can throw transport text too; keep its configured key out of the sink.
      orFallbackSync({
        work: () => onFailure?.(redactProviderError(error, apiKey)),
        fallback: undefined, step: 'Report web search failure',
      });
      return providerUnknown({ code: 'unexpected_response', message: 'The search request failed.' });
    }
  };
  return {
    id,
    provider: defineProviderEntry<WebSearchPort, 'search'>({
      contract: webSearchContract, port: webSearchPort, version: 1, capabilities: ['search'],
      credentialKeys: [credentialKey], remote: true, paid: transport.id === 'tavily',
      supports, load: async () => ({ search }),
    }),
  };
}
