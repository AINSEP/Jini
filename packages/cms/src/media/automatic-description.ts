import type { createHash as CreateHash } from "node:crypto";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { Clock } from "@jini-ai/core/primitives";
import { nowIso } from "@jini-ai/core/primitives";
import type { MediaDescriptionCapture, MediaUploadResult } from "@jini-ai/core/contracts/site/cms-media";
import { MEDIA_MAX_DESCRIPTION_LENGTH } from "./metadata-fields.js";
import { sniffContentType } from "./content-type-sniffer.js";
import type { MediaRepoPort, AssetBlobRepoPort, BlobStorePort } from "./ports.js";
import type { VersionedMediaRepoPort } from "./versioned-repo.js";
import type { MediaRecord } from "./types.js";

/** The host chooses the adapter and its outbound-data/spending policy. No titles, prompts,
 * captions or provenance are evidence of image contents, so the adapter receives only real bytes.
 * The adapter must perform visual inspection and bound its own request time/resources. */
export interface AutomaticImageDescriptionPort {
  authorize: AuthorizeFn;
  describe(required: { bytes: Uint8Array; contentType: string }, optional?: { signal?: AbortSignal }): Promise<{ description: string }>;
}

interface CaptureDeps {
  createHash: typeof CreateHash;
  clock: Clock;
  mediaRepo: MediaRepoPort & Partial<Pick<VersionedMediaRepoPort, "saveIfVersion">>;
  blobRepo: AssetBlobRepoPort;
  blobStore: BlobStorePort;
  imageDescription?: AutomaticImageDescriptionPort | undefined;
}

type FailureReason = Extract<MediaDescriptionCapture, { status: "failed" }>["reason"];
type SkipReason = Extract<MediaDescriptionCapture, { status: "skipped" }>["reason"];
class CaptureFailure extends Error {
  readonly reason: FailureReason;
  constructor({ reason }: { reason: FailureReason }) { super(reason); this.reason = reason; }
}

function skipReason({ media }: { media: MediaRecord }, _optional = {}): SkipReason | undefined {
  if (media.description !== undefined) return "description-present";
  if (media.status !== "active") return "inactive";
  // Automatic outbound disclosure of private Library files needs a separate host policy.
  if (media.source.private) return "private-image";
  if (media.kind === "document") return "not-image";
  // New uploads persist the sniffed type. Avoid downloading a known video/audio blob for vision.
  if (media.source.contentType && !media.source.contentType.startsWith("image/")) return "not-image";
  return undefined;
}

async function requireCapturePermission({ port, media, principalId, permission }: {
  port: AutomaticImageDescriptionPort; media: MediaRecord; principalId: string; permission: "media.read" | "media.update";
}, _optional = {}): Promise<void> {
  let result;
  try { result = await port.authorize({ workspaceId: media.workspaceId, principalId, permission, entityType: "media", entityId: media.id }); }
  catch { throw new CaptureFailure({ reason: "authorization-unavailable" }); }
  if (!result.allowed) throw new CaptureFailure({ reason: "permission-denied" });
}

async function readObservedImage<Media extends MediaRecord>({ deps, media }: { deps: CaptureDeps; media: Media }, _optional = {}): Promise<{ bytes: Uint8Array; observed: Media }> {
  const current = await deps.mediaRepo.findById({ workspaceId: media.workspaceId, id: media.id });
  if (!Number.isSafeInteger(media.version) || media.version < 1) throw new CaptureFailure({ reason: "version-conflict" });
  if (!current || current.version !== media.version || current.source.sha256 !== media.source.sha256) {
    throw new CaptureFailure({ reason: "version-conflict" });
  }
  if (skipReason({ media: current })) throw new CaptureFailure({ reason: "version-conflict" });
  const blob = await deps.blobRepo.findByHash({ workspaceId: media.workspaceId, sha256: media.source.sha256 });
  if (!blob) throw new CaptureFailure({ reason: "image-bytes-unavailable" });
  const bytes = await deps.blobStore.get({ storageKey: blob.storageKey });
  if (deps.createHash("sha256").update(bytes).digest("hex") !== media.source.sha256) throw new CaptureFailure({ reason: "image-bytes-unavailable" });
  // Adapters may mutate their input; they must never mutate the content-addressed store's buffer.
  // Buffer.slice() shares memory, unlike Uint8Array.slice(); construction copies either input.
  // The repository owns editorial fields; an input snapshot only supplies identity/version guards.
  return { bytes: new Uint8Array(bytes), observed: { ...media, ...current } };
}

function checkedDescription({ result }: { result: unknown }, _optional = {}): string {
  const text = typeof result === "object" && result !== null && "description" in result ? result.description : undefined;
  if (typeof text !== "string" || !text.trim() || text.trim().length > MEDIA_MAX_DESCRIPTION_LENGTH) throw new CaptureFailure({ reason: "invalid-description" });
  return text.trim();
}

function checkCaptureCancellation({ signal }: { signal?: AbortSignal | undefined }, _optional = {}): void {
  signal?.throwIfAborted();
}

function captureFailureReason({ error, fallback, signal }: { error: unknown; fallback: FailureReason; signal?: AbortSignal | undefined }, _optional = {}): FailureReason {
  if (signal?.aborted) return "cancelled";
  return error instanceof CaptureFailure ? error.reason : fallback;
}

/** One attempt against the observed version. Neither a CAS miss nor provider failure is retried:
 * newer text (including an explicit clear), replacement bytes and deletion belong to the owner.
 * A failed capture never rolls back or disguises the already completed upload. */
export async function captureUploadedImageDescription<Media extends MediaRecord>(
  { deps, media, principalId }: { deps: CaptureDeps; media: Media; principalId: string },
  optional: { signal?: AbortSignal | undefined } = {},
): Promise<MediaUploadResult<Media>> {
  const port = deps.imageDescription;
  if (!port) return { media };
  const skipped = skipReason({ media });
  if (skipped) return { media, descriptionCapture: { status: "skipped", reason: skipped } };
  const saveIfVersion = deps.mediaRepo.saveIfVersion?.bind(deps.mediaRepo);
  if (!saveIfVersion) return { media, descriptionCapture: { status: "failed", reason: "conditional-write-unavailable" } };
  let failure: FailureReason = "image-bytes-unavailable";
  try {
    checkCaptureCancellation(optional);
    await requireCapturePermission({ port, media, principalId, permission: "media.read" });
    await requireCapturePermission({ port, media, principalId, permission: "media.update" });
    const { bytes, observed } = await readObservedImage({ deps, media });
    const contentType = sniffContentType({ bytes });
    if (!contentType.startsWith("image/")) return { media, descriptionCapture: { status: "skipped", reason: "not-image" } };
    checkCaptureCancellation(optional);
    failure = "description-unavailable";
    const result = await port.describe({ bytes, contentType }, optional.signal ? { signal: optional.signal } : {});
    const description = checkedDescription({ result });
    checkCaptureCancellation(optional);
    await requireCapturePermission({ port, media, principalId, permission: "media.update" });
    checkCaptureCancellation(optional);
    failure = "metadata-write-unavailable";
    const expectedVersion = media.version;
    const record = { ...observed, description, version: expectedVersion + 1, updatedAt: nowIso({ clock: deps.clock }) };
    const { applied } = await saveIfVersion({ record, ifVersion: expectedVersion });
    if (!applied) throw new CaptureFailure({ reason: "version-conflict" });
    return { media: record, descriptionCapture: { status: "saved" } };
  } catch (error) {
    // Provider, authorization and storage diagnostics can contain credentials or private paths.
    // Only fixed codes cross the request boundary; the upload remains usable when capture fails.
    const reason = captureFailureReason({ error, fallback: failure, signal: optional.signal });
    return { media, descriptionCapture: { status: "failed", reason } };
  }
}
