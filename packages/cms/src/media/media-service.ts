import { trimChars, trimCharsEnd } from "@jini-ai/core/primitives";
import type { BlobJournalEligibility, BlobJournalIdentity, BlobPurgeReason } from "@jini-ai/core/contracts/blob-gc";
import { planRenditionJournal } from "./blob-gc-journal.js";
import { describeUploadOverLimit } from "@jini-ai/core/text";
import type { StagedMediaFile } from "@jini-ai/core/contracts/site/cms-media";
import { resolveUploadCap } from "./upload-cap.js";
import { validateDocumentIngress, MAX_DOCUMENT_BYTES, type DocumentArchiveReaderPort } from "./document-ingress.js";
import { documentContentType } from "./document-types.js";
import { safeMediaProvenance } from './provenance.js';
import { parseOptionalMediaVersion, MEDIA_MAX_DESCRIPTION_LENGTH } from "./metadata-fields.js";
import { captureUploadedImageDescription, type AutomaticImageDescriptionPort } from "./automatic-description.js";
import type { MediaUploadResult } from "@jini-ai/core/contracts/site/cms-media";
import { sanitizeSvg } from "./sanitize-svg.js";
import { sniffContentType } from "./content-type-sniffer.js";
import { isValidMediaSlugFormat } from "./slug.js";
export { isValidMediaSlugFormat } from "./slug.js";
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
/**
 * @file `media` write/read service — walking-skeleton build.
 *
 * Mirrors a `post`-style feature's shape: plain async functions taking
 * `{ deps, input }` (+ an optional second `options` object), typed domain
 * errors from `./types`.
 *
 * SCOPE — what this file deliberately does NOT build (disclosed, not silently
 * skipped; each deferred piece is named below):
 *
 *  1. **Blob GC** — now built for real (`blob-gc.ts`): a journaled,
 *     `withSha256Lock`-serialized tombstone -> delete-pass -> unlink-pass
 *     protocol with `gc_grace` retention. `purgeMedia` below no longer
 *     deletes blob bytes itself — after removing the media row it only
 *     triggers the tombstone-pass (`tombstoneBlobIfUnreferenced`); actual
 *     byte removal is deferred to `runBlobGcDeletePass` +
 *     `runBlobGcUnlinkPass` (or the `runBlobGcCycle` convenience wrapper),
 *     which nothing schedules automatically yet (no scheduler exists — see
 *     `blob-gc.ts`'s file header). `uploadMedia`'s dedup check is likewise
 *     serialized per-sha256 and resurrects a tombstoned blob instead of
 *     writing a duplicate. See `blob-gc.ts` for what's still
 *     disclosed-stubbed within that protocol (`entry_refs`, retained
 *     snapshots, the monthly orphan sweep).
 *  2. **Named transform registry / real image processing** — the only
 *     rendition this build ever creates is a trivial "original" passthrough
 *     row that points at the source blob (created by `uploadMedia`). No
 *     `transform_registry` table, no eager/lazy generation, no
 *     `/m/{assetId}/{transformName}.v{version}/{slug}.{ext}` URL contract.
 *  3. **Origin-isolated serving** — a host may add an authenticated,
 *     workspace-scoped admin route that serves original bytes, with content
 *     type derived at serve time by `content-type-sniffer.ts` rather than
 *     trusted from upload-time labels or stored metadata —
 *     that route's own security model is a host concern. What is still NOT
 *     built, per the full design: a second, cookie-less media
 *     origin/process, and signed mint-URLs (a `media.download_original`
 *     permission would reserve that capability for a future route).
 *     `Content-Disposition` rules DO now exist, but only the one such a route
 *     needs (forcing `attachment` for HTML and sanitizing SVG before serving).
 *  4. **`MediaIngressPolicy`** — no SSRF guards, IP pinning, redirect
 *     handling, pixel-bomb caps, or magic-byte sniffing. Only a byte-size cap
 *     and an advisory `contentType` allowlist (see `DEFAULT_ALLOWED_MIME_TYPES`
 *     below), plus mandatory SVG sanitization before hashing/storage. Hosts still
 *     validate sniffed types independently of client declarations.
 *  5. **Where-used** — `purgeMedia` requires the host's current-reference checker. The host
 *     owns content formats and must include references not maintained in `entry_refs`.
 *  6. Virus scanning, remote-URL upload, video pipeline, S3 adapter — all
 *     explicitly deferred by design.
 *
 * See `types.ts`'s file header for the other disclosed scope adjustment: the
 * bespoke `MediaRecord` table in place of a generic-entries model.
 */
import type { createHash as CreateHash } from "node:crypto";

import { assertEntityLive } from "../core/entity-liveness.js";
import type { Clock, IdGenerator, UUID } from "@jini-ai/core/primitives";
import {
  MediaConflictError,
  MediaVersionConflictError,
  MediaNotFoundError,
  MediaSourceImmutableError,
  MediaStillReferencedError,
  MediaUploadSizeError,
  MediaValidationError,
  type MediaRecord,
  type MediaKind,
  type MediaSource,
  type MediaStatus,
} from "./types.js";
import type { AssetBlobRepoPort, AssetRenditionRepoPort, BlobStorePort, MediaRepoPort, MediaReferenceCheckPort } from "./ports.js";
import { withSha256Lock } from "./blob-gc-lock.js";
import { tombstoneBlobIfUnreferenced } from "./blob-gc.js";
import { describeMediaHtmlAttributeError, parseMediaHtmlAttributes } from "./html-attributes.js";
import type { VersionedMediaRepoPort } from "./versioned-repo.js";
import type { VideoCodec, VideoCodecProbePort } from "@jini-ai/core/contracts/site/cms-media";
import { MEDIA_MAX_UPLOAD_BYTES } from "@jini-ai/core/contracts/site/media-upload-limits";

export {
  MediaConflictError,
  MediaNotFoundError,
  MediaSourceImmutableError,
  MediaStillReferencedError,
  MediaValidationError,
};

/** Default byte-size cap (this pass's stand-in for the real ingress policy's streaming cap). */
export const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MiB

/**
 * Advisory MIME allowlist. SVG is sanitized by sanitizeSvg before hashing and storage;
 * hosts serve its original without requesting raster transforms.
 *
 * `image/avif` (owner-directed, 2026-09-06): a fifth still-image type, on the
 * same footing as the four above — `content-type-sniffer.ts` identifies it by
 * ISO-BMFF brand and the installed `sharp`/libvips build decodes it, so it
 * flows through the ordinary transform/rendition pipeline and is re-encoded
 * like any other image. Adding it required a matching sniffer fix, not just
 * this line: AVIF shares MP4's `ftyp` container tag, so before that fix an
 * AVIF was sniffed as `video/mp4` and served as an unplayable video.
 *
 * `video/mp4`/`video/webm` (owner-directed, 2026-08-24): the two formats
 * `content-type-sniffer.ts` already recognizes by magic bytes. Unlike the four
 * image types above, an accepted video is never re-encoded — there is no
 * `TransformFormat` for video (`transform-types.ts`'s union is image-only), so
 * a video asset's public URL bypasses the transform/rendition pipeline
 * entirely and serves the original bytes as-is (host concern; see the host's
 * `routes/site/media-rendition.ts`). This widens the SAME advisory,
 * client-declared-string check item 4 above already discloses as untrusted —
 * no new ingress hardening was added for video.
 *
 * `video/quicktime`/`video/x-m4v` (owner 2026-10-31, the ".MOV gap"): accepted and stored as-is on
 * the same original-byte path as MP4/WebM, identified by their `ftyp` major brand. Converting them
 * to a more widely playable format is a separate job, not done here.
 *
 * Audio (owner-approved mediawidget, 2026-10-10/11) follows that same original-byte
 * lifecycle. Only formats recognized by the shared sniffer are allowed; no image
 * transform is requested for them.
 */
export const DEFAULT_ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
  "video/mp4",
  "video/quicktime",
  "video/x-m4v",
  "video/webm",
  "audio/wav",
  "audio/mpeg",
  "audio/flac",
  "audio/mp4",
  // G7-9: WebVTT captions, a sibling asset a video's `MediaRecord.captions` points at. Served inline
  // as `text/vtt` on the same original-byte path as audio/video.
  "text/vtt",
]);

/**
 * Enforces the "settable-once-from-absent" write-once rule for
 * `source.sha256`: absent -> set exactly once, then immutable.
 *
 * Not currently reachable through any exposed write path — `uploadMedia` only
 * ever calls it with `existing = undefined` (a brand-new row), and
 * `UpdateMediaMetadataInput` has no `sha256` field at all, so
 * `updateMediaMetadata` can't trigger the rejection branch even by accident.
 * Kept as an explicit, directly-testable invariant (see
 * `__tests__/media-service.test.ts`) rather than an implicit one enforced only
 * by "the type doesn't have the field". Ordinary imports use this strict guard;
 * explicit replacements use `replaceMediaFile` and its atomic replacement port instead,
 * because switching bytes also requires type/provenance stamping and rendition invalidation.
 *
 * @complexity O(1).
 * @overallScore 100
 */
export function resolveWriteOnceSource(
  required: { existing: MediaSource | undefined; requestedSha256: string },
  _optional: Record<string, never> = {}
): MediaSource {
  const { existing, requestedSha256 } = required;
  if (existing && existing.sha256 !== requestedSha256) {
    throw new MediaSourceImmutableError({ message: `source.sha256 is write-once: cannot change '${existing.sha256}' to '${requestedSha256}'` }
    );
  }
  return { sha256: requestedSha256 };
}

function deriveTitleFromFilename(filename: string): string {
  const base = filename.trim().replace(/\.[^./\\]+$/, "");
  return base.trim() || "Untitled";
}

/** Shared slug max-length rule (2026-09-07) — same bound as `post.ts`'s `MAX_SLUG_LENGTH`, reused
 *  rather than inventing a second number. `post.ts` only enforces this on its EXPLICIT/caller-
 *  supplied slug path (`resolveExplicitSlug`, reject-with-error); its own title-derived path is
 *  uncapped. Media applies the same bound to BOTH paths, but differently per path's nature: an
 *  explicit edit ({@link resolveSlugForUpdate}) rejects with an error, exactly like `post.ts`,
 *  because a human typed it and should see why it was refused; a derived slug
 *  ({@link deriveUniqueMediaSlug}) truncates instead of rejecting, because nothing is prompting a
 *  human for a shorter value — silently truncating an internally-derived value is the same
 *  "coerce, don't fail" convention `deriveTitleFromFilename`/`slugifyMediaTitle` already use. */
const MEDIA_MAX_SLUG_LENGTH = 120;

/** Truncates a slug candidate to `maxLength`, stripping a trailing dash the cut can introduce (so a
 *  truncation never leaves a slug ending mid-word with a dangling "-"). A no-op when `candidate` is
 *  already within bounds.
 *
 *  The cut can never leave an empty string, so there is no fallback here: every candidate
 *  {@link deriveUniqueMediaSlug} passes starts with an alphanumeric (`slugifyMediaTitle` trims
 *  leading dashes and an empty slug was already replaced by `"untitled"`), and `maxLength` is
 *  {@link MEDIA_MAX_SLUG_LENGTH} minus a `-N` suffix, which stays positive for any suffix below
 *  10^119 collisions. Keeping the first character therefore always keeps something legible. */
function capSlugCandidate(candidate: string, maxLength: number): string {
  if (candidate.length <= maxLength) return candidate;
  return trimCharsEnd({ text: candidate.slice(0, Math.max(maxLength, 0)), chars: "-" });
}

/** Turns free text into a slug candidate: lowercase, non-alphanumeric runs collapsed to one dash,
 *  leading/trailing dashes trimmed. Same algorithm as `post.ts`'s private `slugify` (duplicated, not
 *  imported — cross-repo: `post.ts` lives in the host, this file in `@jini-ai/cms`; this codebase's own
 *  precedent for a small hand-copied helper mirrored across a repo boundary is `DEFAULT_ALLOWED_MIME_TYPES`
 *  vs. the host's `FILE_HANDLER_ALLOWED_MIME_TYPES`/`IMPORTABLE_CONTENT_TYPES`). Never throws and never
 *  returns `undefined` — an all-punctuation input collapses to `""`, which every caller here treats
 *  as "derive nothing, fall back to a fixed default" rather than a malformed-input error. */
function slugifyMediaTitle(title: string): string {
  return trimChars({
    text: title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-"), chars: "-"
  });
}

/**
 * Derives a unique-per-workspace slug from `title`, suffixing `-2`, `-3`, … on collision — the
 * identical loop shape `post.ts`'s `createPost` uses for its own derived-slug path. Shared by
 * {@link uploadMedia} (derive-on-create) and the backfill a host runs once for pre-existing rows
 * with no slug yet (see the host's `development/scripts/backfill-media-slugs.ts`).
 *
 * `base` falls back to `"untitled"` when `title` slugifies to the empty string (all-punctuation or
 * non-Latin titles that `slugifyMediaTitle` strips to nothing) — `uploadMedia`'s own title is never
 * empty (`deriveTitleFromFilename` guarantees a non-empty string), but the backfill script
 * (`development/scripts/backfill-media-slugs.ts`, host-side) calls this against arbitrary pre-existing
 * titles, so this fallback is load-bearing there, not just a defensive floor. Note this is the SAME
 * fallback base every empty-slugifying title collapses onto, so two such titles in one workspace
 * collide on `"untitled"` and are disambiguated by the ordinary suffix loop below exactly like any
 * other collision — an empty derived slug is never inserted as a bare empty string (which a unique
 * index would treat as one specific value, not "no value," and a SECOND empty string would then
 * violate it outright rather than surfacing a friendly conflict).
 *
 * `base` (after the empty-string fallback) is also capped at {@link MEDIA_MAX_SLUG_LENGTH} via
 * {@link capSlugCandidate} before any suffix is considered — a long machine-generated title must not
 * produce an equally long slug. When a collision forces a suffix, the BASE (never the suffix itself)
 * is re-truncated just enough to keep the whole `base-suffix` candidate within the cap, so every
 * candidate this loop ever checks already obeys the length bound, not just the first one.
 *
 * @complexity O(n) repo round-trips in the worst case, where n is the number of prior collisions on
 * the same base slug — bounded in practice by how many same-titled uploads exist in one workspace.
 */
async function deriveUniqueMediaSlug(mediaRepo: MediaRepoPort, workspaceId: UUID, title: string): Promise<string> {
  const base = capSlugCandidate(slugifyMediaTitle(title) || "untitled", MEDIA_MAX_SLUG_LENGTH);
  let slug = base;
  let suffix = 1;
  while (await mediaRepo.findBySlug({ workspaceId, slug })) {
    suffix += 1;
    const suffixText = `-${suffix}`;
    const truncatedBase = capSlugCandidate(base, MEDIA_MAX_SLUG_LENGTH - suffixText.length);
    slug = `${truncatedBase}${suffixText}`;
  }
  return slug;
}

// ---------------------------------------------------------------------------
// uploadMedia
// ---------------------------------------------------------------------------

export interface UploadMediaInput {
  /** Keeps media validation/sniffing while denying anonymous asset and retained-blob access. */
  access?: "private";
  /** Safe per-item origin; omitted uploads are recorded as upload, legacy rows remain unknown. */
  provenance?: import('./types.js').MediaProvenance | undefined;
  kind?: MediaKind | undefined;
  workspaceId: UUID;
  bytes: Uint8Array;
  filename: string;
  contentType: string;
  alt?: string | undefined;
  caption?: string | undefined;
  credit?: string | undefined;
  /** Optional plain-language description (see `MediaRecord.description`). Omitted stores no key. */
  description?: string | undefined;
  /** Acting principal, stamped on each media row and on a newly created asset_blobs row. */
  createdByPrincipal: string;
}

export interface UploadMediaDeps {
  createHash: typeof CreateHash;
  clock: Clock;
  idGen: IdGenerator;
  mediaRepo: MediaRepoPort & Partial<Pick<VersionedMediaRepoPort, "saveIfVersion">>;
  blobRepo: AssetBlobRepoPort;
  renditionRepo: AssetRenditionRepoPort;
  blobStore: BlobStorePort;
  documentArchiveReader?: DocumentArchiveReaderPort | undefined;
  /** Host-selected vision adapter and policy; no provider or spending policy is chosen here. */
  imageDescription?: AutomaticImageDescriptionPort | undefined;
  /** Writer-side journal binding (J1a): bind it on durable hosts, inside the same transaction as the
   *  ownership row. Clears pending unlink eligibility for the key every claim takes. */
  journalEligibility?: BlobJournalEligibility | undefined;
}

export interface UploadMediaRequired {
  deps: UploadMediaDeps;
  input: UploadMediaInput;
}

export interface UploadMediaOptional {
  maxUploadBytes?: number | undefined;
  /** Cap for `video/*` files when it differs from `maxUploadBytes` (see `upload-cap.ts`). */
  maxVideoUploadBytes?: number | undefined;
  allowedMimeTypes?: ReadonlySet<string> | undefined;
  /** Host codec probe for admitted, byte-sniffed videos; omitted records no codec hint. */
  videoCodecProbe?: VideoCodecProbePort | undefined;
  /** Forwarded to the codec probe and post-commit description capture; the upload's multi-write
   * sequence itself keeps its existing cancellation behavior. */
  signal?: AbortSignal | undefined;
}

/**
 * Asks the host probe for the codec of admitted, byte-sniffed video bytes within the media upload
 * limit. Never throws: a missing probe, a rejection or an abort all leave the hint unknown, so the
 * accepted bytes and the upload's outcome never depend on probing.
 * @returns `{ videoCodec }` to spread into a media source, or `{}` when unknown.
 * @complexity O(1) here plus the probe's own bounded work.
 */
export async function probeVideoCodec(
  { bytes, contentType }: { bytes: Uint8Array; contentType: string },
  { videoCodecProbe, signal }: { videoCodecProbe?: VideoCodecProbePort | undefined; signal?: AbortSignal | undefined } = {},
): Promise<{ videoCodec?: VideoCodec }> {
  // Compatibility depends on the codec, not the filename or container.
  if (!videoCodecProbe || !contentType.startsWith("video/") || bytes.byteLength > MEDIA_MAX_UPLOAD_BYTES) return {};
  try {
    const videoCodec = await videoCodecProbe.probe({ bytes, contentType }, signal ? { signal } : {});
    return videoCodec ? { videoCodec } : {};
  } catch {
    return {}; // An unconfirmed codec is unknown; probing never refuses accepted bytes.
  }
}

/**
 * Validates, hashes, dedups by `(workspaceId, sha256)`, and writes a new media
 * asset. Ordering : bytes are written (or found already
 * present via dedup) BEFORE the media row is saved — a media row never exists
 * without corresponding bytes.
 *
 * Blob dedup is per-hash, not per-upload: uploading the same bytes twice
 * always creates two `MediaRecord`s (two distinct library entries, matching
 * common CMS behavior) but writes the blob bytes only once. The dedup
 * check-then-act sequence runs inside {@link withSha256Lock} (`blob-gc-lock.ts`)
 * so it can't interleave with a concurrent `blob-gc.ts` delete-pass on the
 * same sha256 (the "Serialization" invariant). If the existing blob row
 * is `tombstoned` (a pending GC candidate), this resurrects it back to
 * `active` in the same locked section instead of writing a duplicate blob —
 * the dedup rule's explicit resurrect case.
 *
 * @complexity O(1) — one hash, one blob lookup, at most one blob write, one
 * media write, one rendition write (the lock itself adds O(1) scheduling
 * overhead, not a scan) — plus {@link deriveUniqueMediaSlug}'s own O(n) in the number of prior
 * same-base-slug collisions (see that function's doc).
 * @overallScore 100
 * See docs/decisions/DR-004-journaled-blob-gc.md.
 */
/** Upload-time text fields are trimmed; omitted ones start empty. */
const uploadText = ({ alt, caption, credit, description }: Omit<UploadMediaInput, "bytes">) => ({
  alt: alt?.trim() ?? "", caption: caption?.trim() ?? "", credit: credit?.trim() ?? "",
  ...(description === undefined ? {} : { description: description.trim() }),
});

/**
 * Upper bound on `MediaRecord.description`, in characters after trimming. `caption`/`alt` carry no
 * bound, but a description is written by agents and scanned by every search, so it gets an explicit
 * one: a few detailed paragraphs fit, a pasted document does not. Exported so tool schemas can state
 * the same number.
 */
export { MEDIA_MAX_DESCRIPTION_LENGTH } from "./metadata-fields.js";

/** Rejects an over-long description before any write. `undefined` (omitted) always passes. */
function assertDescriptionWithinLimit(description: string | undefined): void {
  if (description !== undefined && description.trim().length > MEDIA_MAX_DESCRIPTION_LENGTH) {
    throw new MediaValidationError({ message: `description must be ${MEDIA_MAX_DESCRIPTION_LENGTH} characters or fewer (MEDIA_MAX_DESCRIPTION_LENGTH); shorten it and try again` });
  }
}

type UploadKind = "media" | "document";

function resolveUploadKind(input: UploadMediaRequired["input"]): UploadKind {
  const kind = input.kind ?? "media";
  if (kind !== "media" && kind !== "document") throw new MediaValidationError({ message: "invalid media kind" });
  return kind;
}

function assertWithinUploadCap(byteLength: number, maxUploadBytes: number): void {
  if (byteLength > maxUploadBytes) {
    // Plain words, naming both sizes (2026-11-24): the same sentence the Library screen and chat composer use.
    throw new MediaUploadSizeError({ message: describeUploadOverLimit({ fileBytes: byteLength, limitBytes: maxUploadBytes }), fileBytes: byteLength, limitBytes: maxUploadBytes });
  }
}

/** Applies the MIME, empty-file and size policy for this kind; returns the cap that applied. */
function assertUploadAdmissible({ input, kind, byteLength }: { input: Omit<UploadMediaInput, "bytes">; kind: UploadKind; byteLength: number }, optional: UploadMediaOptional): number {
  const maxUploadBytes = kind === "document" ? MAX_DOCUMENT_BYTES : resolveUploadCap({ contentType: input.contentType }, { maxUploadBytes: optional.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES, maxVideoUploadBytes: optional.maxVideoUploadBytes });
  const allowedMimeTypes = optional.allowedMimeTypes ?? DEFAULT_ALLOWED_MIME_TYPES;
  if (kind === "media" && !allowedMimeTypes.has(input.contentType)) {
    throw new MediaValidationError({ message: `content type '${input.contentType}' is not allowed for upload` });
  }
  if (byteLength === 0) {
    throw new MediaValidationError({ message: "uploaded file is empty" });
  }
  assertDescriptionWithinLimit(input.description);
  assertWithinUploadCap(byteLength, maxUploadBytes);
  return maxUploadBytes;
}

async function storedUploadBytes({ input, kind }: { input: UploadMediaRequired["input"]; kind: UploadKind }): Promise<Uint8Array> {
  // Inspect the bytes too: a mislabeled SVG must never bypass sanitization.
  const isSvg = kind === "media" && (input.contentType === "image/svg+xml" || sniffContentType({ bytes: input.bytes }) === "image/svg+xml");
  return isSvg ? await sanitizeSvg({ bytes: input.bytes }) : input.bytes;
}

/** Dedup check-then-act; must run inside the sha256 lock. Returns the blob's storage key. */
async function claimUploadBlob(
  { deps, input, kind, sha256, writeBlob, nowIso }: { deps: UploadMediaRequired["deps"]; input: Omit<UploadMediaInput, "bytes">; kind: UploadKind; sha256: string; writeBlob: () => Promise<{ storageKey: string }>; nowIso: string },
): Promise<string> {
  const privateUpload = kind === "document" || input.access === "private";
  const documentOwnership = privateUpload ? { documentOwned: true } : {};
  const existingBlob = await deps.blobRepo.findByHash({ workspaceId: input.workspaceId, sha256 });
  if (existingBlob) {
    if (existingBlob.status === "tombstoned" || (privateUpload && !existingBlob.documentOwned)) {
      // Record ownership before saving the editorial row: purge must never declassify bytes.
      // Resurrect: cancel the pending GC in the same locked section rather
      // than writing a duplicate blob ( dedup rule). See docs/decisions/DR-004-journaled-blob-gc.md.
      await deps.blobRepo.save({ ...existingBlob, status: "active", tombstonedAt: undefined, ...documentOwnership });
    }
    // A dedup hit or resurrection is a new owner too: bytes it holds must leave the journal (J1a).
    await deps.journalEligibility?.clearForKeys({ workspaceId: input.workspaceId, storageKeys: [existingBlob.storageKey] });
    return existingBlob.storageKey;
  }

  const written = await writeBlob();
  await deps.blobRepo.save({
    id: deps.idGen.newId(),
    workspaceId: input.workspaceId,
    sha256,
    storageKey: written.storageKey,
    ...documentOwnership,
    status: "active",
    createdByPrincipal: input.createdByPrincipal,
    createdAt: nowIso,
  });
  // Ownership is saved first, so a journal entry queued before this write cannot unlink the new bytes.
  await deps.journalEligibility?.clearForKeys({ workspaceId: input.workspaceId, storageKeys: [written.storageKey] });
  return written.storageKey;
}

function saveOriginalRendition(
  deps: UploadMediaRequired['deps'],
  { input, media, storageKey, nowIso }: { input: Omit<UploadMediaInput, "bytes">; media: MediaRecord; storageKey: string; nowIso: string },
) {
  return deps.renditionRepo.save({
    id: deps.idGen.newId(),
    workspaceId: input.workspaceId,
    assetId: media.id,
    transformName: "original",
    version: 1,
    storageKey,
    sha256: media.source.sha256,
    createdAt: nowIso,
  });
}

/** Fresh uploads always carry the principal supplied at ingress, including private documents. */
type UploadedMediaRecord = MediaRecord & { createdBy: string };

export async function uploadMedia(
  required: UploadMediaRequired,
  optional: UploadMediaOptional = {}
): Promise<MediaUploadResult<UploadedMediaRecord>> {
  const { deps, input } = required;
  const kind = resolveUploadKind(input);
  const provenance = safeMediaProvenance({ source: input.provenance });
  // Document policy is mandatory even if a host overrides the ordinary media MIME/size policy.
  if (kind === "document") await validateDocumentIngress({ filename: input.filename, bytes: input.bytes }, { archiveReader: deps.documentArchiveReader });
  const maxUploadBytes = assertUploadAdmissible({ input, kind, byteLength: input.bytes.byteLength }, optional);

  const bytes = await storedUploadBytes({ input, kind });
  assertWithinUploadCap(bytes.byteLength, maxUploadBytes);
  const sha256 = deps.createHash("sha256").update(bytes).digest("hex");
  const nowIso = kernelNowIso({ clock: deps.clock });

  const storageKey = await withSha256Lock({ key: sha256, criticalSection: () => claimUploadBlob({ deps, input, kind, sha256, nowIso,
    writeBlob: () => deps.blobStore.put({ workspaceId: input.workspaceId, sha256, bytes }),
  }) });

  const contentType = kind === 'document' ? documentContentType({ filename: input.filename }) : sniffContentType({ bytes });
  const codec = kind === 'media' ? await probeVideoCodec({ bytes, contentType }, optional) : {};
  const { media } = await commitUploadedMedia({ deps, input, kind, provenance, sha256, nowIso, storageKey, contentType, codec });
  // Capture follows successful storage: an unavailable describer must never make a saved upload
  // look failed and induce duplicate uploads. Its explicit outcome travels beside the record.
  return captureUploadedImageDescription({ deps, media, principalId: input.createdByPrincipal }, { signal: optional.signal });
}

export async function uploadStagedVideo({ deps, input }: {
  deps: UploadMediaDeps; input: Omit<UploadMediaInput, "bytes" | "kind"> & { staged: StagedMediaFile };
}, optional: UploadMediaOptional = {}): Promise<{ media: UploadedMediaRecord }> {
  const { staged } = input;
  if (!staged.contentType.startsWith("video/") || staged.contentType !== input.contentType) throw new MediaValidationError({ message: "staged import must contain a video" });
  if (!Number.isSafeInteger(staged.byteLength) || staged.byteLength < 1) throw new MediaValidationError({ message: "staged video length is invalid" });
  assertUploadAdmissible({ input, kind: "media", byteLength: staged.byteLength }, optional);
  const provenance = safeMediaProvenance({ source: input.provenance });
  const write = await deps.blobStore.resolveStagedWriter?.({}, optional.signal ? { signal: optional.signal } : {});
  if (!write) throw new MediaValidationError({ message: "Staged video storage is unavailable on this adapter." });
  optional.signal?.throwIfAborted();
  const sha256 = staged.sha256;
  const nowIso = kernelNowIso({ clock: deps.clock });
  return withSha256Lock({ key: sha256, criticalSection: async () => {
    optional.signal?.throwIfAborted();
    const storageKey = await claimUploadBlob({ deps, input, kind: "media", sha256, nowIso,
      writeBlob: () => write({ workspaceId: input.workspaceId, sha256, byteLength: staged.byteLength, openChunks: staged.openChunks }, optional.signal ? { signal: optional.signal } : {}),
    });
    return commitUploadedMedia({ deps, input, kind: "media", provenance, sha256, nowIso, storageKey, contentType: staged.contentType, codec: {} });
  } });
}

async function commitUploadedMedia({ deps, input, kind, provenance, sha256, nowIso, storageKey, contentType, codec }: {
  deps: UploadMediaDeps; input: Omit<UploadMediaInput, "bytes">; kind: UploadKind;
  provenance: ReturnType<typeof safeMediaProvenance>; sha256: string; nowIso: string; storageKey: string;
  contentType: string; codec: { videoCodec?: VideoCodec };
}, _optional: Record<string, never> = {}): Promise<{ media: UploadedMediaRecord }> {
  const title = deriveTitleFromFilename(input.filename);
  const slug = await deriveUniqueMediaSlug(deps.mediaRepo, input.workspaceId, title);

  const media: UploadedMediaRecord = {
    kind,
    originalFilename: input.filename.replace(/^.*[\\/]/, ''),
    id: deps.idGen.newId(),
    workspaceId: input.workspaceId,
    createdBy: input.createdByPrincipal,
    title,
    slug,
    ...uploadText(input),
    source: {
      ...resolveWriteOnceSource({ existing: undefined, requestedSha256: sha256 }),
      ...(input.access === "private" ? { private: true as const } : {}),
      contentType, provenance, ...codec,
    },
    status: "active",
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
    // No sizing UI on upload yet (only the edit panel got one — see `UpdateMediaMetadataInput`
    // below) — every freshly uploaded asset starts with no override, set via a follow-up PATCH.
    width: null,
    height: null,
    cssClass: null,
    htmlAttributes: null,
    // Same shape the repository reads back (`null` = no captions); omitting it made a fresh upload differ from the stored row.
    captions: null,
  };
  await deps.mediaRepo.save(media);

  await saveOriginalRendition(deps, { input, media, storageKey, nowIso });

  return { media };
}

// ---------------------------------------------------------------------------
// listMedia / getMediaById
// ---------------------------------------------------------------------------

export interface ListMediaRequired {
  deps: { mediaRepo: MediaRepoPort };
  input: { workspaceId: UUID; kind?: MediaKind | undefined };
}

/**
 * Lists one kind in a workspace (media by default; all statuses — active + trashed; admin sees
 * everything, mirrors an admin post listing). Purged assets are absent by
 * construction (`purgeMedia` removes the row), not filtered here.
 *
 * @complexity O(1) repo call; the returned array is bounded by the
 * workspace's media row count (repo-dependent — no pagination cap added in
 * this pass, acceptable at walking-skeleton scale).
 * @overallScore 100
 */
export async function listMedia(
  required: ListMediaRequired,
  _optional: Record<string, never> = {}
): Promise<{ media: MediaRecord[] }> {
  const media = await required.deps.mediaRepo.list({ workspaceId: required.input.workspaceId });
  return { media: media.filter(row => (row.kind === "document" || row.source.private !== true) && (row.kind ?? "media") === (required.input.kind ?? "media")) };
}

export interface GetMediaByIdRequired {
  deps: { mediaRepo: MediaRepoPort };
  input: { workspaceId: UUID; id: UUID };
}

/**
 * Fetches one media asset by id, scoped to its workspace.
 *
 * @complexity O(1).
 * @overallScore 100
 */
export async function getMediaById(
  required: GetMediaByIdRequired,
  _optional: Record<string, never> = {}
): Promise<{ media: MediaRecord }> {
  const { workspaceId, id } = required.input;
  const media = await required.deps.mediaRepo.findById({ workspaceId, id });
  if (!media) throw new MediaNotFoundError({ message: `media '${id}' was not found` });
  return { media };
}

export interface FindMediaByIdOrSlugRequired {
  deps: { mediaRepo: MediaRepoPort };
  input: { workspaceId: UUID; idOrSlug: string };
}

/**
 * Resolves a media asset by either its id or its slug — ID FIRST, slug second. The slug is the
 * handle a human typed into an embed marker or a hand-authored `<img>`/`<video>` tag; the id is the
 * opaque UUID every existing reference already uses, and every URL a host's renderer emits.
 *
 * THE ORDER IS A SECURITY PROPERTY, not a preference (2026-09-07). This resolved slug-first, on the
 * documented assumption that "an id never collides with a slug in practice since slugs pass through
 * {@link isValidMediaSlugFormat}". That assumption was false: a lowercase UUID matched the old slug
 * pattern `[a-z0-9-]+` exactly, so setting asset B's slug to asset A's id made every `/m/{A.id}/…`
 * URL — the ones a renderer emitted for A, already live in published pages — resolve to B instead.
 * An id is minted by the system and is never a value a human chooses, so it must always win; the
 * write path additionally refuses UUID-shaped slugs now (see
 * {@link MEDIA_SLUG_UUID_SHAPE_PATTERN}), but ordering is what protects rows written before that
 * rule existed. Id-first costs nothing on the slug path: a real slug simply misses the id lookup and
 * falls through.
 *
 * Never throws (unlike {@link getMediaById}): every call site that needs this (an embed resolver, a
 * public rendition route) already has its own -style non-throwing-miss contract, so this
 * returns `null` on failure and lets the caller apply its own not-found handling rather than forcing
 * one shape on every caller.
 *
 * @complexity O(1) — at most two indexed repo lookups, short-circuited on the first hit.
 * See docs/decisions/DR-004-journaled-blob-gc.md.
 */
export async function findMediaByIdOrSlug(
  required: FindMediaByIdOrSlugRequired,
  _optional: Record<string, never> = {}
): Promise<MediaRecord | null> {
  const { deps, input } = required;
  const byId = await deps.mediaRepo.findById({ workspaceId: input.workspaceId, id: input.idOrSlug });
  if (byId) return byId;
  return deps.mediaRepo.findBySlug({ workspaceId: input.workspaceId, slug: input.idOrSlug });
}

// ---------------------------------------------------------------------------
// updateMediaMetadata
// ---------------------------------------------------------------------------

export interface UpdateMediaMetadataInput {
  workspaceId: UUID;
  id: UUID;
  /** Version the caller inspected. A mismatch refuses the entire patch, including a CAS race;
   * omitted retains the existing server-side read/merge/retry behavior. */
  expectedVersion?: number | undefined;
  title?: string | undefined;
  alt?: string | undefined;
  caption?: string | undefined;
  credit?: string | undefined;
  /** Same contract as `caption`: omitted leaves it unchanged, a string that trims to empty clears it.
   *  At most {@link MEDIA_MAX_DESCRIPTION_LENGTH} characters after trimming. */
  description?: string | undefined;
  /**
   * Quick-and-dirty sizing override fields (see `MediaRecord.width`/`height`/`cssClass` doc).
   * `undefined` (the key omitted, or explicitly `undefined`) leaves the stored value unchanged —
   * same optional-field/partial-patch contract every other field on this input already has.
   * `null` explicitly CLEARS a previously-set override back to "not set". A provided number must be
   * a positive integer (rejected with `MediaValidationError` otherwise) — this is public HTML output
   * sizing, not a field worth silently coercing.
   */
  width?: number | null | undefined;
  height?: number | null | undefined;
  /** Same undefined/null/value contract as `width`/`height` above. A non-empty string is trimmed;
   *  a string that trims to empty is stored as `null` (equivalent to clearing it), matching the
   *  "empty means unset" convention `title`/`alt`/etc. already follow via `.trim()`. */
  cssClass?: string | null | undefined;
  /**
   * Explicit slug edit (2026-09-07). `undefined` (key omitted) leaves the stored slug unchanged —
   * in particular, changing `title` on the SAME call never touches `slug`; they are independent
   * fields by design (see `MediaRecord.slug`'s doc). Unlike `title`/`cssClass`, `slug` has no
   * "empty means unset" fallback: a media asset's slug is never null once assigned, so a caller
   * cannot clear it back to absent, only replace it with a different valid slug.
   */
  slug?: string | undefined;
  /**
   * Same undefined/null/value contract as `cssClass` above (2026-09-07). A provided non-empty string
   * is validated against `html-attributes.ts`'s allowlist BEFORE it is trimmed and stored — an `on*`
   * handler, a `javascript:` value, or any disallowed name throws `MediaValidationError` naming the
   * exact rejected attribute, and NOTHING is written (this field included) when that happens. A
   * string that validates but trims to empty is stored as `null`, matching `cssClass`'s identical
   * "empty means unset" convention.
   */
  htmlAttributes?: string | null | undefined;
}

export interface UpdateMediaMetadataDeps {
  clock: Clock;
  /** `saveIfVersion` makes the edit a compare-and-set on the version it read. */
  mediaRepo: MediaRepoPort & Pick<VersionedMediaRepoPort, "saveIfVersion">;
}

export interface UpdateMediaMetadataRequired {
  deps: UpdateMediaMetadataDeps;
  input: UpdateMediaMetadataInput;
}

/**
 * Updates editorial-only fields (title/alt/caption/credit/description/slug/width/height/cssClass).
 * `source.sha256` is write-once — this function's input type has no `sha256` field,
 * so there is no code path here that can touch it (see `resolveWriteOnceSource`
 * doc for the directly-tested invariant this relies on).
 *
 * `slug` (2026-09-07) is validated and uniqueness-checked by {@link resolveSlugForUpdate} when
 * provided; every other field keeps its pre-existing undefined-means-unchanged contract.
 *
 * @complexity O(1) plus {@link resolveSlugForUpdate}'s own O(1) when `input.slug` is provided.
 * @overallScore 100
 */
/** Validates a `width`/`height` override: must be a positive integer. `null` (explicit clear) and
 *  `undefined` (leave unchanged) both bypass this — only a real provided number is checked. */
function assertPositiveIntegerOrThrow(value: number, field: "width" | "height"): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new MediaValidationError({ message: `media.${field} must be a positive integer, got ${value}` });
  }
}

/**
 * Validates and normalizes an explicit `slug` edit, then enforces per-workspace uniqueness against
 * every OTHER row — an app-level courtesy check, not the enforcement itself (see `MediaRecord.slug`'s
 * doc): the host's DB unique index is what actually prevents two rows from landing on the same slug
 * under a concurrent write; this check only exists so a normal, non-racing caller sees a clear
 * `MediaConflictError` naming the conflict instead of a raw constraint-violation message surfacing
 * from whatever the host's repo adapter throws. Mirrors `post.ts`'s `assertSlugAvailableForUpdate`
 * (same "claiming your own current slug is not a conflict" rule).
 *
 * @complexity O(1) — one format check, one uniqueness lookup.
 */
async function resolveSlugForUpdate(mediaRepo: MediaRepoPort, workspaceId: UUID, id: UUID, rawSlug: string): Promise<string> {
  const slug = rawSlug.trim().toLowerCase();
  if (!slug || !isValidMediaSlugFormat({ slug: slug })) {
    throw new MediaValidationError({ message: "slug must use lowercase letters, numbers, and dashes, and must not be shaped like a UUID" }
    );
  }
  // Same bound and rejection style as `post.ts`'s `resolveExplicitSlug` — a human typed this value,
  // so it is refused with a clear reason rather than silently truncated (unlike the derived-on-
  // upload path, see `MEDIA_MAX_SLUG_LENGTH`'s doc).
  if (slug.length > MEDIA_MAX_SLUG_LENGTH) {
    throw new MediaValidationError({ message: `slug must be ${MEDIA_MAX_SLUG_LENGTH} characters or fewer` });
  }
  const duplicate = await mediaRepo.findBySlug({ workspaceId, slug });
  if (duplicate && duplicate.id !== id) {
    throw new MediaConflictError({ message: `slug '${slug}' is already used by media '${duplicate.id}'` });
  }
  return slug;
}

/**
 * Validates an explicit `htmlAttributes` edit against `html-attributes.ts`'s allowlist — a stored-
 * XSS boundary, not a syntax convenience (see `MediaRecord.htmlAttributes`'s own doc). Throws
 * `MediaValidationError` naming the exact rejected attribute the moment `parseMediaHtmlAttributes`
 * reports one; the caller (`updateMediaMetadata`) must never reach its own `save()` call when this
 * throws, so an invalid value is never partially or fully persisted. A value that validates but
 * trims to empty stores as `null`, matching `cssClass`'s identical "empty means unset" convention.
 *
 * @complexity O(n) in the input string's length (one `parseMediaHtmlAttributes` pass).
 */
function resolveHtmlAttributesForUpdate(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (trimmed === "") return null;
  const parsed = parseMediaHtmlAttributes({ text: trimmed });
  if (parsed.error) {
    throw new MediaValidationError({ message: `media.htmlAttributes: ${describeMediaHtmlAttributeError(parsed.error)}` });
  }
  return trimmed;
}

function assertDocumentTitle(existing: MediaRecord, title: string | undefined): void {
  if (existing.kind !== "document" || title === undefined) return;
  if (!title.trim() || title.trim().length > 240 || /[\\/\u0000-\u001f\u007f]/u.test(title)) {
    throw new MediaValidationError({ message: "document title must be a non-empty display stem of at most 240 characters" });
  }
}

const trimmedEdit = (value: string | undefined, current: string): string => (value !== undefined ? value.trim() : current);
/** `undefined` keeps the stored value; `null` is a real edit that clears it. */
const editedOr = <T>(value: T | undefined, current: T): T => (value !== undefined ? value : current);

function resolveHtmlAttributesEdit(value: string | null | undefined, current: string | null): string | null {
  if (value === undefined) return current;
  return value === null ? null : resolveHtmlAttributesForUpdate(value);
}

function resolveCssClassEdit(value: string | null | undefined, current: string | null): string | null {
  if (value === undefined) return current;
  return value === null ? null : value.trim() || null;
}

/** Builds the edited record from already-validated edits. */
function applyMetadataEdits(
  { existing, input, slug, htmlAttributes, updatedAt }: { existing: MediaRecord; input: UpdateMediaMetadataRequired["input"]; slug: string; htmlAttributes: string | null; updatedAt: string },
): MediaRecord {
  return {
    ...existing,
    // `title` and `slug` are deliberately independent (see `MediaRecord.slug`'s doc): renaming the
    // title never recomputes `slug`, and editing `slug` never touches `title`.
    title: trimmedEdit(input.title, existing.title) || existing.title,
    slug,
    alt: trimmedEdit(input.alt, existing.alt),
    caption: trimmedEdit(input.caption, existing.caption),
    credit: trimmedEdit(input.credit, existing.credit),
    // Omitted leaves the key exactly as `...existing` carried it (possibly absent; see the field doc).
    ...(input.description === undefined ? {} : { description: input.description.trim() }),
    width: editedOr(input.width, existing.width),
    height: editedOr(input.height, existing.height),
    cssClass: resolveCssClassEdit(input.cssClass, existing.cssClass),
    htmlAttributes,
    updatedAt,
    version: existing.version + 1,
  };
}

/** Independent field validation is shared by unconditional and version-guarded edits. */
function assertMetadataEditsValid({ input }: { input: UpdateMediaMetadataInput }, _optional = {}): void {
  if (input.width !== undefined && input.width !== null) assertPositiveIntegerOrThrow(input.width, "width");
  if (input.height !== undefined && input.height !== null) assertPositiveIntegerOrThrow(input.height, "height");
  assertDescriptionWithinLimit(input.description);
}

/** Reads the asset, validates every edit against it and builds the next record (no write). */
async function buildMetadataEdit(required: UpdateMediaMetadataRequired): Promise<MediaRecord> {
  const { deps, input } = required;
  const existing = await deps.mediaRepo.findById({ workspaceId: input.workspaceId, id: input.id });
  if (!existing) throw new MediaNotFoundError({ message: `media '${input.id}' was not found` });
  assertEntityLive({ entityType: "media", entityId: input.id, state: existing.status === "trashed" ? "trashed" : "live" });
  if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
    throw new MediaVersionConflictError({ id: input.id });
  }
  assertDocumentTitle(existing, input.title);

  assertMetadataEditsValid({ input });
  const slug =
    input.slug !== undefined
      ? await resolveSlugForUpdate(deps.mediaRepo, input.workspaceId, input.id, input.slug)
      : existing.slug;
  // Validated BEFORE the record is built (same "fail before any write" discipline `assertPositive
  // IntegerOrThrow` above already follows) — an invalid value must never reach a write.
  const htmlAttributes = resolveHtmlAttributesEdit(input.htmlAttributes, existing.htmlAttributes);
  return applyMetadataEdits({ existing, input, slug, htmlAttributes, updatedAt: kernelNowIso({ clock: deps.clock }) });
}

/** Attempts before a still-racing edit gives up with `MediaConflictError`. */
const METADATA_EDIT_ATTEMPTS = 3;

/**
 * The write is a compare-and-set on the version it read (Q-TB01-21): an edit that landed between the
 * read and the write is never overwritten. On a miss this call re-reads and re-applies only its own
 * fields on top of the newer row, at most {@link METADATA_EDIT_ATTEMPTS} times.
 * With a caller's `expectedVersion`, neither a stale initial read nor a missed save is retried:
 * inspection happened against that exact version, so rebasing could overwrite a human description.
 */
export async function updateMediaMetadata(
  required: UpdateMediaMetadataRequired,
  _optional: Record<string, never> = {}
): Promise<{ media: MediaRecord }> {
  parseOptionalMediaVersion({ raw: required.input.expectedVersion });
  for (let attempt = 0; attempt < METADATA_EDIT_ATTEMPTS; attempt += 1) {
    const media = await buildMetadataEdit(required);
    const { applied } = await required.deps.mediaRepo.saveIfVersion({ record: media, ifVersion: media.version - 1 });
    if (applied) return { media };
    if (required.input.expectedVersion !== undefined) throw new MediaVersionConflictError({ id: required.input.id });
  }
  throw new MediaConflictError({ message: `media '${required.input.id}' kept changing; re-read it and retry` });
}

// ---------------------------------------------------------------------------
// trashMedia / purgeMedia (deletion ladder)
// ---------------------------------------------------------------------------

export interface TrashMediaDeps {
  clock: Clock;
  mediaRepo: MediaRepoPort;
}

export interface TrashMediaRequired {
  deps: TrashMediaDeps;
  input: { workspaceId: UUID; id: UUID };
}

/**
 * Soft delete. Idempotent — trashing an already-trashed asset is a no-op
 * (mirrors `disableMember`'s idempotency), not an error.
 *
 * @complexity O(1).
 * @overallScore 100
 */
export async function trashMedia(
  required: TrashMediaRequired,
  _optional: Record<string, never> = {}
): Promise<{ media: MediaRecord }> {
  const { deps, input } = required;
  const existing = await deps.mediaRepo.findById(input);
  if (!existing) throw new MediaNotFoundError({ message: `media '${input.id}' was not found` });
  if (existing.status === "trashed") return { media: existing };

  const media: MediaRecord = {
    ...existing,
    status: "trashed" as MediaStatus,
    updatedAt: kernelNowIso({ clock: deps.clock }),
    version: existing.version + 1,
  };
  await deps.mediaRepo.save(media);
  return { media };
}

export interface PurgeMediaDeps extends MediaRowCleanupDeps {
  referenceCheck: MediaReferenceCheckPort;
  /** Purge only journals/removes rows; the delayed cleanup owner performs storage operations. */
  blobStore?: BlobStorePort;
}

export interface PurgeMediaRequired {
  deps: PurgeMediaDeps;
  /** `reason` is the exact provenance journaled with the derived keys. Omitted, the journal entries
   *  carry no reason and the collector keeps them (keep/report), never guessing "owner-purge". */
  input: { workspaceId: UUID; id: UUID; reason?: BlobPurgeReason | undefined };
}

/**
 * Hard delete. Deletion ladder (mirrors `deleteMenu`): purge is
 * rejected with `MediaStillReferencedError` (409-style) unless the asset has
 * already been trashed first.
 *
 * The host must check current content through `referenceCheck`, including slug-based references.
 * The trashed status is a separate prerequisite, never proof that no content references the asset.
 * Lookup errors propagate before any removal. Hosts without a checker fail closed.
 *
 * Once past the guard: rendition rows are removed, then the media row is
 * removed. After that removal commits, the blob-GC tombstone-pass
 * (`tombstoneBlobIfUnreferenced`, `blob-gc.ts`) runs for the asset's sha256 —
 * it marks the blob `tombstoned` if-and-only-if the real "unreferenced"
 * predicate holds (no other non-purged media row shares the hash, plus the
 * disclosed `entry_refs`/retained-snapshot stubs). This function does **not**
 * delete blob bytes itself anymore: the delete-pass (`runBlobGcDeletePass`)
 * is grace-period-gated (`gc_grace`, default 30 days) and the unlink-pass
 * (`runBlobGcUnlinkPass`) that actually removes bytes runs as a separate,
 * explicit step — nothing schedules either automatically yet (see
 * `blob-gc.ts`'s file header). This is a real behavior change from this
 * function's prior "delete row, best-effort unlink immediately" shortcut,
 * which is exactly the gap this task closes.
 *
 * @complexity O(n) in the workspace's media row count, inherited from the
 * tombstone-pass's `isBlobUnreferenced` scan (see `blob-gc.ts`).
 * @overallScore 100
 */
export async function purgeMedia(
  required: PurgeMediaRequired,
  _optional: Record<string, never> = {}
): Promise<{ purged: true }> {
  const { deps, input } = required;
  const existing = await deps.mediaRepo.findById(input);
  if (!existing) throw new MediaNotFoundError({ message: `media '${input.id}' was not found` });

  if (existing.status !== "trashed") {
    throw new MediaStillReferencedError({
      message: `media '${input.id}' must be trashed before it can be purged`, referencing: [
        `media '${input.id}' is still active`,
      ]
    }
    );
  }

  const referencing = await deps.referenceCheck.findReferences({ workspaceId: input.workspaceId, media: existing });
  if (referencing.length > 0) {
    throw new MediaStillReferencedError({ message: `media '${input.id}' is still referenced`, referencing: [...referencing] });
  }

  await removeMediaRowsAndTombstoneBlob(deps, {
    workspaceId: input.workspaceId,
    id: input.id,
    sha256: existing.source.sha256,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });

  return { purged: true };
}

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

/**
 * Shared row/blob cleanup: journals exact rendition keys before removing their rows, then tombstones its blob
 * if-and-only-if no other active media row in the workspace still references the same sha256 (the
 * same predicate {@link tombstoneBlobIfUnreferenced} always applies). Used by both `purgeMedia`
 * (after its trash guard passes) and {@link rollbackUploadedMedia} (an unconditional internal
 * compensating rollback) — the same three-step deletion, triggered from two different callers.
 *
 * @complexity O(n) in the workspace's media row count, inherited from the tombstone-pass's
 * `isBlobUnreferenced` scan.
 */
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

async function removeMediaRowsAndTombstoneBlob(
  deps: MediaRowCleanupDeps,
  input: { workspaceId: UUID; id: UUID; sha256: string; reason?: BlobPurgeReason }
): Promise<void> {
  const work = async () => {
    if (deps.cleanupJournal) await journalRenditions(deps, deps.cleanupJournal, input);
    await deps.renditionRepo.removeByAsset({ workspaceId: input.workspaceId, assetId: input.id });
    await deps.mediaRepo.remove({ workspaceId: input.workspaceId, id: input.id });

    await tombstoneBlobIfUnreferenced({
      deps: { mediaRepo: deps.mediaRepo, blobRepo: deps.blobRepo, clock: deps.clock, withHashLock: deps.tombstoneLock ?? withSha256Lock },
      input: { workspaceId: input.workspaceId, sha256: input.sha256 },
    });
  };
  if (deps.cleanupTransaction) await deps.cleanupTransaction({ work });
  else await work();
}

export interface RollbackUploadedMediaRequired {
  deps: MediaRowCleanupDeps;
  input: { workspaceId: UUID; media: MediaRecord };
}

/**
 * Compensating rollback for {@link uploadMedia}: removes the rendition + media rows it just wrote
 * and tombstones the blob if no other active media row in the workspace still references its
 * sha256 (delegates to {@link removeMediaRowsAndTombstoneBlob}, `purgeMedia`'s own cleanup step).
 *
 * For a caller-side step that runs AFTER `uploadMedia()` has already committed and then fails
 * (e.g. `tool-registrations.ts`'s optional `recordUploadContentType` hook) — without this, the
 * rows `uploadMedia()` wrote survive as orphans (bytes and/or rows nothing points at) even though
 * the caller sees the whole upload as failed. Unlike `purgeMedia`, this performs no trashed-status
 * guard: it is an internal compensating action for a partially-failed operation, not a user-facing
 * delete.
 *
 * @complexity O(n) in the workspace's media row count, inherited from
 * {@link removeMediaRowsAndTombstoneBlob}.
 */
export async function rollbackUploadedMedia(
  required: RollbackUploadedMediaRequired,
  _optional: Record<string, never> = {}
): Promise<void> {
  const { deps, input } = required;
  await removeMediaRowsAndTombstoneBlob(deps, {
    workspaceId: input.workspaceId,
    id: input.media.id,
    sha256: input.media.source.sha256,
    // A compensating rollback is never an owner-confirmed purge: recorded distinctly, kept by the collector.
    reason: "upload-rollback",
  });
}
