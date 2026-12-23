import type { ToolCatalogProvenance } from '@jini-ai/core/tool-search-ranker';

/** Searchable tool descriptors; no SQL, driver, or content-registry coupling. */
export interface ToolCatalogEntry extends ToolCatalogProvenance {
  readonly id: string;
  readonly description: string;
  readonly purpose?: string;
  /** Search vocabulary and notes are indexed separately, never returned in search hits. */
  readonly keywords?: string;
  readonly usageNotes?: string;
  readonly searchPhrases?: readonly string[];
  /** JSON-Schema-shaped, `unknown` for the same reason `@jini-ai/core`'s `ToolDescriptor.inputSchema` is — this table never parses or validates it. */
  readonly inputSchema?: unknown;
  /** `first-party | plugin | unverified` — carried into what a model sees, per `PROP` §7.1. Every entry seeded from an in-tree `ToolRegistry` today is `first-party`. */
  readonly source: string;
}

export interface ToolCatalogSearchHit extends ToolCatalogProvenance {
  readonly id: string;
  readonly description: string;
  readonly source: string;
  readonly score: number;
  readonly inputSignature: string;
}
