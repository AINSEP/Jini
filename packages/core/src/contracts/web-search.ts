import {
  providerEntryValidator, selectProvider, type OperationPort, type ProviderEntry,
  type ProviderLoadOptions, type SelectProviderOptions,
} from '../provider-entry.js';
import {
  createProviderRegistry, providerRejected, type ProviderDefinition, type ProviderRegistry,
  type ProviderResult, type RegisteredProvider,
} from '../provider-registry.js';
import type { DomainModel } from './model.js';

export interface ResearchSearchRequest {
  readonly query: string;
  readonly maxSources?: number;
}

export interface ResearchSource {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly publishedAt?: string;
  readonly provider: string;
}

export interface WebSearchResult extends DomainModel {
  readonly schemaVersion: 1;
  readonly answer: string;
  readonly sources: readonly ResearchSource[];
}

export const webSearchMethods = Object.freeze(['search'] as const);
export const webSearchPort = Object.freeze({ kind: 'operation', methods: webSearchMethods } as const);
export const webSearchContract = 'web-search';

/** Credentials belong to the adapter closure. Selection only sees their names. */
export interface WebSearchPort extends OperationPort<typeof webSearchMethods[number]> {
  search(request: ResearchSearchRequest, options: ProviderLoadOptions): Promise<ProviderResult<WebSearchResult>>;
}

export type ResearchProvider = WebSearchPort;
export type WebSearchEntry = ProviderEntry<WebSearchPort, 'search'>;
export type WebSearchRegistry = ProviderRegistry<WebSearchEntry>;
export type WebSearchOptions = Omit<SelectProviderOptions<WebSearchEntry>, 'request'>;

export function createWebSearchRegistry(
  { providers }: { providers: readonly ProviderDefinition<WebSearchEntry>[] },
  options: { defaultProviderId?: string } = {},
): WebSearchRegistry {
  const contract = webSearchContract;
  return createProviderRegistry<WebSearchEntry>({ contract }, {
    ...options, seed: providers, validate: providerEntryValidator({ contract, port: webSearchPort }),
  });
}

/** An unknown pin is unsupported. Only an unusable default can yield to another provider. */
export async function selectWebSearchProvider(
  { registry, request }: { registry: WebSearchRegistry; request: ResearchSearchRequest },
  options: WebSearchOptions = {},
): Promise<ProviderResult<RegisteredProvider<WebSearchEntry>>> {
  const selected = await selectProvider(registry, { ...options, request });
  if (selected.status === 'rejected' && selected.error.code === 'not_found') {
    return providerRejected({ code: 'unsupported', message: 'The requested search provider is not registered.' });
  }
  return selected;
}
