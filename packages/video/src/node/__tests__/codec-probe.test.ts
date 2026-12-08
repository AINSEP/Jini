import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { createFfmpegVideoCodecProbe, type VideoAdapterOptions } from "../frames.js";
import { createVideoExtractionLock, runLowPriorityVideoProcess, type VideoProcessRunner } from "../process.js";
import { previewLimits, sniffFixtureVideo } from "./fixtures.js";

const QUICKTIME = new Uint8Array([0, 0, 0, 20, ...Buffer.from("ftypqt  "), 0, 0, 0, 0, ...Buffer.from("qt  ")]);
const BINARIES = async () => ({ ffmpeg: "/host/ffmpeg", ffprobe: "/host/ffprobe" });
const probeJson = (codec: string) => JSON.stringify({ format: { duration: "2", format_name: "mov,mp4" }, streams: [{ codec_type: "video", codec_name: codec, width: 64, height: 48 }] });

function makeProbe(options: VideoAdapterOptions, _optional: Record<string, never> = {}) {
  return createFfmpegVideoCodecProbe({ maxInputBytes: previewLimits.maxInputBytes, sniffContentType: sniffFixtureVideo }, options);
}

describe("ffprobe video codec adapter", () => {
  it("uses direct ffprobe with local inputs, reporting the actual codec rather than the declared MIME", async () => {
    // The ffmpeg probe reads the codec from the stream metadata, never from the declared MIME.
    const spawnProcess = vi.fn((_command: string, _args: readonly string[]) => {
      const child = Object.assign(new EventEmitter(), { pid: 123, stdout: new EventEmitter() });
      queueMicrotask(() => {
        child.stdout.emit("data", Buffer.from(probeJson("h264")));
        child.emit("close", 0);
      });
      return child as unknown as ChildProcess;
    });
    const setProcessPriority = vi.fn();
    const run: VideoProcessRunner = (required, options) => runLowPriorityVideoProcess({
      ...required, spawnProcess: spawnProcess as unknown as typeof spawn, setProcessPriority,
    }, options);
    const adapter = makeProbe({ findBinaries: BINARIES, runProcess: run }, {});
    expect(await adapter.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBe("h264");
    const hevcAdapter = makeProbe({ findBinaries: BINARIES, runProcess: async () => Buffer.from(probeJson("hevc")) }, {});
    expect(await hevcAdapter.probe({ bytes: QUICKTIME, contentType: "video/mp4" })).toBe("hevc");
    const vp9 = makeProbe({ findBinaries: BINARIES, runProcess: async () => Buffer.from(probeJson("vp9")) }, {});
    expect(await vp9.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBe("other");
    expect(spawnProcess).toHaveBeenCalledOnce();
    const [command, args] = spawnProcess.mock.calls[0]!;
    expect(command).toBe("/host/ffprobe");
    expect(args.slice(0, 2)).toEqual(["-v", "error"]);
    const whitelist = args.indexOf("-protocol_whitelist");
    expect(args.slice(whitelist, whitelist + 2)).toEqual(["-protocol_whitelist", "file"]);
    expect(setProcessPriority).toHaveBeenCalledExactlyOnceWith(123, osConstants.priority.PRIORITY_LOW);
    // Bytes that do not sniff as a supported container are never probed, whatever the label says.
    expect(await adapter.probe({ bytes: new Uint8Array([1, 2, 3]), contentType: "video/quicktime" })).toBeUndefined();
    expect(spawnProcess).toHaveBeenCalledOnce();
  });

  it("cleans up a failed probe, releases the lock, and leaves unknown metadata or binaries unreported", async () => {
    const controller = new AbortController();
    const lock = createVideoExtractionLock({});
    let input = "";
    const failing = makeProbe({ findBinaries: BINARIES, lock, runProcess: async (required, optional) => {
      input = required.args.at(-1) ?? "";
      expect(existsSync(input)).toBe(true);
      expect(optional.signal).toBe(controller.signal);
      expect(optional.timeoutMs).toBeGreaterThan(0);
      expect(optional.maxOutputBytes).toBeLessThanOrEqual(64 * 1024);
      throw new Error("canceled");
    } }, {});
    expect(await failing.probe({ bytes: QUICKTIME, contentType: "video/quicktime" }, { signal: controller.signal })).toBeUndefined();
    expect(input).not.toBe("");
    expect(existsSync(input)).toBe(false);
    const release = lock.tryAcquire({}, {});
    expect(release).toBeDefined();
    release?.();

    const unsupported = makeProbe({ findBinaries: BINARIES, runProcess: async () => Buffer.from('{"streams":[]}') }, {});
    expect(await unsupported.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBeUndefined();
    const missing = makeProbe({ findBinaries: async () => undefined }, {});
    expect(await missing.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBeUndefined();
  });
});

// Gap fill (cloud A3-4).
describe("ffmpeg codec probe edges", () => {
  // Mutation: map 'unknown' through NAMED_CODECS (would report "other").
  it("a video stream without a codec name stays unknown instead of being reported as another codec", async () => {
    const noName = JSON.stringify({ format: { duration: "2", format_name: "mov,mp4" }, streams: [{ codec_type: "video", width: 64, height: 48 }] });
    const adapter = makeProbe({ findBinaries: BINARIES, runProcess: async () => Buffer.from(noName) }, {});
    expect(await adapter.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBeUndefined();
  });

  // Mutation: ignore a refused lock (`if (!release) return undefined` removed) and probe anyway.
  it("a probe that finds the shared decoder lock busy answers unknown without discovering or running anything", async () => {
    const lock = createVideoExtractionLock({});
    const held = lock.tryAcquire({}, {});
    expect(typeof held).toBe("function");
    const touched: string[] = [];
    const adapter = makeProbe({ lock,
      findBinaries: async () => { touched.push("discover"); return BINARIES(); },
      runProcess: async () => { touched.push("run"); return Buffer.from(probeJson("h264")); } }, {});
    expect(await adapter.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBeUndefined();
    expect(touched).toEqual([]);
    held?.();
    // Once released, the same adapter probes normally.
    expect(await adapter.probe({ bytes: QUICKTIME, contentType: "video/quicktime" })).toBe("h264");
    expect(touched).toEqual(["discover", "run"]);
  });
});
