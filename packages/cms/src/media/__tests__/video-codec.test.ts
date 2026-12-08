import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { VideoCodecProbePort } from "@jini-ai/core/contracts/site/cms-media";
import { uploadMedia } from "../media-service.js";
import { replaceMediaFile, type MediaFileReplacementRepoPort } from "../replace-media-file.js";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryMediaRepo } from "../repo.memory.js";
import { InMemoryBlobStore } from "../blob-store.memory.js";
import { toAdminMediaResponse } from "../../admin-http/http/media.js";
import { isoBmffVideoBytes } from "./iso-bmff-fixture.js";

/** @file Video codec hint: recorded only from a confirmed probe of the bytes, never from MIME or container. */

const QUICKTIME = isoBmffVideoBytes("qt  ");

function fixture() {
  let ids = 0;
  const mediaRepo: MediaFileReplacementRepoPort = Object.assign(new InMemoryMediaRepo({}), {
    replaceFileIfVersion: async () => ({ applied: true }),
    saveRenditionIfSource: async () => ({ applied: true }),
  });
  const blobStore = new InMemoryBlobStore();
  const assetBlobRepo = new InMemoryAssetBlobRepo({});
  const base = { createHash, clock: { nowMs: () => Date.parse("2026-11-25T00:00:00Z") }, idGen: { newId: () => `id-${++ids}` }, blobStore };
  return {
    uploadDeps: { ...base, mediaRepo, blobRepo: assetBlobRepo, renditionRepo: new InMemoryAssetRenditionRepo({}) },
    replaceDeps: { ...base, workspaceId: "ws", mediaRepo, assetBlobRepo },
  };
}

const uploadQuickTime = (probe: VideoCodecProbePort, optional: { signal?: AbortSignal } = {}) => uploadMedia({ deps: fixture().uploadDeps, input: {
  workspaceId: "ws", filename: "clip.mov", contentType: "video/quicktime", bytes: QUICKTIME, createdByPrincipal: "owner" } }, { videoCodecProbe: probe, ...optional });
const describe1 = (media: Parameters<typeof toAdminMediaResponse>[0]["media"]) => toAdminMediaResponse({ media, contentType: "video/quicktime", publicUrl: null, byteSize: null });

describe("video codec hint", () => {
  it("confirmed HEVC is recorded and a QuickTime container alone is not HEVC", async () => {
    const seen: string[] = [];
    const hevc = await uploadQuickTime({ probe: async ({ bytes, contentType }) => { seen.push(`${contentType}:${bytes.byteLength}`); return "hevc"; } });
    expect(hevc.media.source.videoCodec).toBe("hevc");
    expect(describe1(hevc.media).videoCodec).toBe("hevc");
    expect(seen).toEqual([`video/quicktime:${QUICKTIME.byteLength}`]);

    const unknown = await uploadQuickTime({ probe: async () => undefined });
    expect("videoCodec" in unknown.media.source).toBe(false);
    expect("videoCodec" in describe1(unknown.media)).toBe(false);
  });

  it("unsupported or aborted probing leaves the codec unknown without changing accepted bytes", async () => {
    const thrown = await uploadQuickTime({ probe: async () => { throw new Error("probe crashed"); } });
    expect("videoCodec" in thrown.media.source).toBe(false);
    expect(thrown.media.source.sha256).toBe(createHash("sha256").update(QUICKTIME).digest("hex"));

    const controller = new AbortController();
    controller.abort();
    const signals: (AbortSignal | undefined)[] = [];
    const aborted = await uploadQuickTime({ probe: async (_r, { signal } = {}) => { signals.push(signal); throw new Error("canceled"); } }, { signal: controller.signal });
    expect(signals).toEqual([controller.signal]);
    expect("videoCodec" in aborted.media.source).toBe(false);
  });

  it("a replacement records the codec of the new bytes only", async () => {
    const f = fixture();
    const { media } = await uploadMedia({ deps: f.uploadDeps, input: { workspaceId: "ws", filename: "a.mov", contentType: "video/quicktime", bytes: QUICKTIME, createdByPrincipal: "o" } }, { videoCodecProbe: { probe: async () => "hevc" } });
    const next = isoBmffVideoBytes("M4V ");
    const replaced = await replaceMediaFile({ deps: f.replaceDeps, media, bytes: next, contentType: "video/x-m4v", principalId: "o" }, { videoCodecProbe: { probe: async () => "h264" } });
    expect(replaced?.source.videoCodec).toBe("h264");
    const failed = await replaceMediaFile({ deps: f.replaceDeps, media, bytes: next, contentType: "video/x-m4v", principalId: "o" }, { videoCodecProbe: { probe: async () => { throw new Error("x"); } } });
    expect(failed && "videoCodec" in failed.source).toBe(false);
  });
});
