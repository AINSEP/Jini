import type { MediaToolSummary } from "@jini-ai/core/contracts/site/media-tool-ports";
import { toMediaToolSummary } from "./tool-summary.js";
import { DocumentTextExtractionError, type DocumentTextExtractorPort } from './document-text.js';
import { readDocumentText } from "./document-read.js";
import { documentContentType, documentDisplayFilename } from "./document-types.js";
import { listMediaPage, type MediaListTypeStore } from './list-page.js';
import type { IdGenerator } from "@jini-ai/core/primitives";
import type { Clock } from "@jini-ai/core/primitives";
/**
 * @file Media's tool-registration wiring: maps `agent-tools.ts`'s four catalog entries onto
 * `media-service.ts`'s list/upload/update/trash operations, as `ToolRegistration`s. The entire
 * catalog is wired — `purgeMedia` is deliberately absent from the catalog rather than
 * present-but-unwired; see `media/agent-tools.ts`'s own header.
 *
 * Authorization shape: unlike Forms/Identity/Widgets, `media-service.ts`'s functions perform NO
 * internal `authorize` call of their own — every admin HTTP route a host builds gates inline
 * instead. Every handler here does the same via the kit's `requireToolPermission`, which is the
 * single evaluation for these tools, located where a real route would locate it.
 *
 * `publicUrl` (2026-09-02, closing the same capability gap `features/post/tool-registrations.ts`'s
 * own `publicUrl` addition closed there: an agent could upload/list an asset but had no tool-facing
 * way to learn a URL usable to embed it in a post/page). Unlike `post`, this package has no host to
 * resolve a public URL against — the `/m/{assetId}/{transformName}.v{version}/...` contract
 *  is a HOST decision (which URL prefix, which transform pipeline, whether one even
 * exists), not a `@jini-ai/cms` one; this package deliberately has zero `/m/`-shaped string
 * literals anywhere. So `publicUrl` is resolved through an OPTIONAL, host-injected
 * {@link MediaToolDeps.resolvePublicUrls}, batch-shaped (one call per `media_list_assets`/
 * `media_upload_asset` invocation, not one per asset) so a host backing it with a real lookup
 * (content-type/blob-store reads) never pays N queries for an N-row list. A host that omits it gets
 * today's exact behavior unchanged — `publicUrl` simply never appears on the response, which is why
 * this stays additive rather than a breaking change to every existing consumer of this file.
 *
 * Deliberately NOT added to `media_update_metadata`/`media_trash_asset` — mirrors
 * `features/post/tool-registrations.ts`'s identical reasoning for skipping `content_post_update`/
 * `content_post_delete`: those two return the row incidentally, to confirm what was just
 * edited/trashed, not to answer "where does this live".
 * See docs/decisions/DR-004-journaled-blob-gc.md.
 */
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, withSchemaOnRejection } from "@jini-ai/core/registration-kit";
import { ToolInputError } from "@jini-ai/core/tool-input-errors";
import type { AgentToolSideEffect, ToolHandler, ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import { mediaAgentToolCatalog } from "./agent-tools.js";
import { buildConvertVideoRegistrations, type VideoConversionToolOptions } from "./convert-video-tool.js";
import { MediaValidationError, rollbackUploadedMedia, trashMedia, updateMediaMetadata, uploadMedia, type UploadMediaInput } from "./media-service.js";
import type { AssetBlobRepoPort, AssetRenditionRepoPort, BlobStorePort } from "./ports.js";
import { MediaNotFoundError, MediaVersionConflictError, type MediaRecord } from "./types.js";
import { parseOptionalMediaVersion } from "./metadata-fields.js";
import type { FolderRepo } from './folders.js';

const CATALOG_BY_ID = indexCatalogById({ catalog: mediaAgentToolCatalog });

/**
 * The exact slice of a host's route-deps bag Media's tool handlers read. Declared structurally
 * (rather than importing any host's own route-deps type) so this module carries no back-edge into
 * a host's composition root. A host satisfies this structurally by passing its existing route deps
 * object after binding the kernel clock/ID contracts.
 */
export interface MediaToolDeps {
  createHash: import("./media-service.js").UploadMediaDeps["createHash"];
  /** Existing host MIME lookup for pre-provenance rows; new uploads carry their sniffed type. */
  listContentTypes?: MediaListTypeStore | undefined;
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  idGen: IdGenerator;
  mediaRepo: import("./media-service.js").UpdateMediaMetadataDeps["mediaRepo"];
  assetBlobRepo: AssetBlobRepoPort;
  assetRenditionRepo: AssetRenditionRepoPort;
  blobStore: BlobStorePort;
  imageDescription?: import("./automatic-description.js").AutomaticImageDescriptionPort | undefined;
  /** Optional format adapters; SDKs are loaded only when library_read extracts that format. */
  documentTextExtractors?: readonly DocumentTextExtractorPort[] | undefined;
  /**
   * Optional, batch-shaped resolver for each listed asset's host-served public URL — see this
   * file's header, "`publicUrl`". Called with every asset `media_list_assets`/`media_upload_asset`
   * is about to return, at most once per tool call; the returned map's key is `MediaRecord.id`, and
   * a missing/`null` entry means "no public URL for this asset" (e.g. trashed, or the host's own
   * resolution failed soft). Omitted entirely: every response's `publicUrl` is `null`, matching this
   * field's own pre-2026-09-02 absence for every host that has not opted in yet.
   */
  resolvePublicUrls?: ((required: { assets: readonly MediaRecord[] }, optional?: Record<string, never>) => Promise<ReadonlyMap<string, string | null>>) | undefined;
  /**
   * Optional hook run once, right after `media_upload_asset`'s own `uploadMedia()` call succeeds —
   * the fix for a defect where a tool-driven upload recorded NO content type anywhere. `uploadMedia`
   * (`media-service.ts`) validates the caller's `contentType` string against an advisory allowlist
   * and then discards it by design (see that file's own header) — neither `AssetBlobRecord` nor
   * `MediaRecord` has a field for it, so this package cannot persist one itself. A host that wants
   * one recorded (e.g. so an admin "Images"/"Videos" filter or a public rendition route can answer
   * "what type is this blob") wires this hook to its own content-type store, exactly the same
   * pattern {@link resolvePublicUrls} already established for `publicUrl`.
   *
   * Deliberately given the RAW UPLOADED BYTES, not the caller's declared `contentType` string: a
   * host is expected to derive the real type from bytes (a magic-byte sniff), never trust the
   * declared string outright — the same "an attacker-controlled `contentType` header is trusted,
   * which the real ingress policy would never do" gap `uploadMedia`'s own header already discloses
   * for the validation step. This hook is this package's only chance to hand a host those bytes
   * before they go out of scope; asking a host to re-read them later would mean either persisting
   * the client-declared string untrusted (the exact gap this hook exists to avoid) or a second blob
   * read the host does not otherwise need.
   *
   * Any rejection from this hook propagates out of the `media_upload_asset` handler uncaught — a
   * failure to record the type is a real failure, not swallowed to report a false success (mirrors
   * `resolveCredentialForProvider`'s "never silently fall through" discipline elsewhere in this
   * package's siblings). Before rethrowing, the handler calls `rollbackUploadedMedia`
   * (`media-service.ts`) to remove the rendition + media rows `uploadMedia()` just wrote (and
   * tombstone the blob if unreferenced) — the fix for the sibling defect where those rows survived
   * as orphans even though the caller saw the upload as failed. Omitted entirely: never called,
   * matching this field's own pre-fix absence for every host that has not opted in yet — the exact
   * `resolvePublicUrls`-precedent contract.
   */
  recordUploadContentType?: ((params: { media: MediaRecord; bytes: Uint8Array }) => Promise<void>) | undefined;
  /**
   * Optional host-supplied override of `uploadMedia`'s own `DEFAULT_MAX_UPLOAD_BYTES` (10 MiB,
   * `media-service.ts`), forwarded verbatim as `uploadMedia`'s third (`optional`) argument in the
   * `media_upload_asset` handler below (2026-09-21). Before this field existed, the handler called
   * `uploadMedia({ deps, input })` with no third argument at all, so EVERY host's assistant upload
   * tool was hard-capped at 10 MiB regardless of what limit that host's own HTTP upload route
   * enforced — a host raising its own cap (e.g. to 50 MiB) had no way to raise this tool's cap to
   * match. Omitted: `uploadMedia`'s own default applies unchanged, matching this field's own
   * pre-2026-09-21 absence for every host that has not opted in yet — the same degrade-soft
   * contract {@link resolvePublicUrls} and {@link recordUploadContentType} already established.
   */
  maxUploadBytes?: number | undefined;
  /** Cap for `video/*` uploads when it differs from {@link maxUploadBytes}; forwarded to `uploadMedia` (see `upload-cap.ts`). */
  maxVideoUploadBytes?: number | undefined;
  /** Optional video transcoder; when present, `media_convert_video` is registered (see convert-video-tool.ts). */
  videoConversion?: VideoConversionToolOptions | undefined;
  folders?: Pick<FolderRepo, 'get' | 'listAssets'> | undefined;
}

/**
 * This wiring layer's OWN risk classification, authored from what each handler below actually
 * calls. See `DerivedRiskByToolId` in the kit for why it is independent of the catalog's own
 * `sideEffects` declaration.
 */
export const mediaDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> listMedia (media-service.ts): mediaRepo.list only, no write.
  ["media_list_assets", "none"],
  ["library_list", "none"],
  ["library_read", "none"],
  // -> uploadMedia (media-service.ts): blobRepo.save (maybe) + mediaRepo.save + renditionRepo.save.
  ["media_upload_asset", "mutates-durable-state"],
  // -> updateMediaMetadata (media-service.ts): mediaRepo.saveIfVersion (compare-and-set), editorial fields only.
  ["media_update_metadata", "mutates-durable-state"],
  // -> trashMedia (media-service.ts): mediaRepo.save, status flip. Never a purge: purgeMedia is
  //    deliberately not exposed at all (see media/agent-tools.ts's file header).
  ["media_trash_asset", "mutates-durable-state"],
]);

/** The only Media rejection worth decorating with the published schema — a shape problem a different input would fix. */
function isMediaShapeRejection({ error }: { error: unknown }): boolean {
  return error instanceof MediaValidationError;
}

/** Asset details plus the presentation overrides only ordinary asset tools expose. */
interface MediaToolView extends MediaToolSummary {
  folderId?: string | null;
  status: MediaRecord["status"];
  cssClass: string | null;
  htmlAttributes: string | null;
  captions?: MediaRecord["captions"];
}

/** Select public editorial details without exposing workspace or storage metadata. */
function toMediaToolView({ record }: { record: MediaRecord }, _optional: Record<string, never> = {}): MediaToolView {
  return {
    ...(record.source.provenance ? { source: record.source.provenance } : {}),
    ...toMediaToolSummary({ record }),
    ...(record.folderId !== undefined ? { folderId: record.folderId } : {}),
    cssClass: record.cssClass,
    htmlAttributes: record.htmlAttributes,
    ...(record.captions === undefined ? {} : { captions: record.captions }),
  };
}

/** {@link MediaToolView} plus the resolved public URL — see this file's header ("`publicUrl`") for
 *  why this is a separate type rather than a field added to the base shape. */
interface MediaToolViewWithPublicUrl extends MediaToolView {
  publicUrl: string | null;
}

/**
 * Batch-resolves `publicUrl` for every listed asset via {@link MediaToolDeps.resolvePublicUrls},
 * then projects each into {@link MediaToolViewWithPublicUrl}. A single call regardless of
 * `records.length` — see this file's header for why this is batch-shaped rather than per-asset.
 * When `routeDeps.resolvePublicUrls` is not provided, every row's `publicUrl` is `null` (the field
 * still appears — the caller always gets the same shape back, only the value differs).
 *
 * @complexity O(1) beyond the injected resolver's own cost (documented as its own caller's
 * responsibility — see `MediaToolDeps.resolvePublicUrls`'s own doc).
 */
async function toMediaToolViewsWithPublicUrls(routeDeps: MediaToolDeps, records: readonly MediaRecord[]): Promise<MediaToolViewWithPublicUrl[]> {
  const urls = routeDeps.resolvePublicUrls ? await routeDeps.resolvePublicUrls({ assets: records.filter(row => row.kind !== 'document') }) : new Map<string, string | null>();
  return records.map((record) => ({ ...toMediaToolView({ record }), publicUrl: urls.get(record.id) ?? null }));
}

function libraryPlacementAndSource(row: MediaRecord) {
  return {
    ...(row.folderId !== undefined ? { folderId: row.folderId } : {}),
    ...(row.source.provenance ? { source: row.source.provenance } : {}),
  };
}

function libraryListHandler({ routeDeps }: { routeDeps: MediaToolDeps }): ToolHandler {
  return async (ctx) => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media" });
    const { media, nextCursor } = await listMediaPage({ mediaRepo: routeDeps.mediaRepo, workspaceId: routeDeps.workspaceId,
      input: requireInputRecord({ input: ctx.input ?? {} }), library: true }, { contentTypes: routeDeps.listContentTypes, folders: routeDeps.folders });
    const documents = [];
    for (const row of media) {
      const blob = await routeDeps.assetBlobRepo.findByHash({ workspaceId: routeDeps.workspaceId, sha256: row.source.sha256 });
      documents.push({ id: row.id, title: row.title, filename: documentDisplayFilename(row), originalFilename: row.originalFilename ?? null,
        contentType: documentContentType({ filename: row.originalFilename ?? "" }),
        byteSize: blob ? await routeDeps.blobStore.sizeOf?.({ storageKey: blob.storageKey }) ?? null : null,
        createdAt: row.createdAt, createdBy: row.createdBy ?? null, publicUrl: null,
        ...libraryPlacementAndSource(row) });
    }
    return { documents, nextCursor };
  };
}

function libraryReadHandler({ routeDeps }: { routeDeps: MediaToolDeps }): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    const id = requireString({ input, key: "documentId" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media", entityId: id });
    return withSchemaOnRejection({ toolId: "library_read", catalog: CATALOG_BY_ID,
      isShapeRejection: ({ error }) => error instanceof MediaValidationError || error instanceof MediaNotFoundError,
      fn: async () => {
        if (input.offset !== undefined && typeof input.offset !== "number") throw new MediaValidationError({ message: "offset must be a non-negative byte offset" });
        try {
          return await readDocumentText({ deps: { mediaRepo: routeDeps.mediaRepo, blobRepo: routeDeps.assetBlobRepo,
            blobStore: routeDeps.blobStore, documentTextExtractors: routeDeps.documentTextExtractors },
            input: { workspaceId: routeDeps.workspaceId, id, offset: input.offset as number | undefined } }, { signal: ctx.signal });
        } catch (error) {
          if (!(error instanceof DocumentTextExtractionError)) throw error;
          return { untrusted: true, error: { code: error.code, message: { DOCUMENT_TEXT_UNAVAILABLE: "No document-text extractor is installed for this file's format; see install.", DOCUMENT_TEXT_FAILED: "The document-text extractor could not read this file." }[error.code],
            ...(error.install ? { install: error.install } : {}) } };
        }
      },
    });
  };
}

function mediaListHandler({ routeDeps }: { routeDeps: MediaToolDeps }): ToolHandler {
  return async (ctx) => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media" });
    const { media, nextCursor } = await listMediaPage({ mediaRepo: routeDeps.mediaRepo, workspaceId: routeDeps.workspaceId,
      input: requireInputRecord({ input: ctx.input ?? {} }), library: false }, { contentTypes: routeDeps.listContentTypes, folders: routeDeps.folders });
    return { media: await toMediaToolViewsWithPublicUrls(routeDeps, media), nextCursor };
  };
}

function mediaUploadInput({ routeDeps, input, bytes, ctx }: {
  routeDeps: MediaToolDeps; input: Record<string, unknown>; bytes: Uint8Array; ctx: Parameters<ToolHandler>[0];
}): UploadMediaInput {
  return {
    workspaceId: routeDeps.workspaceId,
    bytes,
    filename: requireString({ input, key: "filename" }),
    contentType: requireString({ input, key: "contentType" }),
    alt: typeof input.alt === "string" ? input.alt : undefined,
    caption: typeof input.caption === "string" ? input.caption : undefined,
    description: typeof input.description === "string" ? input.description : undefined,
    credit: typeof input.credit === "string" ? input.credit : undefined,
    createdByPrincipal: ctx.principal.id,
  };
}

function requireUploadFolderTarget({ routeDeps, folderId }: { routeDeps: MediaToolDeps; folderId: unknown }) {
  const { folders } = routeDeps;
  if (!folders) throw new ToolInputError({ message: 'This library does not support folders.' });
  if (folderId !== null && (typeof folderId !== 'string' || !folderId)) throw new ToolInputError({ message: 'Invalid folder ID.' });
  return { folders, folderId };
}

function mediaUploadHandler({ routeDeps }: { routeDeps: MediaToolDeps }): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.upload" }, { entityType: "media" });
    return withSchemaOnRejection({ toolId: "media_upload_asset", catalog: CATALOG_BY_ID, isShapeRejection: isMediaShapeRejection, fn: async () => {
      const { folderId } = input;
      const target = folderId === undefined ? undefined : requireUploadFolderTarget({ routeDeps, folderId });
      if (target && target.folderId !== null) {
        const folder = await target.folders.get({ scope: routeDeps.workspaceId, id: target.folderId });
        if (!folder || folder.trashedAt !== null) throw new ToolInputError({ message: 'The folder is unavailable.' });
      }
      // Node's base64 decoder never throws for a string: it skips characters outside the alphabet
      // and stops at padding, so an invalid payload decodes to fewer bytes, which the upload
      // validator below then judges (empty/unsniffable bytes are refused there).
      const bytes = new Uint8Array(Buffer.from(requireString({ input, key: "dataBase64" }), "base64"));
      const mediaWriteDeps = {
        createHash: routeDeps.createHash,
        clock: routeDeps.clock,
        idGen: routeDeps.idGen,
        mediaRepo: routeDeps.mediaRepo,
        blobRepo: routeDeps.assetBlobRepo,
        renditionRepo: routeDeps.assetRenditionRepo,
        blobStore: routeDeps.blobStore,
        imageDescription: routeDeps.imageDescription,
      };
      const { media, descriptionCapture } = await uploadMedia({
        deps: mediaWriteDeps,
        input: { ...mediaUploadInput({ routeDeps, input, bytes, ctx }), ...(target === undefined ? {} : { folderId: target.folderId }) },
      }, { maxUploadBytes: routeDeps.maxUploadBytes, maxVideoUploadBytes: routeDeps.maxVideoUploadBytes, signal: ctx.signal });
      if (routeDeps.recordUploadContentType) {
        try {
          await routeDeps.recordUploadContentType({ media, bytes });
        } catch (err) {
          // The blob/media/rendition rows uploadMedia() just wrote must not survive as orphans
          // when the caller is about to see this whole upload as failed (the fix for that gap —
          // see rollbackUploadedMedia's own doc). The original hook error is rethrown unchanged.
          await rollbackUploadedMedia({
            deps: mediaWriteDeps,
            input: { workspaceId: routeDeps.workspaceId, media },
          });
          throw err;
        }
      }
      const [view] = await toMediaToolViewsWithPublicUrls(routeDeps, [media]);
      return { media: view, ...(descriptionCapture === undefined ? {} : { descriptionCapture }) };
    } });
  };
}

/** Only the known observed-version refusal is caller-safe; other repository failures keep their
 * existing error path rather than exposing potentially private storage diagnostics. */
async function updateMetadataForTool(required: Parameters<typeof updateMediaMetadata>[0], _optional = {}) {
  try {
    return await updateMediaMetadata(required);
  } catch (error) {
    if (error instanceof MediaVersionConflictError) throw new ToolInputError({ message: error.message });
    throw error;
  }
}

/** Caption edits use the same recorded MIME types as listing and the existing metadata validator. */
function mediaUpdateDeps({ clock, mediaRepo, listContentTypes, workspaceId }: MediaToolDeps): Parameters<typeof updateMediaMetadata>[0]["deps"] {
  return { clock, mediaRepo, ...(listContentTypes ? { readContentType: async ({ sha256 }: { sha256: string }) => {
    const types = await listContentTypes.getMany({ workspaceId, sha256s: [sha256] });
    return types.get(sha256) ?? null;
  } } : {}) };
}

function mediaUpdateHandler({ routeDeps }: { routeDeps: MediaToolDeps }): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    const mediaId = requireString({ input, key: "mediaId" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.update" }, { entityType: "media", entityId: mediaId });
    return withSchemaOnRejection({ toolId: "media_update_metadata", catalog: CATALOG_BY_ID, isShapeRejection: isMediaShapeRejection, fn: async () => {
      ctx.signal.throwIfAborted();
      const { media } = await updateMetadataForTool({
        deps: mediaUpdateDeps(routeDeps),
        input: {
          workspaceId: routeDeps.workspaceId,
          id: mediaId,
          expectedVersion: parseOptionalMediaVersion({ raw: input.expectedVersion }),
          title: typeof input.title === "string" ? input.title : undefined,
          alt: typeof input.alt === "string" ? input.alt : undefined,
          caption: typeof input.caption === "string" ? input.caption : undefined,
          captions: input.captions as MediaRecord["captions"],
          description: typeof input.description === "string" ? input.description : undefined,
          credit: typeof input.credit === "string" ? input.credit : undefined,
          slug: typeof input.slug === "string" ? input.slug : undefined,
          cssClass: typeof input.cssClass === "string" ? input.cssClass : undefined,
          htmlAttributes: typeof input.htmlAttributes === "string" ? input.htmlAttributes : undefined,
        },
      });
      return { media: toMediaToolView({ record: media }) };
    } });
  };
}

function mediaTrashHandler({ routeDeps }: { routeDeps: MediaToolDeps }): ToolHandler {
  return async (ctx) => {
    const mediaId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "mediaId" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.delete" }, { entityType: "media", entityId: mediaId });
    ctx.signal.throwIfAborted();
    const { media } = await trashMedia({
      deps: { clock: routeDeps.clock, mediaRepo: routeDeps.mediaRepo },
      input: { workspaceId: routeDeps.workspaceId, id: mediaId },
    });
    return { media: toMediaToolView({ record: media }) };
  };
}

type OptionalMediaBindings = 'resolvePublicUrls' | 'recordUploadContentType' | 'maxUploadBytes' | 'maxVideoUploadBytes' | 'listContentTypes' | 'videoConversion' | 'folders';

export function buildMediaRegistrations(required: Omit<MediaToolDeps, OptionalMediaBindings>, optional: Pick<MediaToolDeps, OptionalMediaBindings> = {}): ToolRegistration[] {
  const routeDeps: MediaToolDeps = {
    createHash: required.createHash,
    authorize: required.authorize,
    workspaceId: required.workspaceId,
    clock: required.clock,
    idGen: required.idGen,
    mediaRepo: required.mediaRepo,
    assetBlobRepo: required.assetBlobRepo,
    assetRenditionRepo: required.assetRenditionRepo,
    blobStore: required.blobStore,
    documentTextExtractors: required.documentTextExtractors,
    imageDescription: required.imageDescription,
    ...optional,
  };
  const handlers: Record<string, ToolHandler> = {
    library_list: libraryListHandler({ routeDeps }),
    library_read: libraryReadHandler({ routeDeps }),
    media_list_assets: mediaListHandler({ routeDeps }),
    media_upload_asset: mediaUploadHandler({ routeDeps }),
    media_update_metadata: mediaUpdateHandler({ routeDeps }),
    media_trash_asset: mediaTrashHandler({ routeDeps }),
  };

  // No `unwiredToolIds`: Media wires its ENTIRE catalog, same tripwire discipline as Forms.
  const registrations = buildDomainRegistrations({
    domain: "media",
    catalogModule: "media/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: mediaDerivedRisk,
  });
  // A host without a transcoder never exposes a conversion tool the assistant could not run.
  const { videoConversion } = routeDeps;
  return videoConversion ? [...registrations, ...buildConvertVideoRegistrations({ ...routeDeps, ...videoConversion })] : registrations;
}
