import { nowIso as kernelNowIso, type UUID } from "@jini-ai/core/primitives";
import { assertEntityLive } from "../core/entity-liveness.js";
import { describeMediaHtmlAttributeError, parseMediaHtmlAttributes } from "./html-attributes.js";
import { assertFocalPointImage, parseMediaFocalPoint } from "./focal-point.js";
import type { UpdateMediaMetadataInput, UpdateMediaMetadataRequired } from "./media-service.js";
import { assertDescriptionWithinLimit, MEDIA_MAX_SLUG_LENGTH } from "./metadata-fields.js";
import type { MediaRepoPort } from "./ports.js";
import { isValidMediaSlugFormat } from "./slug.js";
import { MediaConflictError, MediaNotFoundError, MediaValidationError, MediaVersionConflictError, type MediaRecord } from "./types.js";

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
  { existing, input, slug, htmlAttributes }: { existing: MediaRecord; input: UpdateMediaMetadataRequired["input"]; slug: string; htmlAttributes: string | null },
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
  };
}

/** Independent field validation is shared by unconditional and version-guarded edits. */
function assertMetadataEditsValid({ input }: { input: UpdateMediaMetadataInput }, _optional = {}): void {
  if (input.width !== undefined && input.width !== null) assertPositiveIntegerOrThrow(input.width, "width");
  if (input.height !== undefined && input.height !== null) assertPositiveIntegerOrThrow(input.height, "height");
  assertDescriptionWithinLimit(input.description);
}

function assertCaptionFields(captions: NonNullable<MediaRecord["captions"]>): void {
  if (typeof captions.assetId !== "string" || !captions.assetId.trim()
      || typeof captions.srclang !== "string" || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(captions.srclang.trim())
      || (captions.label != null && typeof captions.label !== "string")) {
    throw new MediaValidationError({ message: "Choose a WebVTT caption file and enter a language tag such as en or pt-BR." });
  }
}

/** Check the submitted reference before the same compare-and-set as the other fields. */
async function resolveCaptionEdit({ deps, input }: UpdateMediaMetadataRequired, video: MediaRecord): Promise<MediaRecord["captions"]> {
  const { captions, workspaceId } = input;
  if (captions == null) return captions;
  assertCaptionFields(captions);
  const track = await deps.mediaRepo.findById({ workspaceId, id: captions.assetId.trim() });
  if (!track || track.id === video.id || track.status !== "active" || track.kind === "document" || track.source.private) {
    throw new MediaValidationError({ message: "Choose an active WebVTT caption file from the media library." });
  }
  if (!deps.readContentType) throw new MediaValidationError({ message: "Caption files cannot be verified by this media library." });
  await assertCaptionTypes({ readContentType: deps.readContentType, video, track });
  return { assetId: track.id, srclang: captions.srclang.trim(), label: captions.label?.trim() || null };
}

async function assertCaptionTypes({ readContentType, video, track }: {
  readContentType: NonNullable<UpdateMediaMetadataRequired["deps"]["readContentType"]>;
  video: MediaRecord; track: MediaRecord;
}): Promise<void> {
  const [videoType, trackType] = await Promise.all([
    readContentType({ sha256: video.source.sha256 }),
    readContentType({ sha256: track.source.sha256 }),
  ]);
  if (video.kind === "document" || video.source.private || !videoType?.startsWith("video/") || trackType !== "text/vtt") {
    throw new MediaValidationError({ message: "Captions require a video and a WebVTT caption file." });
  }
}

function matchesMetadata({ current, edited }: { current: MediaRecord; edited: MediaRecord }): boolean {
  const keys = ["title", "slug", "alt", "caption", "credit", "description", "width", "height", "cssClass", "htmlAttributes"] as const;
  return keys.every(key => current[key] === edited[key])
    && matchesCaptions(current.captions, edited.captions)
    && matchesFocalPoints(current.focalPoint, edited.focalPoint);
}

function matchesFocalPoints(current: MediaRecord["focalPoint"], edited: MediaRecord["focalPoint"]): boolean {
  return current?.x === edited?.x && current?.y === edited?.y;
}

function matchesCaptions(current: MediaRecord["captions"], edited: MediaRecord["captions"]): boolean {
  if (current == null || edited == null) return current == null && edited == null;
  const currentLabel = current.label ?? null;
  const editedLabel = edited.label ?? null;
  return current.assetId === edited.assetId && current.srclang === edited.srclang && currentLabel === editedLabel;
}

async function resolveFocalPointEdit({ deps, input }: UpdateMediaMetadataRequired, media: MediaRecord): Promise<MediaRecord["focalPoint"]> {
  const point = parseMediaFocalPoint(input.focalPoint);
  // Clearing legacy metadata is valid even if the image bytes are unavailable.
  if (!point) return point;
  const contentType = media.source.contentType ?? await deps.readContentType?.({ sha256: media.source.sha256 });
  assertFocalPointImage(point, media.kind === "document" ? null : contentType);
  return point;
}

/** Reads the asset, validates every edit against it and builds the next record (no write). */
export async function buildMetadataEdit(required: UpdateMediaMetadataRequired): Promise<{ media: MediaRecord; changed: boolean }> {
  const { deps, input } = required;
  const existing = await deps.mediaRepo.findById({ workspaceId: input.workspaceId, id: input.id });
  if (!existing) throw new MediaNotFoundError({ message: `media '${input.id}' was not found` });
  assertEntityLive({ entityType: "media", entityId: input.id, state: existing.status === "trashed" ? "trashed" : "live" });
  if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
    throw new MediaVersionConflictError({ id: input.id }, { currentVersion: existing.version });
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
  const captions = await resolveCaptionEdit(required, existing);
  const fields = applyMetadataEdits({ existing, input, slug, htmlAttributes });
  const focalPoint = await resolveFocalPointEdit(required, existing);
  const edited = {
    ...fields,
    // Omitted fields stay untouched so a metadata patch cannot clear another edit.
    ...(captions === undefined ? {} : { captions }),
    ...(focalPoint === undefined ? {} : { focalPoint }),
  };
  if (matchesMetadata({ current: existing, edited })) return { media: existing, changed: false };
  return { media: { ...edited, updatedAt: kernelNowIso({ clock: deps.clock }), version: existing.version + 1 }, changed: true };
}
