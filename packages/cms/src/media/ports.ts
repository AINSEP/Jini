/**
 * @file Port contracts for the `media` library.
 *
 * Ports declared here (port/adapter rule-of-two — each has a real second adapter in
 * this build):
 *  - `MediaRepoPort` / `AssetBlobRepoPort` / `AssetRenditionRepoPort` — in-memory
 *    now; a SQLite adapter is a host concern (composition roots bind their own
 *    concrete class against this port, the same disclosed precedent several
 *    other domains follow for their own repo ports).
 *  - `BlobStorePort` — content-addressed byte storage. Adapters: local
 *    filesystem (`blob-store.fs.ts`, real for this build) + in-memory test
 *    double (`blob-store.memory.ts`).
 *
 * `BlobStorePort`'s surface is deliberately narrower than the full
 * design: no `capabilities()`/`createPresignedUpload()` (the presign surface is
 * explicitly deferred by this task's scope). It extends the original minimal
 * 3 (`put`/`get`/`exists`) with `remove()`. That addition is
 * necessary to implement `purgeMedia`'s explicitly-requested "best-effort blob
 * unlink" (see `media-service.ts`) — without a way to delete bytes, purge could
 * only ever delete rows, never reclaim storage. This is disclosed here, not
 * silently smuggled in: it is still far short of the real journaled
 * GC protocol (no epochs, no `BEGIN IMMEDIATE`, no crash-safety guarantee).
 * `putIfAbsent` adds atomic create-only writes; optional `sizeOf` reports original bytes
 * without reading payloads (successful filesystem sizes are cached by content-addressed key).
 *
 * Interfaces only — no feature logic.
 */
import type { ListPage } from "@jini-ai/core/list-page";
import type { UUID } from "@jini-ai/core/primitives";
import type { AssetBlobRecord, AssetRenditionRecord, BlobGcJournalEntry, MediaRecord } from "./types.js";
import type { TransformDefinitionRecord } from "./transform-types.js";

export interface MediaRepoPort {
  findById(required: { workspaceId: UUID; id: UUID }): Promise<MediaRecord | null>;
  /** Second lookup key (2026-09-07) — `MediaRecord.slug`'s own doc has the full identity-model
   *  rationale. Mirrors `AssetBlobRepoPort.findByHash`'s shape: one indexed field, one row or `null`. */
  findBySlug(required: { workspaceId: UUID; slug: string }): Promise<MediaRecord | null>;
  list(required: { workspaceId: UUID }): Promise<MediaRecord[]>;
  /** Every row, active or trashed, whose source bytes are `sha256`. Optional: without it the blob GC
   *  reads {@link listPage} when present, otherwise {@link list}. */
  listBySha256?(required: { workspaceId: UUID; sha256: string }): Promise<MediaRecord[]>;
  /** One page of the workspace's rows, for a store that caps {@link list}. */
  listPage?(required: { workspaceId: UUID }, optional?: { cursor?: string | null }): Promise<ListPage<MediaRecord>>;
  /** Folder-enabled hosts must reject unavailable or cross-scope folder IDs atomically with save. */
  save(record: MediaRecord): Promise<void>;
  /** Hard delete — called by `purgeMedia` after the trash guard passes, and by
   *  `rollbackUploadedMedia` as an unconditional compensating rollback for a failed upload. */
  remove(required: { workspaceId: UUID; id: UUID }): Promise<void>;
}

export interface AssetBlobRepoPort {
  findByHash(required: { workspaceId: UUID; sha256: string }): Promise<AssetBlobRecord | null>;
  /** All blob rows in a workspace — used by `blob-gc.ts`'s batch cycle to find tombstoned candidates. */
  list(required: { workspaceId: UUID }, optional?: { sha256s?: readonly string[] }): Promise<AssetBlobRecord[]>;
  /** Preserve documentOwned once true, including saves from stale lifecycle snapshots. */
  save(record: AssetBlobRecord): Promise<void>;
  remove(required: { workspaceId: UUID; sha256: string }): Promise<void>;
}

/**
 * `blob_gc_journal` repo ( two-phase protocol). See
 * {@link BlobGcJournalEntry} for what a row represents.
 * See docs/decisions/DR-004-journaled-blob-gc.md.
 */
export interface BlobGcJournalRepoPort {
  save(entry: BlobGcJournalEntry): Promise<void>;
  list(required: { workspaceId: UUID }): Promise<BlobGcJournalEntry[]>;
  remove(required: { workspaceId: UUID; id: UUID }): Promise<void>;
}

export interface AssetRenditionRepoPort {
  listByAsset(required: { workspaceId: UUID; assetId: UUID }): Promise<AssetRenditionRecord[]>;
  /**
   * Exact lookup by the frozen public URL contract's key:
   * `(assetId, transformName, version)` only — `slug`/`ext` are cosmetic and
   * never participate in any lookup.
   */
  findOne(required: {
    workspaceId: UUID;
    assetId: UUID;
    transformName: string;
    version: number;
  }): Promise<AssetRenditionRecord | null>;
  save(record: AssetRenditionRecord): Promise<void>;
  removeByAsset(required: { workspaceId: UUID; assetId: UUID }): Promise<void>;
}

/**
 * `transform_registry` repo. Append-only: `insert` must never
 * update or remove an existing `(workspaceId, name, version)` row — see
 * `InMemoryTransformDefinitionRepo` for the enforced version of that
 * contract.
 */
export interface TransformDefinitionRepoPort {
  /** All versions ever registered for `name` (any order — callers reduce for "latest"). */
  listByName(required: { workspaceId: UUID; name: string }): Promise<TransformDefinitionRecord[]>;
  findByNameVersion(required: {
    workspaceId: UUID;
    name: string;
    version: number;
  }): Promise<TransformDefinitionRecord | null>;
  /** Append-only insert. Implementations must reject a duplicate `(workspaceId, name, version)`. */
  insert(record: TransformDefinitionRecord): Promise<void>;
}

/** Input to {@link BlobStorePort.put}. */
export interface PutBlobInput {
  workspaceId: UUID;
  sha256: string;
  bytes: Uint8Array;
}

/**
 * Content-addressed byte storage. Storage keys are
 * workspace-prefixed and sha256-sharded: `ws/{workspaceId}/blobs/{sha256[0..1]}/{sha256}`
 * (see `blob-key.ts`). No per-generation epoch in this build (that machinery
 * belongs to the deferred journaled-GC protocol — see `media-service.ts`).
 *
 * Media's content-addressed view over `@jini-ai/core/object-store`: hosts build it with
 * `blobStoreFromObjectStore({ store })` so the bytes go to any object-store provider.
 */
export interface BlobStorePort {
  resolveStagedWriter?(required: Record<string, never>, optional?: { signal?: AbortSignal }): Promise<
    ((required: { workspaceId: string; sha256: string; byteLength: number; openChunks: import("@jini-ai/core/contracts/site/cms-media").StagedMediaFile["openChunks"] }, optional?: { signal?: AbortSignal }) => Promise<{ storageKey: string }>) | undefined
  >;
  put(input: PutBlobInput): Promise<{ storageKey: string }>;
  /**
   * Create-only write: writes `input.bytes` under `computeBlobStorageKey(input)` iff no object
   * currently occupies that key, atomically with respect to any other concurrent writer targeting
   * the SAME key — no adapter may implement this as a separate `exists()` check followed by a
   * separate `put()`, since that pair is exactly the TOCTOU gap this method exists to close (a
   * second writer's object can land in the window between the two calls and get silently
   * clobbered by the first writer's `put()`).
   *
   * Safe to use as an unconditional substitute for "check, then put" specifically because this
   * store is content-addressed: `computeBlobStorageKey` derives the key from `sha256`, so two
   * writers who ever contend for the same key are — short of a sha256 collision — writing
   * identical bytes. Whichever writer's bytes end up stored, `get()` on that key is correct either
   * way; `putIfAbsent` only needs to guarantee the WRITE itself lands whole (no torn/interleaved
   * bytes from two concurrent writers touching the same key at once), not that any particular
   * writer's copy of the bytes wins.
   *
   * @returns `written: true` when this call created the object; `written: false` when the key was
   *   already occupied. An occupied key is left untouched, except that an adapter may replace a file
   *   whose size differs when `bytes` hash to `sha256` (an incomplete earlier write).
   */
  putIfAbsent(input: PutBlobInput): Promise<{ storageKey: string; written: boolean }>;
  get(input: { storageKey: string }): Promise<Uint8Array>;
  /**
   * Original byte count without reading the payload; null only when the key is absent.
   * Other storage failures reject. Optional for older/custom adapters; consumers must report
   * unknown size when unavailable, never download an entire blob just to count bytes.
   */
  sizeOf?(required: { storageKey: string }, optional?: Record<string, never>): Promise<number | null>;
  exists(input: { storageKey: string }): Promise<boolean>;
  /** Idempotent — removing an already-absent key is not an error. */
  remove(input: { storageKey: string }): Promise<void>;
}

/** Host-owned current content references. A failed lookup must reject the purge. */
export interface MediaReferenceCheckPort {
  findReferences(required: { workspaceId: UUID; media: MediaRecord }, optional?: Record<string, never>): Promise<readonly string[]>;
}
