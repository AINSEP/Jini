/**
 * @file The ONE writer of every search index (lot S3).
 *
 * Event path: a host domain event only NAMES a document; the indexer re-`load`s it from its source
 * and writes the current truth (a document or a versioned tombstone) to every current target of the
 * site — the active one and, during a rebuild or provider switch, the building one. Background path:
 * `reconcile` settles indeterminate writes and retries failed ones (bounded), `backfill` scans every
 * source into the building target behind a resumable watermark and flips it active with a CAS.
 *
 * Bookkeeping lives in the host's {@link SearchIndexStatePort}; the indexer is its only writer.
 * Errors from host ports propagate so the caller's outbox/job retries; providers never throw by
 * contract, and a provider that throws anyway is treated as an indeterminate (`unknown`) outcome.
 */
import { type ProviderRegistry } from '@jini-ai/core/provider-registry';
import type { SearchProvider, SearchProviderContext } from '@jini-ai/core/contracts/site/search';
import { type SearchIndexer } from './api.js';
import { type SearchDocumentSource, type SearchIndexStatePort, type SearchSourceEvent, type SearchTarget, type SearchTargetPort } from './ports.js';
import { createProviderContextResolver, createIndexerWriteToTarget, createIndexerCurrentTargets } from './indexer-write.js';
import { createIndexerReconcile } from './indexer-reconcile.js';
import { createIndexerDropRetired, createIndexerBackfill, createIndexerStartRebuild } from './indexer-backfill.js';

export interface SearchIndexerRequired {
  readonly sources: readonly SearchDocumentSource[];
  readonly registry: ProviderRegistry<SearchProvider>;
  readonly targets: SearchTargetPort;
  readonly state: SearchIndexStatePort;
  resolveSiteId(required: { readonly workspaceId: string }): Promise<string | null>;
  contextFor(required: { readonly target: SearchTarget; readonly workspaceId: string }): Promise<SearchProviderContext | null>;
  now(): number;
}

interface SearchIndexerOptional {
  /** Write attempts per key and revision before `reconcile` stops retrying a `failed` row. */
  readonly maxAttempts?: number;
  /** Records requested per `scan` page during backfill. */
  readonly scanPageSize?: number;
}
/**
 * Build the single-writer indexer.
 * @param required - Sources, provider registry and the host's target/state/site/context ports.
 * @param optional.maxAttempts - Retry bound for failed rows (default 5).
 * @param optional.scanPageSize - Backfill page size (default 100).
 * @returns The {@link SearchIndexer} the composition root wires to its bus and background job.
 * @complexity handleEvent O(targets · state lookups); reconcile O(limit) per target; backfill
 *   scans at most pageBudget pages of scanPageSize records.
 */
export function createSearchIndexer(required: SearchIndexerRequired, optional: SearchIndexerOptional = {}): SearchIndexer {
  const { sources, registry, targets, state, now } = required;
  const { maxAttempts = 5, scanPageSize = 100 } = optional;
  const resolve = createProviderContextResolver({ registry, contextFor: input => required.contextFor(input) });
  const writeToTarget = createIndexerWriteToTarget({ resolve, state, now });
  const currentTargets = createIndexerCurrentTargets({ targets });
  const dropRetired = createIndexerDropRetired({ targets, state, resolve });

  return {
    eventNames: [...new Set(sources.flatMap(source => source.events))],

    handleEvent: createIndexerHandleEvent({ required, sources, writeToTarget, currentTargets }),

    reconcile: createIndexerReconcile({ state, now, sources, resolve, writeToTarget, currentTargets, dropRetired, maxAttempts }),

    backfill: createIndexerBackfill({ targets, sources, state, resolve, dropRetired, writeToTarget, scanPageSize }),

    startRebuild: createIndexerStartRebuild({ targets }),
  };
}

function createIndexerHandleEvent({ required, sources, writeToTarget, currentTargets }: {
  required: SearchIndexerRequired;
  sources: SearchIndexerRequired['sources'];
  writeToTarget: ReturnType<typeof createIndexerWriteToTarget>;
  currentTargets: ReturnType<typeof createIndexerCurrentTargets>;
}): SearchIndexer['handleEvent'] {
  return async ({ event }: { event: SearchSourceEvent }) => {
    const named = sources.flatMap(source => {
      if (!source.events.includes(event.name)) return [];
      const documentId = source.documentIdOf({ event });
      return documentId === null ? [] : [{ source, documentId }];
    });
    if (named.length === 0) return;
    const siteId = await required.resolveSiteId({ workspaceId: event.workspaceId });
    if (siteId === null) return;
    // Active AND building: that plus the backfill's watermark scan is the catch-up guarantee —
    // a document changed mid-rebuild is either scanned later or written here, never missed.
    const list = await currentTargets(siteId);
    if (list.length === 0) return;
    const occurredAtMs = Date.parse(event.occurredAt);
    for (const { source, documentId } of named) {
      const record = await source.load({ siteId, workspaceId: event.workspaceId, documentId, occurredAtMs });
      for (const target of list) await writeToTarget({ target, workspaceId: event.workspaceId, records: [record], retry: false });
    }
  };
}

