/**
 * Shapes shared by the tool-search benchmark. The benchmark is the neutral judge between search
 * engines, so an engine is only a function of the catalog: nothing here knows how any engine ranks.
 */

/** One tool as an agent would see it in a catalog snapshot, in registration order. */
export interface EvalTool {
  readonly id: string;
  readonly title?: string;
  readonly description: string;
  readonly keywords?: string;
  readonly usageNotes?: string;
  readonly inputSchema?: unknown;
}

export const QUERY_KINDS = ['ordinary', 'paraphrase', 'sibling', 'vendor', 'unsupported'] as const;
export type QueryKind = (typeof QUERY_KINDS)[number];

/**
 * One labeled request. `expected` empty means no tool fits (kind `unsupported`).
 * `acceptable` tools also count as a correct answer for top-1 and MRR, but Recall@5 is measured
 * against `expected` only. `siblings` are known confusable wrong tools (create vs pause of the same
 * object, or a vendor twin of a first-party tool); a top-1 hit on one is a wrong-sibling miss.
 */
export interface EvalQuery {
  readonly query: string;
  readonly expected: readonly string[];
  readonly acceptable?: readonly string[];
  readonly siblings?: readonly string[];
  readonly kind: QueryKind;
  readonly note?: string;
}

export interface EvalApp {
  readonly app: string;
  readonly tools: readonly EvalTool[];
  readonly queries: readonly EvalQuery[];
}

export interface EvalHit {
  readonly id: string;
  readonly score: number;
  readonly matchedTerms?: readonly string[];
}

export interface EvalIndex {
  search(query: string, limit: number): Promise<readonly EvalHit[]> | readonly EvalHit[];
}

/** The seam a search-engine port adapter plugs into: build an index once per catalog. */
export interface EvalEngine {
  readonly name: string;
  create(catalog: readonly EvalTool[]): Promise<EvalIndex> | EvalIndex;
}
