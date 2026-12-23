import type { ToolCatalogProvenance } from '@jini-ai/core/tool-search-ranker';
import type { Clock } from '@jini-ai/core/primitives';
import type { AgentToolSideEffect, ToolMetadata } from '@jini-ai/core';
/** Structural contracts only: callers choose their registry and search backend. */
export interface ToolDescriptor {
  readonly metadata?: ToolMetadata;
  readonly readOnly?: boolean;
  readonly sideEffects?: AgentToolSideEffect;
  readonly id: string;
  readonly purpose?: string;
  readonly description?: string | undefined;
  readonly keywords?: string;
  readonly usageNotes?: string;
  readonly inputSchema?: unknown;
}
export interface ToolDescriptorSource { list(): readonly ToolDescriptor[] }
export interface ToolCatalogEntry extends ToolCatalogProvenance {
  readonly readOnly?: boolean;
  readonly sideEffects?: AgentToolSideEffect | 'unknown';
  readonly id: string;
  readonly source: string;
  readonly description: string;
  readonly keywords?: string;
  readonly usageNotes?: string;
  readonly searchPhrases?: readonly string[];
  readonly purpose?: string;
  readonly inputSchema?: unknown;
}
export interface ToolCatalogHit extends Omit<ToolCatalogEntry, 'inputSchema' | 'purpose' | 'usageNotes' | 'keywords' | 'searchPhrases'> {
  readonly score: number;
  /** Bounded one-line argument signature; describe_tool has the schema. */
  readonly inputSignature: string;
  /** Compatibility alias for an authored signature. */
  readonly signature?: string;
}
export interface ToolCatalogQuery {
  search(required: { query: string }, optional?: { limit?: number }): ToolCatalogHit[];
  describe(required: { id: string }): ToolCatalogEntry | null;
}
/** A ranking backend is not itself the builder's public discovery projection. */
type CatalogStoreRow = ToolCatalogEntry;
interface CatalogStore {
  search(required: { query: string }, optional?: { limit?: number }): (Omit<ToolCatalogHit, 'inputSignature'> & {
    readonly inputSignature?: string;
    readonly inputSchema?: unknown;
    readonly purpose?: string;
  })[];
  describe(required: { id: string }): CatalogStoreRow | null;
}
export interface CatalogStoreFactory {
  /** Owns backend resources. The host disposes them separately when a snapshot is retired. */
  create(required: { entries: readonly CatalogStoreRow[]; builtAtIso: string }): CatalogStore;
}
export interface SearchEnricher {
  indexedDescription(required: { id: string; description: string; metadata?: ToolMetadata }, optional: { includeDoc2query: boolean }): string;
  authoredDescription(required: { description: string }): string;
}
export interface SourceClassifier { classify(required: { id: string }): string }

export interface CatalogBuilderArgs {
  source: ToolDescriptorSource;
  storeFactory: CatalogStoreFactory;
  enricher: SearchEnricher;
  classifier: SourceClassifier;
  clock: Clock;
}
