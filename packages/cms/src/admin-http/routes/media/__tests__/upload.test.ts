import { describeUploadOverLimit } from "@jini-ai/core/text";
import { describe, expect, it, vi } from "vitest";
import * as strictBase64 from "@jini-ai/core/contracts/site/strict-base64";
import { MediaConflictError, MediaValidationError, type MediaRecord } from "../../../../media/types.js";
import { uploadMedia } from "../../../../media/media-service.js";
import { isoBmffVideoBytes } from "../../../../media/__tests__/iso-bmff-fixture.js";
import { mediaUploadRoute, type MediaUploadInput } from "../upload.js";
import { fakeMedia, PRINCIPAL, recordingAuthorize, refusalOf, signal, WORKSPACE_ID } from "./helpers.js";

/** @file POST a new upload: body checks first (400s), then media.upload on the type, decode, store, record, report, describe. */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString("base64");
const BODY = { filename: "a.png", contentType: "image/png", dataBase64: PNG };
const FIELDS = { kind: "media", filename: "a.png", contentType: "image/png", dataBase64: PNG, alt: undefined, caption: undefined, credit: undefined };

function deps(log: string[] = [], options: { fail?: unknown; stored?: MediaRecord } = {}) {
  return {
    workspaceId: WORKSPACE_ID,
    maxJsonUploadBytes: Number.MAX_SAFE_INTEGER,
    outwardErrorMessage: ({ error }: { error: Error }) => error.message,
    storeUpload: async (input: MediaUploadInput) => {
      log.push(`store:${input.kind}:${input.filename}:${input.contentType}:${input.bytes.byteLength}:${input.alt}:${input.caption}:${input.credit}:${input.createdByPrincipal}`);
      if (options.fail !== undefined) throw options.fail;
      return { media: options.stored ?? fakeMedia({ id: "m-9" }) };
    },
    recordContentType: async ({ sha256, contentType }: { sha256: string; contentType: string }) => { log.push(`record:${sha256.slice(0, 2)}:${contentType}`); },
    onUploaded: ({ actorId, kind, contentType, byteLength }: { actorId: string; kind: string; contentType: string; byteLength: number }) => { log.push(`uploaded:${actorId}:${kind}:${contentType}:${byteLength}`); },
    describeStored: async (input: { media: MediaRecord; contentType: string; byteLength: number }) => {
      log.push(`describe:${input.media.id}:${input.contentType}:${input.byteLength}`);
      return { media: { id: input.media.id } } as never;
    },
  };
}

function parse(body: unknown) {
  return mediaUploadRoute.parse({ body, query: {}, params: {} });
}

function run(fields: unknown, d = deps(), authorize = recordingAuthorize().authorize) {
  return mediaUploadRoute.handle({ input: { fields } as never, deps: d, context: PRINCIPAL, authorize }, { signal });
}

describe("mediaUploadRoute", () => {
  it.each([16, 17])("JSON payload one decoded byte over budget %i never reaches the decoder or writer", async (limitBytes) => {
    const log: string[] = [];
    const d = { ...deps(log), maxJsonUploadBytes: limitBytes };
    const bytes = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(limitBytes - 16)]);
    const decode = vi.spyOn(strictBase64, "decodeStrictBase64");
    try {
      expect(await run({ ...FIELDS, dataBase64: bytes.toString("base64") }, d)).toEqual({ ok: true, value: { media: { id: "m-9" } } });
      decode.mockClear();
      log.length = 0;
      const dataBase64 = Buffer.concat([bytes, Buffer.from([0])]).toString("base64");
      expect(await refusalOf(() => run({ ...FIELDS, dataBase64 }, d))).toEqual({ status: 400, body: {
        error: describeUploadOverLimit({ fileBytes: limitBytes + 1, limitBytes }), code: "MEDIA_UPLOAD_TOO_LARGE", fileBytes: limitBytes + 1, limitBytes,
      } });
      expect(decode).not.toHaveBeenCalled();
      expect(log).toEqual([]);
    } finally { decode.mockRestore(); }
  });

  it("upload returns the original media with a safe conversion notice", async () => {
    const stored = fakeMedia({ id: "original-video" });
    const d = { ...deps(), storeUpload: async () => ({ media: stored, conversionNotice: "web-copy-unavailable" as const }) };
    expect(await run(FIELDS, d)).toStrictEqual({
      ok: true, value: { media: { id: stored.id }, conversionNotice: "web-copy-unavailable" },
    });
  });

  it("preserves a skipped capture beside the independent conversion notice", async () => {
    const stored = fakeMedia({ id: "original-video" });
    const d = { ...deps(), storeUpload: async () => ({ media: stored, conversionNotice: "web-copy-unavailable" as const,
      descriptionCapture: { status: "skipped", reason: "not-image" } as const,
    }) };
    expect(await run(FIELDS, d)).toStrictEqual({ ok: true, value: { media: { id: stored.id },
      conversionNotice: "web-copy-unavailable", descriptionCapture: { status: "skipped", reason: "not-image" },
    } });
  });

  it("successful and non-video uploads omit conversionNotice", async () => {
    const video = { ...FIELDS, filename: "a.mp4", contentType: "video/mp4", dataBase64: Buffer.from("000000186674797069736f6d0000000069736f6d6d703432", "hex").toString("base64") };
    for (const fields of [video, FIELDS]) {
      const result = await run(fields);
      expect(result).toStrictEqual({ ok: true, value: { media: { id: "m-9" } } });
      if (!result.ok) throw new Error("expected upload success");
      expect(result.value).not.toHaveProperty("conversionNotice");
    }
  });

  it("omits an arbitrary conversion notice without changing the projected media", async () => {
    const stored = fakeMedia({ id: "original-video" });
    const d = { ...deps(), storeUpload: async () => ({ media: stored, conversionNotice: "/tmp/x provider said …" as never }) };
    const result = await run(FIELDS, d);
    expect(result).toStrictEqual({ ok: true, value: { media: { id: stored.id } } });
    if (!result.ok) throw new Error("expected upload success");
    expect(result.value).not.toHaveProperty("conversionNotice");
  });

  it("keeps the method, path and 201", () => {
    expect(mediaUploadRoute.method).toBe("post");
    expect(mediaUploadRoute.path).toBe("/api/admin/v1/workspaces/:workspaceId/media");
    expect(mediaUploadRoute.successStatus).toBe(201);
  });

  it("parses the fields, with media as the default kind and null metadata as absent", () => {
    expect(parse(BODY)).toEqual({ ok: true, value: { fields: FIELDS } });
    expect(parse({ ...BODY, kind: "document", contentType: undefined, alt: null, caption: "c", credit: "d" })).toEqual({ ok: true, value: { fields: { ...FIELDS, kind: "document", contentType: "", alt: "", caption: "c", credit: "d" } } });
  });

  it.each([
    [undefined, "filename, contentType, and dataBase64 are required"],
    [{ ...BODY, filename: 3 }, "filename, contentType, and dataBase64 are required"],
    [{ ...BODY, contentType: "" }, "filename, contentType, and dataBase64 are required"],
    [{ ...BODY, dataBase64: "" }, "filename, contentType, and dataBase64 are required"],
    [{ ...BODY, kind: "video" }, "invalid media kind"],
    [{ ...BODY, alt: 5 }, "media.alt must be a string or null, got number"],
  ])("refuses body %j in parse with the flat 400", async (body, error) => {
    expect(await refusalOf(async () => { const parsed = parse(body); if (!parsed.ok) throw new Error("unexpected parse failure"); return mediaUploadRoute.handle({ input: parsed.value, deps: deps(), context: PRINCIPAL, authorize: recordingAuthorize().authorize }, { signal }); })).toEqual({ status: 400, body: { error } });
  });

  it("asks media.upload on the media type (no entity id) before decoding; a denial stores nothing", async () => {
    const log: string[] = [];
    const recorder = recordingAuthorize(["media.upload"]);
    await expect(run({ ...FIELDS, dataBase64: "@@@" }, deps(log), recorder.authorize)).rejects.toThrow("denied media.upload");
    expect(recorder.calls).toStrictEqual([{ permission: "media.upload", entityType: "media" }]);
    expect(log).toEqual([]);
  });

  it("refuses invalid base64 and an over-long document payload with the flat 400 before storing", { timeout: 20_000 }, async () => {
    const log: string[] = [];
    expect(await refusalOf(() => run({ ...FIELDS, dataBase64: "@@@" }, deps(log)))).toEqual({ status: 400, body: { error: "dataBase64 is not valid base64" } });
    const huge = "A".repeat(4 * Math.ceil((100 * 1024 * 1024) / 3) + 4);
    expect(await refusalOf(() => run({ ...FIELDS, kind: "document", filename: "a.txt", dataBase64: huge }, deps(log)))).toMatchObject({ status: 400, body: { error: "document exceeds the 100 MiB limit", code: "MEDIA_UPLOAD_TOO_LARGE" } });
    expect(log).toEqual([]);
  });

  it("stores the sniffed media type, records it, reports the upload and describes it", async () => {
    const log: string[] = [];
    expect(await run({ ...FIELDS, contentType: "image/jpeg", alt: "A" }, deps(log))).toEqual({ ok: true, value: { media: { id: "m-9" } } });
    expect(log).toEqual([
      `store:media:a.png:image/png:16:A:undefined:undefined:${PRINCIPAL.id}`, "record:ff:image/png",
      `uploaded:${PRINCIPAL.id}:media:image/png:16`, "describe:m-9:image/png:16",
    ]);
  });

  it("types a document by its filename and records no sniffed type", async () => {
    const log: string[] = [];
    const text = Buffer.from("# hi").toString("base64");
    await run({ ...FIELDS, kind: "document", filename: "notes.md", contentType: "", dataBase64: text }, deps(log));
    expect(log).toEqual([`store:document:notes.md:text/markdown:4:undefined:undefined:undefined:${PRINCIPAL.id}`, `uploaded:${PRINCIPAL.id}:document:text/markdown:4`, "describe:m-9:text/markdown:4"]);
  });

  it("maps a slug race to 409 and a validation error to 400 (own messages); anything else is rethrown", async () => {
    expect(await refusalOf(() => run(FIELDS, deps([], { fail: new MediaConflictError({ message: "slug taken" }) })))).toEqual({ status: 409, body: { error: "slug taken" } });
    expect(await refusalOf(() => run(FIELDS, deps([], { fail: new MediaValidationError({ message: "too big" }) })))).toEqual({ status: 400, body: { error: "too big" } });
    const boom = new Error("disk gone");
    await expect(run(FIELDS, deps([], { fail: boom }))).rejects.toBe(boom);
  });

  it("fails closed on a mount without an authorizer or principal (wiring bugs)", async () => {
    await expect(mediaUploadRoute.handle({ input: { fields: FIELDS } as never, deps: deps(), context: PRINCIPAL })).rejects.toThrow(/no authorizer/);
    await expect(mediaUploadRoute.handle({ input: { fields: FIELDS } as never, deps: deps(), authorize: recordingAuthorize().authorize })).rejects.toThrow(/no authenticated principal/);
  });

  describe("typed size refusals", () => {
    // The real CMS byte checks refuse before touching any repository, so no store deps are needed.
    const realStore = (optional: Parameters<typeof uploadMedia>[1]) => ({ ...deps(), storeUpload: (input: MediaUploadInput) =>
      uploadMedia({ deps: {} as never, input: { ...input, workspaceId: WORKSPACE_ID } }, optional) });
    const MOV = isoBmffVideoBytes("qt  ");

    it("carries the static code and both sizes for a base-cap refusal, keeping the 400 and the plain sentence", async () => {
      const refusal = await refusalOf(() => run(FIELDS, realStore({ maxUploadBytes: 4, maxVideoUploadBytes: 64 })));
      expect(refusal).toEqual({ status: 400, body: { error: describeUploadOverLimit({ fileBytes: 16, limitBytes: 4 }), code: "MEDIA_UPLOAD_TOO_LARGE", fileBytes: 16, limitBytes: 4 } });
    });

    it("carries the video cap for a video refusal", async () => {
      const video = { ...FIELDS, filename: "clip.mov", contentType: "video/quicktime", dataBase64: MOV.toString("base64") };
      const refusal = await refusalOf(() => run(video, realStore({ maxUploadBytes: 4096, maxVideoUploadBytes: 8 })));
      expect(refusal).toMatchObject({ status: 400, body: { code: "MEDIA_UPLOAD_TOO_LARGE", fileBytes: MOV.byteLength, limitBytes: 8 } });
    });

    it("carries the decoded size for the early document payload check", { timeout: 20_000 }, async () => {
      const huge = "A".repeat(4 * Math.ceil(100 * 1024 * 1024 / 3) + 4);
      expect(await refusalOf(() => run({ ...FIELDS, kind: "document", filename: "a.txt", dataBase64: huge }))).toEqual({ status: 400, body: {
        error: "document exceeds the 100 MiB limit", code: "MEDIA_UPLOAD_TOO_LARGE", fileBytes: huge.length / 4 * 3, limitBytes: 100 * 1024 * 1024 } });
    });

    it("honors the host document limit even when padding gives both payloads the same encoded length", async () => {
      const log: string[] = [];
      const host = { ...deps(log), maxDocumentBytes: 4 };
      const fields = { ...FIELDS, kind: "document" as const, filename: "a.txt" };
      const allowed = await run({ ...fields, dataBase64: Buffer.from("four").toString("base64") }, host);
      expect(allowed).toEqual({ ok: true, value: { media: { id: "m-9" } } });
      expect(await refusalOf(() => run({ ...fields, dataBase64: Buffer.from("fives").toString("base64") }, host))).toMatchObject({
        status: 400, body: { code: "MEDIA_UPLOAD_TOO_LARGE", fileBytes: 5, limitBytes: 4 },
      });
      expect(log.filter(entry => entry.startsWith("store:"))).toHaveLength(1);
    });

    it("leaves forbidden-type, invalid-payload and arbitrary validation refusals unlabelled", async () => {
      expect(await refusalOf(() => run(FIELDS, realStore({ allowedMimeTypes: new Set(["image/gif"]) })))).toEqual({ status: 400, body: { error: "content type 'image/png' is not allowed for upload" } });
      expect(await refusalOf(() => run({ ...FIELDS, dataBase64: "@@@" }))).toEqual({ status: 400, body: { error: "dataBase64 is not valid base64" } });
      expect(await refusalOf(() => run(FIELDS, deps([], { fail: new MediaValidationError({ message: "batch has too many files" }) })))).toEqual({ status: 400, body: { error: "batch has too many files" } });
    });
  });
});

it("reports precise decoded bytes for padded document payloads refused before storage", { timeout: 20_000 }, async () => {
  const partial = "A".repeat(4 * Math.ceil(104_857_600 / 3) + 2);
  for (const [lastTwo, fileBytes] of [["A=", 104_857_604], ["==", 104_857_603]] as const) {
    const writes: string[] = [];
    expect(await refusalOf(() => run({
      ...FIELDS, kind: "document", filename: "oversized.txt", dataBase64: partial + lastTwo,
    }, deps(writes)))).toStrictEqual({ status: 400, body: {
      error: "document exceeds the 100 MiB limit", code: "MEDIA_UPLOAD_TOO_LARGE", fileBytes, limitBytes: 104_857_600,
    } });
    expect(writes).toEqual([]);
  }
});
