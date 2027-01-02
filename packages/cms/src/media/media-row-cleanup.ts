import type { BlobJournalIdentity, BlobPurgeReason } from "@jini-ai/core/contracts/blob-gc";
import type { Clock, UUID } from "@jini-ai/core/primitives";
import { planRenditionJournal } from "./blob-gc-journal.js";
import { withSha256Lock } from "./blob-gc-lock.js";
import { tombstoneBlobIfUnreferenced, type BlobReferenceProbes } from "./blob-gc.js";
import type { AssetBlobRepoPort, AssetRenditionRepoPort, MediaRepoPort } from "./ports.js";

/** Deps shared by both callers of {@link removeMediaRowsAndTombstoneBlob} — the subset of
 *  `PurgeMediaDeps` that cleanup actually needs (no `blobStore`: neither caller deletes bytes
 *  directly, only tombstones the row via `tombstoneBlobIfUnreferenced`). */
export interface MediaRowCleanupDeps {
  /** Override only when the active host transaction already serializes byte ownership changes. */
  tombstoneLock?: typeof withSha256Lock;
  /** Persist exact rendition identities before their rows disappear. Bound to the same transaction. */
  cleanupJournal?: (required: MediaCleanupJournalInput) => Promise<void>;
  /** Hosts with durable repositories bind their shared transaction; nested calls join outer purge. */
  cleanupTransaction?: (required: { work: () => Promise<void> }) => Promise<void>;
  mediaRepo: MediaRepoPort;
  blobRepo: AssetBlobRepoPort;
  renditionRepo: AssetRenditionRepoPort;
  /** Required — timestamps the blob-GC tombstone pass triggered after the media row is removed
   * (`tombstoneBlobIfUnreferenced`, `blob-gc.ts`). The host supplies its own clock port. */
  clock: Clock;
  /** Keeps a file the host still uses elsewhere from being tombstoned. */
  referenceProbes?: BlobReferenceProbes | undefined;
}

/** What a purge or upload rollback journals before removing rows (J1c provenance contract). */
export interface MediaCleanupJournalInput {
  workspaceId: UUID;
  mediaId: UUID;
  /** The SOURCE media digest (the original's bytes). Never a rendition's digest. */
  sha256: string;
  /** Every distinct rendition-row key, including the original passthrough (pre-J1c shape, kept for
   *  existing bindings). Not provenance: journal `renditions` for unlink eligibility. */
  storageKeys: readonly string[];
  /** Present only when the caller stated it; absent entries are keep/report. */
  reason?: BlobPurgeReason;
  /** Derived keys only, each with its own byte digest, deduplicated against the original's key. */
  renditions: readonly BlobJournalIdentity[];
  /** Derived keys with no or conflicting recorded digest: report them, never journal them eligible. */
  unverifiedRenditionKeys: readonly string[];
}

/** Journals the asset's current rendition set; the original's key comes from its own blob row. */
async function journalRenditions(
  deps: MediaRowCleanupDeps,
  cleanupJournal: NonNullable<MediaRowCleanupDeps["cleanupJournal"]>,
  input: { workspaceId: UUID; id: UUID; sha256: string; reason?: BlobPurgeReason },
): Promise<void> {
  const renditions = await deps.renditionRepo.listByAsset({ workspaceId: input.workspaceId, assetId: input.id });
  const originalBlob = await deps.blobRepo.findByHash({ workspaceId: input.workspaceId, sha256: input.sha256 });
  const passthrough = renditions.find(row => row.transformName === "original")?.storageKey;
  const originalKey = originalBlob?.storageKey ?? passthrough ?? "";
  const reason = input.reason === undefined ? {} : { reason: input.reason };
  const plan = planRenditionJournal({ workspaceId: input.workspaceId, original: { storageKey: originalKey }, renditions, ...reason });
  await cleanupJournal({ workspaceId: input.workspaceId, mediaId: input.id, sha256: input.sha256,
    storageKeys: [...new Set(renditions.map(row => row.storageKey))], ...reason,
    renditions: plan.renditions, unverifiedRenditionKeys: plan.unverifiedKeys });
}

/**
 * Shared row/blob cleanup: journals exact rendition keys before removing their rows, then tombstones its blob
 * if-and-only-if no other active media row in the workspace still references the same sha256 (the
 * same predicate {@link tombstoneBlobIfUnreferenced} always applies). Used by both `purgeMedia`
 * (after its trash guard passes) and `rollbackUploadedMedia` (an unconditional internal
 * compensating rollback) — the same three-step deletion, triggered from two different callers.
 *
 * @complexity O(n) in the workspace's media row count, inherited from the tombstone-pass's
 * `isBlobUnreferenced` scan.
 */
export async function removeMediaRowsAndTombstoneBlob(
  deps: MediaRowCleanupDeps,
  input: { workspaceId: UUID; id: UUID; sha256: string; reason?: BlobPurgeReason }
): Promise<void> {
  const work = async () => {
    if (deps.cleanupJournal) await journalRenditions(deps, deps.cleanupJournal, input);
    await deps.renditionRepo.removeByAsset({ workspaceId: input.workspaceId, assetId: input.id });
    await deps.mediaRepo.remove({ workspaceId: input.workspaceId, id: input.id });

    await tombstoneBlobIfUnreferenced({
      deps: { mediaRepo: deps.mediaRepo, blobRepo: deps.blobRepo, clock: deps.clock, withHashLock: deps.tombstoneLock ?? withSha256Lock,
        referenceProbes: deps.referenceProbes },
      input: { workspaceId: input.workspaceId, sha256: input.sha256 },
    });
  };
  if (deps.cleanupTransaction) await deps.cleanupTransaction({ work });
  else await work();
}

/**
 * Runs the last write of an upload and, if it fails, undoes the media row saved before it, so a
 * refused upload never leaves an active library item without its file entry. The bytes are only
 * marked for the ordinary collection pass, and only when no other media or host reference uses them.
 *
 * Call it while holding {@link withSha256Lock} for `sha256`: the cleanup joins that section, because
 * the lock is not reentrant.
 *
 * @throws The original failure, or an `AggregateError` of both when the undo fails too.
 * @complexity O(1) on success; the cleanup's own cost on failure.
 */
export async function saveOrUndoUploadedMedia(
  { deps, media, save }: { deps: MediaRowCleanupDeps; media: { id: UUID; workspaceId: UUID; source: { sha256: string } }; save: () => Promise<void> },
  _optional: Record<string, never> = {},
): Promise<void> {
  try {
    await save();
  } catch (error) {
    try {
      await removeMediaRowsAndTombstoneBlob(
        { ...deps, tombstoneLock: ({ criticalSection }) => criticalSection() },
        { workspaceId: media.workspaceId, id: media.id, sha256: media.source.sha256, reason: "upload-rollback" },
      );
    } catch (undoError) {
      throw new AggregateError([error, undoError], "media upload failed, and its library item could not be removed", { cause: error });
    }
    throw error;
  }
}
