import { catalogProvenance } from '@jini-ai/core/tool-search-ranker';
import { toolDiscoveryMetadata, toolRegistryRevision } from '@jini-ai/core';
import { nowIso } from '@jini-ai/core/primitives';
import type { CatalogBuilderArgs, CatalogStoreFactory, ToolCatalogEntry, ToolCatalogQuery, ToolDescriptor } from './ports.js';
import { DEFAULT_TOOL_SEARCH_LIMIT, discoveryInputSignature, inputSignature, toolSearchHitText } from '@jini-ai/core/tool-call-text';

type SearchNameIndex = Map<string, ToolCatalogEntry[]>;
type StoreHits = ReturnType<ReturnType<CatalogStoreFactory['create']>['search']>;

function indexSearchNames({ index, names = [], entry }: {
  index: SearchNameIndex; names: readonly string[] | undefined; entry: ToolCatalogEntry;
}): void {
  for (const name of names) {
    const key = name.trim().toLowerCase();
    if (!key) continue;
    const matches = index.get(key) ?? [];
    matches.push(entry);
    index.set(key, matches);
  }
}

/** Whole names are lookup keys, not prose. Recognize hyphenated names inside phrases without
 * letting a fragment like "list" match a named skill like "flash-list". */
function includeNamedHits({ query, limit, ranked, index }: {
  query: string; limit: number; ranked: StoreHits; index: SearchNameIndex;
}): StoreHits {
  if (index.size === 0) return ranked;
  const normalized = query.trim().toLowerCase();
  const mentions = (normalized.match(/[\p{L}\p{N}_-]+/gu) ?? []).filter(word => word.includes('-'));
  const named = new Map<string, StoreHits[number]>([normalized, ...mentions].flatMap(name =>
    (index.get(name) ?? []).map(entry => [entry.id, { ...entry, score: 1 }] as const)));
  if (named.size === 0) return ranked;
  const remaining = ranked.filter(hit => {
    if (!named.has(hit.id)) return true;
    named.set(hit.id, { ...hit, score: Math.max(1, hit.score) });
    return false;
  });
  return [...named.values(), ...remaining].slice(0, limit);
}

/** Keep aliases live for exact describe and invocation while sharing one search result. */
export function toolSearchAliasTargets(descriptors: readonly ToolDescriptor[]): ReadonlyMap<string, string> {
  const targets = descriptors.filter(({ metadata }) => metadata?.search?.aliases?.length);
  const canonicalIds = new Set(targets.map(({ id }) => id));
  const ids = new Set(descriptors.map(({ id }) => id));
  const pairs = targets.flatMap(({ id, metadata }) => (metadata?.search?.aliases ?? [])
    // Only fold aliases that exist in this caller's snapshot and cannot themselves redirect.
    .filter(alias => ids.has(alias) && !canonicalIds.has(alias)).map(alias => [alias, id] as const));
  return new Map(pairs);
}

function collapseSearchAliases(hits: StoreHits, aliases: ReadonlyMap<string, string>, limit: number): StoreHits {
  const unique = new Map<string, StoreHits[number]>();
  for (const hit of hits) {
    const id = aliases.get(hit.id) ?? hit.id;
    // Ranked hits arrive in order, so the first matching action carries the best score.
    if (!unique.has(id)) unique.set(id, { ...hit, id });
  }
  return [...unique.values()].slice(0, limit);
}

/** Live overview, preserving registration order; vocabulary and source policy are host-owned. */
export function listToolCatalogEntries(
  required: Pick<CatalogBuilderArgs, 'source' | 'enricher' | 'classifier'>, _optional: Record<string, never> = {},
): ToolCatalogEntry[] {
  const descriptors = required.source.list();
  const aliases = toolSearchAliasTargets(descriptors);
  return descriptors.filter(({ id }) => !aliases.has(id)).map(descriptor => ({
    id: descriptor.id,
    ...sourceFields(required, descriptor),
    description: required.enricher.authoredDescription({ description: descriptor.description ?? '' }),
  }));
}

function sourceFields({ classifier }: Pick<CatalogBuilderArgs, 'classifier'>, descriptor: ToolDescriptor) {
  const source = classifier.classify({ id: descriptor.id });
  const provenance = catalogProvenance(source, descriptor.metadata);
  // A legacy first-party label must not contradict trusted external federation metadata.
  return { source: source === 'first-party' && provenance.provenance === 'external-mcp' ? 'external-mcp' : source, ...provenance };
}

function indexedCopy({ descriptor, enricher, includeSearchKeywords, includeDoc2query }: {
  descriptor: ToolDescriptor;
  enricher: CatalogBuilderArgs['enricher'];
  includeSearchKeywords: boolean;
  includeDoc2query: boolean;
}): { description: string; keywords?: string } {
  const { id, description = '', metadata, keywords } = descriptor;
  // The host can disable all enrichment, even when the descriptor declares vocabulary.
  if (!includeSearchKeywords) return { description };
  const input = { id, ...(metadata === undefined ? {} : { metadata }) };
  // The ranker skips structured sections, so put vocabulary in its own field for those rows.
  // Plain rows use the same field, so every description is indexed alike.
  // Passing empty copy asks the enricher for search vocabulary without an authored prefix.
  const vocabulary = enricher.indexedDescription({ ...input, description: '' }, { includeDoc2query });
  const indexedKeywords = [keywords, vocabulary].filter(Boolean).join(' ');
  return indexedKeywords ? { description, keywords: indexedKeywords } : { description };
}

function indexedPhrases(descriptor: ToolDescriptor, enabled: boolean): { searchPhrases?: readonly string[] } {
  const searchPhrases = descriptor.metadata?.search?.queries;
  return enabled && searchPhrases !== undefined ? { searchPhrases } : {};
}

function authoredVocabulary({ keywords, usageNotes }: Pick<ToolDescriptor, 'keywords' | 'usageNotes'>) {
  return {
    ...(keywords === undefined ? {} : { keywords }),
    ...(usageNotes === undefined ? {} : { usageNotes }),
  };
}

/** Disposable discovery snapshot; no SQLite construction or provider import in this builder.
 * Descriptor, enrichment, source-classification and backend construction are host ports; this
 * assembly does not import the storage catalog or a concrete ranking provider. Search defaults
 * to five hits while ranking belongs to the backend. Authored descriptions stay in the snapshot,
 * so keyword-only indexed text never leaks as a human description, including empty authored text.
 * Duplicate IDs reject before backend allocation and invalid limits before backend queries.
 * Input-schema references are immutable by host/backend agreement. Enrichment marker/dictionaries
 * and source naming policy belong to the host; no product policy is selected here.
 * The host owns backend disposal after rebinding; scalar HTTP route adapters can translate to
 * query.search({ query }, { limit }) and query.describe({ id }) at their own boundary. */
export function buildToolCatalogQuery(
  required: CatalogBuilderArgs,
  optional: { includeSearchKeywords?: boolean; includeDoc2query?: boolean } = {},
): ToolCatalogQuery {
  const { includeSearchKeywords = true, includeDoc2query = true } = optional;
  const descriptors = [...required.source.list()];
  if (new Set(descriptors.map(descriptor => descriptor.id)).size !== descriptors.length) {
    throw Object.assign(new Error('catalog tool IDs must be unique'), {
      code: 'TOOL_CATALOG_DUPLICATE_ID' as const,
    });
  }
  const aliases = toolSearchAliasTargets(descriptors);
  const authored = new Map<string, { description: string; purpose: string | null } & ReturnType<typeof authoredVocabulary>>();
  const names: SearchNameIndex = new Map();
  // Hits carry a compact signature, never the schema (PROP §6.1): every hit's first call needs the
  // required names and types, while full schemas on every hit doubled each search's output.
  const signatures = new Map(descriptors.map(descriptor => [descriptor.id, inputSignature({ inputSchema: descriptor.inputSchema })]));
  const effects = new Map(descriptors.map(descriptor => [descriptor.id, toolDiscoveryMetadata({ descriptor })]));
  const entries = descriptors.map(descriptor => {
    const description = descriptor.description ?? '';
    const authoredDescription = required.enricher.authoredDescription({ description });
    authored.set(descriptor.id, { description: authoredDescription, purpose: descriptor.purpose ?? null, ...authoredVocabulary(descriptor) });
    const entry = {
      id: descriptor.id,
      ...(descriptor.purpose === undefined ? {} : { purpose: descriptor.purpose }),
      ...(descriptor.usageNotes === undefined ? {} : { usageNotes: descriptor.usageNotes }),
      ...sourceFields(required, descriptor),
      ...indexedCopy({ descriptor, enricher: required.enricher, includeSearchKeywords, includeDoc2query }),
      ...indexedPhrases(descriptor, includeSearchKeywords && includeDoc2query),
      ...(descriptor.inputSchema === undefined ? {} : { inputSchema: descriptor.inputSchema }),
    };
    // Named hits bypass the backing store, so give them only public catalog fields.
    const { keywords: _keywords, usageNotes: _notes, searchPhrases: _phrases, ...namedEntry } = entry;
    indexSearchNames({ index: names, names: descriptor.metadata?.search?.names, entry: namedEntry });
    return entry;
  });
  const store = required.storeFactory.create({ entries, builtAtIso: nowIso({ clock: required.clock }) });
  const descriptionFor = (entry: ToolCatalogEntry): string => authored.get(entry.id)?.description
    ?? required.enricher.authoredDescription({ description: entry.description });
  return {
    search({ query }, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}) {
      // Validate at the query boundary so storage backends receive the same valid limits.
      if (!Number.isSafeInteger(limit) || limit < 0) {
        throw Object.assign(new RangeError('catalog limit must be a nonnegative integer'), {
          code: 'TOOL_CATALOG_INVALID_LIMIT' as const,
        });
      }
      // Each alias can take up one extra position before folding into the canonical tool.
      const fetchLimit = Math.min(Number.MAX_SAFE_INTEGER, limit + aliases.size);
      const ranked = store.search({ query }, { limit: fetchLimit });
      const packed = includeNamedHits({ query, limit: fetchLimit, ranked, index: names });
      return collapseSearchAliases(packed, aliases, limit).map(({ inputSchema: _schema, inputSignature: _inputSignature, signature: _signature, purpose: _purpose, ...hit }) => {
        const signature = signatures.get(hit.id);
        const copy = authored.get(hit.id);
        return { ...hit, ...effects.get(hit.id), inputSignature: signature ?? discoveryInputSignature({ inputSchema: undefined }),
          ...(signature === undefined ? {} : { signature }), description: copy ? toolSearchHitText(copy) : descriptionFor(hit) };
      });
    },
    describe({ id }) {
      const entry = store.describe({ id });
      // The store can return search-only vocabulary alongside its authored fields.
      if (entry === null) return null;
      const { keywords: _keywords, usageNotes: _notes, searchPhrases: _phrases, ...visible } = entry;
      const copy = authored.get(id);
      // Backends can return enriched vocabulary or omit it. Publish the registration's own copy.
      return { ...visible, ...effects.get(id), ...authoredVocabulary(copy ?? {}), description: descriptionFor(entry) };
    },
  };
}

export interface RefreshingToolCatalogQuery<S extends { readonly query: ToolCatalogQuery }> extends ToolCatalogQuery {
  /** The snapshot current requests must use, reseeded first if either revision changed.
   * Hosts that answer from more than `query` (a namespace overview built from the same entries)
   * read it here so both halves come from one seed and cannot disagree. */
  current(): S;
}

/** Revocable host scopes advance a registry revision (`@jini-ai/core`'s `toolRegistryRevision`);
 * every read compares it and the optional host revision, then reseeds if either changed.
 * The host's seed decides what a reseed reuses: reseeding the SAME backend connection keeps one
 * snapshot owner and avoids leaking a replacement connection per revision. A static registry
 * without a revision stays a plain snapshot unless the host supplies a changing revision.
 * The host callback should be cheap and return a stable value until its seed inputs change.
 * @complexity O(1) per request when both revisions are unchanged; one `seed()` when either moves. */
export function createRefreshingToolCatalogQuery<S extends { readonly query: ToolCatalogQuery }>(
  required: { seed: () => S } & (
    | { registry: object; revision?: () => string | number | undefined }
    | { getRevision: () => string | number | undefined }
  ),
  _optional: Record<string, never> = {},
): RefreshingToolCatalogQuery<S> {
  // A host aggregating several registries owns the revision of the composite view.
  const readRegistryRevision = 'getRevision' in required
    ? required.getRevision
    : () => toolRegistryRevision({ registry: required.registry });
  const readHostRevision = 'registry' in required ? required.revision : undefined;
  // Capture before seeding so a revision advanced during seed is checked on the next request.
  let revision = readRegistryRevision();
  let hostRevision = readHostRevision?.();
  let snapshot = required.seed();
  const current = (): S => {
    const next = readRegistryRevision();
    const nextHost = readHostRevision?.();
    // Sample before seeding and publish revisions only after success so a failed seed is retried.
    if (next !== revision || !Object.is(nextHost, hostRevision)) {
      snapshot = required.seed();
      revision = next;
      hostRevision = nextHost;
    }
    return snapshot;
  };
  return {
    current,
    search: (query, optional) => current().query.search(query, optional),
    describe: query => current().query.describe(query),
  };
}
