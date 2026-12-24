import type { ConfiguredModelProvider, ModelCatalogSnapshot, ModelDiscoveryContext, ModelDiscoveryDeps, ModelProbeResult, RuntimeModelOption } from '@jini-ai/core/contracts/agents';


type ConfigProbeInput = { context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal: AbortSignal };
export type VerifiedModelSettings = Pick<ModelCatalogSnapshot, 'configuredProviders' | 'configuredDefaultModel'>;

export interface AgentDiscoveryConfiguration {
  fallbackModels: () => readonly RuntimeModelOption[];
  parse?: (input: { stdout: string }) => RuntimeModelOption[] | null;
  args?: readonly string[];
  /** Plain listing for CLI versions that reject the metadata listing. */
  fallbackArgs?: readonly string[];
  configuredSettings?: (input: ConfigProbeInput) => Promise<VerifiedModelSettings | undefined>;
  configuredProviders?: (input: ConfigProbeInput) => Promise<readonly ConfiguredModelProvider[] | undefined>;
  /** Set when the listing names exactly the providers the CLI can use, as `provider/model` IDs. */
  listingNamesProviders?: boolean;
  /** Listing budget requested by the definition, bounded by the outer discovery timeout. */
  timeoutMs?: number;
}
/** Host composition selects native probes or substitutes another discovery mechanism. */
export interface ModelDiscoveryProbes {
  catalog(required: { agentId: string; context: ModelDiscoveryContext; configuration: AgentDiscoveryConfiguration; deps: ModelDiscoveryDeps; signal: AbortSignal }, optional?: Record<string, never>): Promise<ModelProbeResult>;
  cliCache(required: { agentId: string; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal: AbortSignal }, optional?: Record<string, never>): Promise<ModelProbeResult>;
  timeoutMs(required: { agentId: string }, optional?: Record<string, never>): number;
}
