import { describe, expect, it } from "vitest";
import type {
  AdminMediaDto, AdminMediaEnvelope, AdminMediaKind, AdminMediaListEnvelope, AdminMediaStatus, MediaProvenance,
} from "@jini-ai/core/contracts/site/cms-media";

import { MediaValidationError, type MediaKind, type MediaStatus } from "../../../media/types.js";
import { toAdminMediaListResponse, toAdminMediaResponse } from "../media.js";
import { mediaIdParam } from "../../routes/media/shared.js";
import { fakeMedia, fakeMediaDto } from "../../routes/media/__tests__/helpers.js";

/**
 * @file rv1123e K1 migration: the media wire DTOs are declared once in neutral Core (the admin client
 * consumes the same declarations); CMS keeps only the serialization, called with object arguments.
 */
/** Mutual assignability, checked by the compiler: `true` only when each side accepts the other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

describe("media wire DTOs", () => {
  it("admin media returns a stored description and omits a missing one", () => {
    const described = toAdminMediaResponse({
      media: fakeMedia({ description: "An amber lighthouse above the sea." }),
      contentType: "image/png", publicUrl: "/m/hero/public", byteSize: 1234,
    });
    expect(described.description).toBe("An amber lighthouse above the sea.");
    const undescribed = toAdminMediaResponse({
      media: fakeMedia(), contentType: "image/png", publicUrl: "/m/hero/public", byteSize: 1234,
    });
    expect(undescribed).not.toHaveProperty("description");
  });

  it("serializes through object arguments into the Core shapes", () => {
    const media = fakeMedia();
    const dto: AdminMediaDto = toAdminMediaResponse({ media, contentType: "image/test+ff", publicUrl: "/m/hero/public", byteSize: 1234 });
    expect(dto).toEqual(fakeMediaDto());
    const list: AdminMediaListEnvelope = toAdminMediaListResponse({
      media: [media], contentTypesBySha256: new Map(), publicUrlsById: new Map(), byteSizesBySha256: new Map(),
    });
    const envelope: AdminMediaEnvelope = { media: list.media[0]! };
    expect(envelope.media).toEqual({ ...fakeMediaDto(), contentType: null, publicUrl: null, byteSize: null });
    expect(mediaIdParam({ params: {} })).toBe("");
    expect(mediaIdParam({ params: { mediaId: "a1" } })).toBe("a1");
  });

  it("keeps Core's restated unions identical to the media record types they mirror", () => {
    // Core cannot import CMS, so it restates these unions; a drift on either side fails `tsc` here.
    const parity: [Same<AdminMediaStatus, MediaStatus>, Same<AdminMediaKind, MediaKind>, Same<AdminMediaDto["status"], MediaStatus>] = [true, true, true];
    expect(parity).toEqual([true, true, true]);
  });
});

it("returns generation provenance separately from the actor and editorial text", () => {
  const media = fakeMedia({ createdBy: "staff-3", caption: "Caption model", credit: "Credit provider",
    description: "Assistant prose", source: { sha256: "a".repeat(64), provenance: {
      kind: "generated", model: "image-model/v2", provider: "image-vendor", path: "generated/cover.png",
    } } });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).toMatchObject({ createdBy: "staff-3", caption: "Caption model", credit: "Credit provider",
    description: "Assistant prose", provenance: {
      kind: "generated", model: "image-model/v2", provider: "image-vendor", path: "generated/cover.png",
    } });
  expect(dto).not.toHaveProperty("source");
});

it.each([
  { kind: "generated" },
  { kind: "upload" },
  { kind: "upload", path: "uploads/cover.png" },
  { kind: "picked-folder", path: "photos/cover.png" },
] satisfies MediaProvenance[])("preserves recorded origin %j without inventing a model or provider", provenance => {
  const media = fakeMedia({ source: { sha256: "a".repeat(64), provenance } });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).toHaveProperty("provenance", provenance);
  expect(dto.provenance).not.toHaveProperty("model");
  expect(dto.provenance).not.toHaveProperty("provider");
});

it("redacts imported URL credentials on the admin wire without changing stored provenance", () => {
  const provenance: MediaProvenance = { kind: "url", url: "https://user:password@example.test/cover.png?token=secret#private" };
  const media = fakeMedia({ source: { sha256: "a".repeat(64), provenance } });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).toHaveProperty("provenance", { kind: "url", url: "https://example.test/cover.png" });
  expect(media.source.provenance).toEqual(provenance);
  expect(JSON.stringify(dto)).not.toMatch(/password|token|secret|private/);
});

it("projects generated provenance through the allowlist rather than leaking extra stored fields", () => {
  const provenance = { kind: "generated" as const, provider: "vendor", model: "model",
    prompt: "Private generation prompt", apiKey: "secret-key" };
  const media = fakeMedia({ source: { sha256: "a".repeat(64), provenance } });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).toHaveProperty("provenance", { kind: "generated", provider: "vendor", model: "model" });
  expect(JSON.stringify(dto)).not.toMatch(/prompt|Private generation|apiKey|secret-key/);
  expect(media.source.provenance).toEqual(provenance);
});

it.each([
  { kind: "picked-folder", path: "/Users/private/cover.png" },
  { kind: "upload", path: "photos/%2e%2e/private.png" },
  { kind: "url", url: "file:///Users/private/cover.png" },
  { kind: "generated", provider: "vendor\nsecret" },
] satisfies MediaProvenance[])("omits unsafe legacy provenance %j while keeping the asset readable", provenance => {
  const media = fakeMedia({ source: { sha256: "a".repeat(64), provenance } });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).toEqual({ ...fakeMediaDto({ source: { sha256: "a".repeat(64) } }),
    contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).not.toHaveProperty("provenance");
});

it("does not infer provenance from legacy editorial fields", () => {
  const media = fakeMedia({ caption: "Generated using caption-model", credit: "Generated by credit-provider" });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).not.toHaveProperty("provenance");
  expect(dto.caption).toBe(media.caption);
  expect(dto.credit).toBe(media.credit);
});

it.each([null, false, 0, ""])("does not relabel malformed legacy origin %j as an upload", provenance => {
  const media = fakeMedia();
  // Historical serialized rows can violate today's TypeScript shape; exercise that read boundary.
  Object.assign(media.source, { provenance });
  const dto = toAdminMediaResponse({ media, contentType: "image/png", publicUrl: null, byteSize: 8 });
  expect(dto).not.toHaveProperty("provenance");
  expect(dto).toEqual({ ...fakeMediaDto(), contentType: "image/png", publicUrl: null, byteSize: 8 });
});

it("list responses keep distinct actors and generators for assets sharing the same blob", () => {
  const sha256 = "b".repeat(64);
  const media = [
    fakeMedia({ id: "one", createdBy: "actor-one", source: { sha256, provenance: { kind: "generated", provider: "vendor-one", model: "model-one" } } }),
    fakeMedia({ id: "two", createdBy: "actor-two", source: { sha256, provenance: { kind: "upload" } } }),
  ];
  const dto = toAdminMediaListResponse({ media, contentTypesBySha256: new Map([[sha256, "image/png"]]),
    publicUrlsById: new Map(), byteSizesBySha256: new Map([[sha256, 8]]) });
  expect(dto.media.map(row => ({ id: row.id, createdBy: row.createdBy, sha256: row.sha256, provenance: row.provenance })))
    .toEqual([
      { id: "one", createdBy: "actor-one", sha256, provenance: { kind: "generated", provider: "vendor-one", model: "model-one" } },
      { id: "two", createdBy: "actor-two", sha256, provenance: { kind: "upload" } },
    ]);
});

it("preserves a verified video codec and distinguishes a zero-byte blob from an unmeasured one", () => {
  const media = fakeMedia({ id: "vid-1", kind: undefined, originalFilename: undefined, createdBy: undefined,
    source: { sha256: "c".repeat(64), videoCodec: "h264" } });
  const list = toAdminMediaListResponse({
    media: [media], contentTypesBySha256: new Map([["c".repeat(64), "video/mp4"]]),
    publicUrlsById: new Map([["vid-1", "/media/vid-1"]]), byteSizesBySha256: new Map([["c".repeat(64), 0]]),
  });
  expect(list.media).toEqual([expect.objectContaining({
    id: "vid-1", kind: "media", originalFilename: null, createdBy: null, videoCodec: "h264",
    contentType: "video/mp4", publicUrl: "/media/vid-1", byteSize: 0,
  })]);
});

it("derives a private document's MIME and display name without publishing its blob URL", () => {
  const media = fakeMedia({ kind: "document", title: "Board minutes", originalFilename: "upload.PDF" });
  expect(toAdminMediaResponse({ media, contentType: "image/png", publicUrl: "/media/unsafe", byteSize: 367 }))
    .toMatchObject({ kind: "document", originalFilename: "upload.PDF", displayFilename: "Board minutes.PDF",
      contentType: "application/pdf", publicUrl: null, byteSize: 367 });
});

it("rejects a document row with no filename instead of guessing a content type", () => {
  const media = fakeMedia({ kind: "document", originalFilename: null });
  expect(() => toAdminMediaResponse({ media, contentType: "application/pdf", publicUrl: null, byteSize: 367 }))
    .toThrow(new MediaValidationError({ message: "document filename must be a plain filename of at most 255 characters" }));
});
