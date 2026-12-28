/**
 * @file Domain types + typed errors for the `media` library.
 *
 * Purpose:
 * `MediaRecord` is the editorial half of a media asset; `AssetBlobRecord` and
 * `AssetRenditionRecord` are the two core-owned operational sidecars the
 * original design specifies.
 *
 * SCOPE NOTE (disclosed, not a silent deviation): the original design describes media as a
 * seeded `entries` content-type entry — editorial fields live under
 * `bodyJson.$.source`/`fields.ext.media.*` on a generic entry row, with
 * revisions/taxonomy/`entry_refs` for free. That generic `entries` model does
 * not exist as running code in the host that first built this yet (it is
 * accepted design only; `post` itself is still a bespoke first-class table,
 * not a generic entry). `MediaRecord` below is therefore built the same way a
 * bespoke `post`-style record is built: a bespoke record with its editorial
 * fields inlined directly. When a generic entries system ships, `media`
 * should migrate onto it the same way `post` eventually will — this file is
 * not a competing permanent design, it is that pattern applied to media.
 *
 * The two sidecars (`AssetBlobRecord`, `AssetRenditionRecord`) ARE built as
 * the original design describes — they were always meant to be core-owned tables
 * independent of the entries model, so no scope adjustment was needed there.
 */
import type { ISODateTime, UUID } from "@jini-ai/core/primitives";
import { StorageFullError } from "@jini-ai/core/primitives/errors";
import { MEDIA_UPLOAD_TOO_LARGE, type VideoCodec, type MediaSource as CoreMediaSource, type MediaRecord as CoreMediaRecord } from "@jini-ai/core/contracts/site/cms-media";

export type { MediaStatus, MediaKind, MediaProvenance, MediaFocalPoint } from "@jini-ai/core/contracts/site/cms-media";

/** CMS adds a confirmed codec hint without changing Core's write-once source binding. */
export interface MediaSource extends CoreMediaSource {
  /** Confirmed codec of these bytes from a host probe; absent when unknown or not a video. */
  videoCodec?: VideoCodec | undefined;
}

/** Shared stored fields stay in Core; CMS adds codec and optional WebVTT captions references. */
export interface MediaRecord extends CoreMediaRecord {
  source: MediaSource;
  /** One host-owned folder membership. Absent and null are root for legacy rows. */
  folderId?: string | null;
  /** Sibling WebVTT asset; public rendering still requires a same-origin `.vtt` URL. */
  captions?: MediaCaptionsTrack | null | undefined;
}

/** A video/audio asset's captions reference (G7-9): which sibling WebVTT asset, and its language. */
export interface MediaCaptionsTrack {
  /** Id of the `.vtt` media asset holding the cues; the host resolves it to its public URL. */
  assetId: UUID;
  /** BCP 47 language tag of the cues (`en`, `pt-BR`). */
  srclang: string;
  /** Human label for the player's captions menu; `null`/absent lets the browser choose. */
  label?: string | null | undefined;
}

/**
 * Blob-GC lifecycle status ( two-phase journaled protocol,
 * implemented in `blob-gc.ts`). `active` — has at least one live reference as
 * of the last check (or has never been checked). `tombstoned` — the
 * tombstone-pass found it unreferenced and is waiting out `gc_grace` before
 * the delete-pass may remove the row; a dedup upload observing `tombstoned`
 * resurrects it back to `active` in the same locked section instead of
 * writing a duplicate blob.
 * See docs/decisions/DR-004-journaled-blob-gc.md.
 */
export type AssetBlobStatus = "active" | "tombstoned";

/**
 * `asset_blobs` sidecar: physical bytes metadata. Identity is
 * `(workspaceId, sha256)` — dedup is per-workspace, no cross-tenant byte
 * sharing.
 */
export interface AssetBlobRecord {
  id: UUID;
  workspaceId: UUID;
  sha256: string;
  storageKey: string;
  /** Required attribution (machine writes still stamp a principal). */
  createdByPrincipal: string;
  createdAt: ISODateTime;
  /** See {@link AssetBlobStatus}. Always `"active"` for a freshly written blob. */
  status: AssetBlobStatus;
  /** Set only while `status === "tombstoned"`; cleared (undefined) on resurrect. */
  tombstonedAt?: ISODateTime | undefined;
  /** Sticky private/document ownership until blob GC: purge deletes editorial rows before deleting bytes.
   * Absent/false means no recorded document owner; saves must never clear a true value. */
  documentOwned?: boolean | undefined;
}

/**
 * `blob_gc_journal` sidecar ( two-phase protocol,
 * `blob-gc.ts`): written by the delete-pass in the same locked step as the
 * `asset_blobs` row deletion, drained by the unlink-pass. This is what makes
 * the unlink crash-safe/retriable instead of "delete row, hope the unlink
 * happens" — a journal entry surviving between the two passes is the seam a
 * crash-recovery sweep would resume from. (This build's journal is an
 * in-memory table like every other `media` repo in this pass — it does not
 * survive a process restart; see `repo.memory.ts` file header for the
 * standing disclosed precedent.)
 * See docs/decisions/DR-004-journaled-blob-gc.md.
 */
export interface BlobGcJournalEntry {
  id: UUID;
  workspaceId: UUID;
  sha256: string;
  storageKey: string;
  journaledAt: ISODateTime;
}

/**
 * `asset_renditions` sidecar: derived variants. This build has no
 * real transform pipeline (deferred — see `media-service.ts` file header); the
 * only rendition ever created is the trivial "original" passthrough written by
 * `uploadMedia`.
 */
export interface AssetRenditionRecord {
  id: UUID;
  workspaceId: UUID;
  assetId: UUID;
  transformName: string;
  version: number;
  storageKey: string;
  /** Digest of THIS row's bytes (a derived rendition's own output hash; the source's for the
   *  original passthrough). Absent on legacy rows: their keys are journaled as unverified, keep/report. */
  sha256?: string | undefined;
  createdAt: ISODateTime;
}

export class MediaNotFoundError extends Error {
  constructor({ message }: { message: string }, optionalArgs: ErrorOptions = {}) {
    super(message, optionalArgs);
  }
}
export class MediaValidationError extends Error {
  constructor({ message }: { message: string }, optionalArgs: ErrorOptions = {}) {
    super(message, optionalArgs);
  }
}
/** One file over its upload byte limit, raised from the actual byte checks. Stays a
 *  {@link MediaValidationError} so every existing boundary keeps its status and plain message; the
 *  measured size and applied limit ride along for a typed wire refusal. */
export class MediaUploadSizeError extends MediaValidationError {
  static readonly code = MEDIA_UPLOAD_TOO_LARGE;
  readonly fileBytes: number;
  readonly limitBytes: number;
  constructor({ message, fileBytes, limitBytes }: { message: string; fileBytes: number; limitBytes: number }, optionalArgs: ErrorOptions = {}) {
    super({ message }, optionalArgs);
    this.fileBytes = fileBytes;
    this.limitBytes = limitBytes;
  }
}
/** The media store ran out of disk space or quota. The message carries only sizes, never a path,
 *  so routes may show it as it is. */
export class MediaDiskSpaceError extends StorageFullError {
  static readonly code = "MEDIA_STORAGE_FULL";
  override readonly code = MediaDiskSpaceError.code;
  constructor({ neededBytes }: { neededBytes: number }, options: ErrorOptions & { freeBytes?: number | undefined } = {}) {
    const needed = `needs ${Math.ceil(neededBytes / 1_048_576)} MB`;
    const free = options.freeBytes === undefined ? "" : `, ${Math.floor(options.freeBytes / 1_048_576)} MB free`;
    super({ freeBytes: options.freeBytes, requiredBytes: neededBytes }, {
      message: `The server ran out of disk space while saving this file (${needed}${free}). Free space or grow the disk.`,
      cause: options.cause,
    });
    this.name = "MediaDiskSpaceError";
  }
}
export class MediaConflictError extends Error {
  constructor({ message }: { message: string }, optionalArgs: ErrorOptions = {}) {
    super(message, optionalArgs);
  }
}

/** A caller-observed version no longer matches. Kept distinct from storage/slug conflicts so a
 * tool can safely explain this refusal without exposing arbitrary repository error messages. */
export class MediaVersionConflictError extends MediaConflictError {
  readonly currentVersion: number | null;

  constructor({ id }: { id: UUID }, optionalArgs: ErrorOptions & { currentVersion?: number | null } = {}) {
    super({ message: `Media '${id}' changed after you read it; inspect the current image and metadata before deciding whether to retry. Nothing from this update was saved.` }, optionalArgs);
    this.currentVersion = optionalArgs.currentVersion ?? null;
  }
}

/**
 * The write-once source guard rejected an attempt to change an
 * already-set `source.sha256` ("settable-once-from-absent").
 */
export class MediaSourceImmutableError extends MediaValidationError {
  constructor({ message }: { message: string }, optionalArgs: ErrorOptions = {}) {
    super({ message }, optionalArgs);
  }
}

/**
 * The 409-style purge rejection (deletion ladder, mirrors
 * `MenuLocationBoundError`). `referencing` is a human-readable stand-in list —
 * see `media-service.ts` file header for the disclosed simplification (no real
 * `entry_refs` where-used index exists yet).
 */
export class MediaStillReferencedError extends MediaConflictError {
  readonly referencing: readonly string[];

  constructor(requiredArgs: { message: string; referencing: readonly string[] }, optionalArgs: Record<string, never> = {}) {
    const { message, referencing } = requiredArgs;
    super({ message: message });
    this.referencing = referencing;
  }
}
