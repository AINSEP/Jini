/**
 * @file Public surface (barrel) for the `media` library.
 *
 * A module's public contract is its `index.ts` — deep imports from outside
 * this directory should go through here.
 *
 * See `types.ts` and `media-service.ts` file headers for the disclosed scope
 * adjustments this walking-skeleton build makes relative to the full
 * design (bespoke table instead of generic entries; no origin isolation or
 * ingress policy). Blob GC (`blob-gc.ts`) IS built for real within its own
 * disclosed scope — see that file's header for what's still stubbed
 * (`entry_refs`, retained snapshots, the monthly orphan sweep).
 */
export type {
  MediaStatus,
  MediaKind,
  MediaFocalPoint,
  MediaSource,
  MediaProvenance,
  MediaRecord,
  AssetBlobStatus,
  AssetBlobRecord,
  AssetRenditionRecord,
  BlobGcJournalEntry,
} from "./types.js";

export {
  MediaNotFoundError,
  MediaValidationError,
  MediaUploadSizeError,
  MediaDiskSpaceError,
  MediaConflictError,
  MediaVersionConflictError,
  MediaSourceImmutableError,
  MediaStillReferencedError,
} from "./types.js";

export type {
  MediaRepoPort,
  AssetBlobRepoPort,
  AssetRenditionRepoPort,
  BlobStorePort,
  BlobGcJournalRepoPort,
  PutBlobInput,
  TransformDefinitionRepoPort,
} from "./ports.js";

export { parseOptionalStringField, parseOptionalTitleField, parseOptionalSlugField, parseOptionalMediaVersion } from "./metadata-fields.js";
export { captureUploadedImageDescription, type AutomaticImageDescriptionPort } from "./automatic-description.js";
export type { MediaDescriptionCapture } from "@jini-ai/core/contracts/site/cms-media";

export { computeBlobStorageKey } from "./blob-key.js";
export { preserveMediaCreator, mediaRepoWithCreator } from "./created-by.js";

export {
  MEDIA_HTML_ATTRIBUTE_ALLOWED_NAMES,
  isAllowedMediaHtmlAttributeName,
  parseMediaHtmlAttributes,
  describeMediaHtmlAttributeError,
  type MediaHtmlAttributeRejectionReason,
  type MediaHtmlAttributeError,
  type ParsedMediaHtmlAttributes,
} from "./html-attributes.js";

export {
  InMemoryMediaRepo,
  InMemoryAssetBlobRepo,
  InMemoryAssetRenditionRepo,
  InMemoryBlobGcJournalRepo,
  InMemoryTransformDefinitionRepo,
} from "./repo.memory.js";

export { withSha256Lock } from "./blob-gc-lock.js";

export {
  DEFAULT_GC_GRACE_MS,
  resolveGcGraceMs,
  isBlobUnreferenced,
  tombstoneBlobIfUnreferenced,
  runBlobGcDeletePass,
  runBlobGcUnlinkPass,
  runBlobGcCycle,
  runMonthlyOrphanSweepStub,
  type BlobUnlinkFailure,
} from "./blob-gc.js";

export { InMemoryBlobStore } from "./blob-store.memory.js";
export { blobStoreFromObjectStore } from "./blob-store.object-store.js";
export * from "./blob-store.selection.js";

export {
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_ALLOWED_MIME_TYPES,
  resolveWriteOnceSource,
  uploadMedia,
  listMedia,
  getMediaById,
  findMediaByIdOrSlug,
  updateMediaMetadata,
  trashMedia,
  purgeMedia,
  isValidMediaSlugFormat,
  MEDIA_MAX_DESCRIPTION_LENGTH,
  type UploadMediaInput,
  type UploadMediaDeps,
  type UpdateMediaMetadataInput,
  type FindMediaByIdOrSlugRequired,
} from "./media-service.js";

// -----------------------------------------------------------------------------
// Named transform registry + rendition generation — core-declared
// transforms only, in-process lazy single-flight generation only (no eager
// hot-set worker, no out-of-process generation, no theme/plugin declaration
// API). See `transform-types.ts`, `transform-registry.ts`,
// `rendition-service.ts`, `image-transformer*.ts` file headers.
// -----------------------------------------------------------------------------
export type {
  TransformFit,
  TransformFormat,
  TransformParams,
  TransformDefinitionRecord,
} from "./transform-types.js";
export { TransformValidationError, mimeForTransformFormat, MAX_TRANSFORM_DIMENSION_PX } from "./transform-types.js";

export { withRenditionLock, withTransformRegistryLock } from "./transform-lock.js";

export {
  registerTransform,
  getLatestTransformDefinition,
  isLatestTransformVersion,
  isReferencedByPublishedContent,
  type RegisterTransformInput,
  type RegisterTransformDeps,
} from "./transform-registry.js";

export {
  resolveMediaRendition,
  type ResolveMediaRenditionDeps,
  type ResolveMediaRenditionInput,
  type ResolveMediaRenditionResult,
} from "./rendition-service.js";

export type { ImageTransformerPort, TransformImageInput, TransformImageOutput } from "./image-transformer.js";
export { InMemoryImageTransformer } from "./image-transformer.js";


// -----------------------------------------------------------------------------
// Original-bytes admin preview route support. See `content-type-sniffer.ts`'s
// file header for the disclosed scope: an allowlist magic-byte sniffer, not a
// general-purpose one.
// -----------------------------------------------------------------------------
export { sniffContentType, type SniffedContentType } from "./content-type-sniffer.js";
export {
  SVG_CONTENT_SECURITY_POLICY, DISALLOWED_INLINE_CONTENT_TYPES, lookupMediaOriginalBlob, inlineOriginalType, sanitizeOriginalBytes,
  decideMediaOriginalReply, decideMediaOriginalForAsset,
  type MediaOriginalReply, type MediaOriginalType, type MediaOriginalBlob, type MediaOriginalLookup,
} from "./original-response.js";
export { PRIVATE_NO_STORE, REVALIDATING_PUBLIC, resolveRenditionTransformSpec, ifNoneMatchSatisfied, renditionCacheControl } from "./rendition-negotiation.js";

/** The agent-tool catalog for this domain (see `agent-tools.ts` for what is deliberately omitted). */
export {
  mediaAgentToolCatalog,
} from "./agent-tools.js";

/**
 * The agent-tool wiring for this domain.
 *
 * `MediaToolDeps` is declared structurally rather than derived from any host's request-scoped
 * dependency bag, which is what lets a host satisfy it by passing whatever object it already has —
 * the shape is the contract, so no host type needs to be named here.
 */
export {
  buildMediaRegistrations,
  mediaDerivedRisk,
  type MediaToolDeps,
} from "./tool-registrations.js";

// Named argument contracts for consumer adapters.
export type { UploadMediaRequired, UploadMediaOptional, ListMediaRequired, GetMediaByIdRequired, UpdateMediaMetadataRequired, TrashMediaRequired, PurgeMediaRequired, RollbackUploadedMediaRequired } from "./media-service.js";
export type { ResolveMediaRenditionRequired } from "./rendition-service.js";
export type { RegisterTransformRequired, GetLatestTransformDefinitionRequired, IsLatestTransformVersionRequired } from "./transform-registry.js";
export type { BlobReferenceProbes, IsBlobUnreferencedRequired, TombstoneBlobRequired, RunBlobGcDeletePassRequired, RunBlobGcUnlinkPassRequired, RunBlobGcCycleRequired } from "./blob-gc.js";

export { rollbackUploadedMedia, uploadStagedVideo } from "./media-service.js";
export type { MediaCleanupJournalInput, MediaRowCleanupDeps } from "./media-service.js";
export { classifyJournalEntry, planRenditionJournal } from "./blob-gc-journal.js";
export type { RenditionJournalPlan } from "./blob-gc-journal.js";

// Video previews: policy/port. The bounded optional-host codec adapter lives in ./node.js.
export {
  VIDEO_DEFAULT_FRAMES, VIDEO_MAX_FRAMES, VIDEO_MAX_EDGE_PX, VIDEO_MAX_INPUT_BYTES,
  VIDEO_MAX_FRAME_BYTES, VIDEO_MAX_OUTPUT_BYTES, VIDEO_MAX_SHEET_BYTES, VIDEO_MAX_SHEETS, VIDEO_EXTRACTION_TIMEOUT_MS, planVideoFrames, parseVideoProbe, getVideoFrameEdge, planVideoContactSheets,
  type VideoMetadata, type VideoFrame, type VideoFrameOptions, type VideoFrameResult, type VideoFrameExtractor,
  type VideoSheetTile, type VideoSheetLayout, type VideoContactSheet,
} from './video-frames.js';

// Web-safe video conversion: port, import rule and use-case (no codec here), plus its agent tool.
export {
  VIDEO_TRANSCODE_THRESHOLD_BYTES, VIDEO_TRANSCODE_MAX_INPUT_BYTES, VIDEO_CONVERSION_MESSAGES, VideoConversionError,
  shouldTranscodeOnImport, convertMediaVideo, convertStagedMediaVideo,
  type DerivedMediaLinkPort, type VideoConversionFailureReason, type ConvertMediaVideoDeps, type ConvertMediaVideoRequired, type ConvertMediaVideoOptional,
} from './video-transcode.js';
export type {
  VideoTranscodeTarget, VideoTranscodeFailureReason, VideoTranscodeResult, MediaTranscoderPort, StagedMediaFile, StagedMediaTranscoderPort,
  VideoCodec, VideoCodecProbePort,
} from '@jini-ai/core/contracts/site/cms-media';
export {
  CONVERT_VIDEO_TOOL_ID, convertVideoToolDefinition, buildConvertVideoRegistrations,
  type VideoConversionToolOptions, type ConvertVideoToolDeps,
} from './convert-video-tool.js';

export type { MediaReferenceCheckPort } from "./ports.js";

export { sanitizeSvg } from "./sanitize-svg.js";

export { replaceMediaFile, mediaReplacementMetadata, mediaFileReplacementRecord, type ReplaceMediaFileDeps, type MediaFileReplacementRepoPort, type MediaFileReplacementInput, type MediaReplacementMetadata } from './replace-media-file.js';

export { MEDIA_MAX_UPLOAD_BYTES } from "@jini-ai/core/contracts/site/media-upload-limits";
export { MAX_DOCUMENT_BYTES, validateDocumentIngress, decodeDocumentUtf8, type DocumentArchiveReaderPort } from "./document-ingress.js";
export { DOCUMENT_CONTENT_TYPES, documentContentType, documentDisplayFilename } from "./document-types.js";
export { DOCUMENT_TEXT_PAGE_BYTES, readDocumentText, createDocumentTextReader, isDocumentOnlyBlob } from "./document-read.js";

export type { ImageCodecPort, ImageCodecLimits, ImageMetadata, ImageEncodeInput, ImageGeometry, EncodedImage, ImageTileInput } from "./image-codec.js";

// Document extraction policy/port only; optional SDK adapters have isolated plugin subpaths.
export { DOCUMENT_EXTRACTION_LIMITS, DocumentTextExtractionError, type DocumentTextExtractorPort, type DocumentTextExtraction } from './document-text.js';
export type { DocumentTextPage } from './document-read.js';

export { InMemoryVersionedMediaRepo, type VersionedMediaRepoPort } from "./versioned-repo.js";
export { guardMediaRenditionRepo } from "./guard-rendition-repo.js";

export { withChatPreview } from "./site/chat-preview.js";
export { createMediaFolders, createMediaFolderToolRegistrations, type FolderRepo, type MediaFolder } from './folders.js';
export { createDownloadToolRegistrations, type DownloadBindings, type DownloadSource, type DownloadTarget, type DownloadReceipt } from './site-import/download-tools.js';
