import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import filesystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, vi } from "vitest";
import { createStagedFileAdapter } from "@jini-ai/platform/fs";
import { sniffFixtureVideo } from "./fixtures.js";
import { createVideoExtractionLock, findVideoBinaries, runLowPriorityVideoProcess } from "../index.js";
import { buildVideoTranscodeArgs, createFfmpegMediaTranscoder } from "../transcode.js";
import type { VideoBinaryFinder, VideoProcessRunner } from "../index.js";

vi.mock("node:fs/promises", async importOriginal => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, readFile: vi.fn(original.readFile), rm: vi.fn(original.rm) };
});

const BINARIES = { ffmpeg: "/usr/bin/ffmpeg", ffprobe: "/usr/bin/ffprobe" };
const MESSAGES = {
  unavailable: "Video conversion needs ffmpeg on this computer.",
  busy: "Another video is being converted right now. Try again when it finishes.",
  "too-large": "This video is too large to convert.",
  timeout: "Video conversion took too long and was stopped.",
  canceled: "Video conversion was canceled.",
  invalid: "This video could not be converted. The file may be damaged or in a format that cannot be read.",
};
const directories: string[] = [];
async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "transcode-test-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))); });

const mp4 = () => { const bytes = new Uint8Array(32); bytes.set([0, 0, 0, 16], 0); bytes.set(Buffer.from("ftypisom"), 4); return bytes; };
// A stand-in for the host's byte sniffer: only the ftyp box counts as MP4, so no CMS code is needed here.
const sniffContentType = ({ bytes }: { bytes: Uint8Array }): string | undefined =>
  Buffer.from(bytes.subarray(4, 8)).toString("latin1") === "ftyp" ? "video/mp4" : undefined;
const noRun: VideoProcessRunner = async () => { throw new Error("must not run"); };
const lockOf = (free = true) => ({ tryAcquire: () => (free ? () => undefined : undefined) });

function deps(overrides: Partial<Parameters<typeof createFfmpegMediaTranscoder>[0]> = {}, { realEncoderDiscovery = false } = {}): Parameters<typeof createFfmpegMediaTranscoder>[0] {
  return {
    findBinaries: async () => BINARIES, lock: lockOf(), sniffContentType,
    maxInputBytes: 1024, messages: MESSAGES, env: { PATH: "/usr/bin" },
    sealStagedFile: createStagedFileAdapter({ filesystem, sniffContentType, withTempRoot: async () => { throw new Error("unused"); } }).sealStagedFile,
    ...overrides,
    ...(!realEncoderDiscovery ? { runProcess: withSoftwareEncoder(overrides.runProcess ?? noRun) } : {}),
  };
}
const withSoftwareEncoder = (run: VideoProcessRunner): VideoProcessRunner =>
  (command, options) => command.args.includes('-encoders')
    ? Promise.resolve(Buffer.from(' V..... libx264 H.264'))
    : run(command, options);

const request = { input: mp4(), target: "mp4-h264-aac-faststart" } as const;

test.each([
  [['h264_mf', 'h264_videotoolbox', 'libx264'], 'libx264', ['-crf', '23']],
  [['h264_mf', 'h264_videotoolbox'], 'h264_videotoolbox', ['-allow_sw', '1']],
  [['h264_mf'], 'h264_mf', ['-b:v', '4M']],
] as const)('encoder discovery selects %j by preference, and is cached for the resolved binary', async (available, selected, flag) => {
  const runProcess = vi.fn<VideoProcessRunner>(async ({ args, command }) => {
    assert.equal(command, BINARIES.ffmpeg);
    if (args.includes('-encoders')) return Buffer.from(available.map(name => ` V..... ${name} H.264`).join('\n'));
    assert.equal(args[args.indexOf('-c:v') + 1], selected);
    assert.deepEqual(args.slice(args.indexOf(flag[0]), args.indexOf(flag[0]) + 2), flag);
    await writeFile(args.at(-1)!, mp4());
    return new Uint8Array();
  });
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }, { realEncoderDiscovery: true }), { tempDir: await tempDir() });
  assert.equal((await transcoder.transcode(request)).ok, true);
  assert.equal((await transcoder.transcode(request)).ok, true);
  assert.equal(runProcess.mock.calls.filter(([{ args }]) => args.includes('-encoders')).length, 1);
});

test('encoder discovery reports missing H.264 support without starting a conversion', async () => {
  const runProcess = vi.fn<VideoProcessRunner>(async ({ args }) => {
    assert.ok(args.includes('-encoders'));
    return Buffer.from(' V..... libopenh264 H.264\n V..... mpeg4 MPEG-4');
  });
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }, { realEncoderDiscovery: true }), { tempDir: await tempDir() });
  assert.deepEqual(await transcoder.transcode(request), {
    ok: false, reason: 'unavailable', message: 'This copy of FFmpeg has no supported H.264 encoder. Install FFmpeg with H.264 encoding to convert this video.',
  });
  assert.equal(runProcess.mock.calls.length, 1);
});

test("Staged conversion passes paths and never reads a whole video.", async () => {
  for (const outcome of ["success", "oversize", "non-MP4", "abort"] as const) {
    const root = await tempDir();
    const input = join(root, "input");
    const bytes = Buffer.alloc(128 * 1024); bytes.set(mp4());
    await writeFile(input, bytes, { mode: 0o600 });
    const controller = new AbortController();
    const { counts, lock } = countingLock();
    const allocations: number[] = [];
    const handles: Awaited<ReturnType<typeof filesystem.open>>[] = [];
    const staging = createStagedFileAdapter({ sniffContentType,
      withTempRoot: async ({ work }) => work({ root }),
      filesystem: { ...filesystem, open: async (...args: Parameters<typeof filesystem.open>) => {
        const file = await filesystem.open(...args);
        handles.push(file);
        vi.spyOn(file, "readFile");
        const read = file.read.bind(file);
        vi.spyOn(file, "read").mockImplementation((async (buffer: Uint8Array, offset: number, length: number, position: number | null) => {
          allocations.push(buffer.byteLength);
          return read(buffer, offset, length, position);
        }) as typeof file.read);
        return file;
      } },
    });
    const wholeRead = vi.mocked(readFile).mockClear().mockRejectedValue(new Error("whole-file read"));
    let published = 0;
    try {
      const transcoder = createFfmpegMediaTranscoder({ ...deps({ lock, maxInputBytes: bytes.length }), sealStagedFile: staging.sealStagedFile,
        runProcess: withSoftwareEncoder(async ({ args }, { signal }) => {
          assert.equal(args[args.indexOf("-i") + 1], input);
          assert.equal(args.at(-1), join(root, "output.mp4"));
          assert.equal(signal, controller.signal);
          assert.ok(args.includes("-n"));
          await writeFile(args.at(-1)!, outcome === "non-MP4" ? Buffer.alloc(bytes.length) : bytes);
          if (outcome === "abort") controller.abort();
          return new Uint8Array();
        }),
      });
      const result = await transcoder.transcodeStaged({ input: { path: input, root, byteLength: bytes.length, sha256: "input-hash", contentType: "video/quicktime",
        openChunks: () => { throw new Error("input hydrated"); },
      }, target: request.target, consume: async output => {
        published += 1;
        assert.equal(output.byteLength, bytes.length);
        const chunks = [];
        for await (const chunk of output.openChunks({})) {
          assert.ok(chunk.byteLength <= 64 * 1024);
          chunks.push(chunk);
        }
        assert.deepEqual(Buffer.concat(chunks), bytes);
      } }, { signal: controller.signal, maxOutputBytes: outcome === "oversize" ? 64 * 1024 : bytes.length });
      if (outcome === "success") assert.equal(result.ok, true);
      else {
        const reason = ({ oversize: "too-large", "non-MP4": "invalid", abort: "canceled" } as const)[outcome];
        assert.deepEqual(result, { ok: false, reason, message: MESSAGES[reason] });
      }
      assert.equal(published, outcome === "success" ? 1 : 0);
      assert.deepEqual(counts, { acquired: 1, released: 1 });
      assert.equal(wholeRead.mock.calls.length, 0);
      for (const file of handles) assert.equal(vi.mocked(file.readFile).mock.calls.length, 0);
      assert.ok(allocations.every(size => size <= 64 * 1024));
      if (outcome === "success") assert.ok(allocations.length > 1);
    } finally {
      wholeRead.mockImplementation(filesystem.readFile);
      for (const file of handles) {
        vi.mocked(file.read).mockRestore();
        vi.mocked(file.readFile).mockRestore();
      }
    }
  }
});

test("buildVideoTranscodeArgs produces the exact web-safe H.264/AAC faststart argument list", () => {
  assert.deepEqual(buildVideoTranscodeArgs({ input: "/w/input", output: "/w/output.mp4", maxOutputBytes: 1000 }), [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
    "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
    "-i", "/w/input",
    "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-maxrate", "8M", "-bufsize", "16M",
    "-vf", "scale='min(1920,trunc(iw/2)*2)':-2", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart", "-fs", "1000", "-f", "mp4", "/w/output.mp4",
  ]);
});

test("the ffmpeg transcoder says in plain words that ffmpeg is needed when it is missing", async () => {
  const transcoder = createFfmpegMediaTranscoder(deps({ findBinaries: async () => undefined }), { tempDir: await tempDir() });
  assert.deepEqual(await transcoder.transcode(request), { ok: false, reason: "unavailable", message: MESSAGES.unavailable });
});

test("an unavailable local binary returns a typed refusal without touching storage", async () => {
  const scratchParent = await tempDir();
  const tempRoot = join(scratchParent, "never-created");
  const discoveryCalls: unknown[] = [];
  const findBinaries: VideoBinaryFinder = async (required, optional) => { discoveryCalls.push(optional); return undefined; };
  const transcoder = createFfmpegMediaTranscoder(deps({ findBinaries, runProcess: noRun }), { tempDir: tempRoot });
  const result = await transcoder.transcode(request);
  assert.deepEqual(result, { ok: false, reason: "unavailable", message: MESSAGES.unavailable });
  assert.deepEqual(discoveryCalls, [{ env: { PATH: "/usr/bin" } }], "discovery ran once with the injected environment");
  assert.equal(existsSync(tempRoot), false, "no scratch directory was created");
});

test("the ffmpeg transcoder runs ffmpeg at low priority on temp files and removes them afterwards", async () => {
  const root = await tempDir();
  const runs: Array<{ command: string; args: readonly string[]; timeoutMs: number }> = [];
  const runProcess: VideoProcessRunner = async ({ command, args }, { timeoutMs, onStdoutChunk }) => {
    assert.equal(typeof onStdoutChunk, "function");
    runs.push({ command, args, timeoutMs });
    const input = args[args.indexOf("-i") + 1]!;
    assert.deepEqual([...await readFile(input)], [...mp4()]);
    await writeFile(args[args.length - 1]!, mp4());
    return new Uint8Array();
  };
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }), { tempDir: root, timeoutMs: 1234 });
  assert.deepEqual(await transcoder.transcode(request), { ok: true, bytes: new Uint8Array(mp4()) });
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.command, "/usr/bin/ffmpeg");
  assert.deepEqual(runs[0]!.args.slice(0, 3), ["-hide_banner", "-loglevel", "error"]);
  assert.equal(runs[0]!.timeoutMs, 1234);
  assert.deepEqual(await readdir(root), []);
});

test("aborting conversion stops the process and removes the private temp directory", async () => {
  const root = await tempDir();
  const controller = new AbortController();
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  // Stands in for the real runner: it only stops when the signal it was handed is aborted.
  const runProcess: VideoProcessRunner = async (_command, { signal }) => {
    if (!signal) throw new Error("the cancel signal was not forwarded to the process");
    started();
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    throw Object.assign(new Error("stopped"), { reason: "canceled" });
  };
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }), { tempDir: root });
  const pending = transcoder.transcode(request, { signal: controller.signal });
  await running;
  assert.deepEqual(await readdir(root).then(names => names.length), 1, "a private scratch folder exists while ffmpeg runs");
  controller.abort();
  assert.deepEqual(await pending, { ok: false, reason: "canceled", message: MESSAGES.canceled });
  assert.deepEqual(await readdir(root), []);
});

test("the ffmpeg transcoder reports a timeout in plain words and still cleans up", async () => {
  const root = await tempDir();
  const runProcess: VideoProcessRunner = async () => { throw Object.assign(new Error("Video preview timed out."), { reason: "timeout" }); };
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }), { tempDir: root });
  assert.deepEqual(await transcoder.transcode(request), { ok: false, reason: "timeout", message: MESSAGES.timeout });
  assert.deepEqual(await readdir(root), []);
});

test("the ffmpeg transcoder refuses output that is not an MP4", async () => {
  const runProcess: VideoProcessRunner = async ({ args }) => { await writeFile(args[args.length - 1]!, Buffer.from("not a video")); return new Uint8Array(); };
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }), { tempDir: await tempDir() });
  const result = await transcoder.transcode(request);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "invalid");
});

test("an oversized or non-MP4 output never reaches the media writer", async () => {
  const outputs = [
    { name: "oversized", bytes: (() => { const big = new Uint8Array(64); big.set(mp4(), 0); return big; })(), reason: "too-large" },
    { name: "non-MP4", bytes: new Uint8Array(Buffer.from("not a video at all, but small")), reason: "invalid" },
  ];
  for (const { name, bytes, reason } of outputs) {
    const root = await tempDir();
    const runProcess: VideoProcessRunner = async ({ args }) => { await writeFile(args[args.length - 1]!, bytes); return new Uint8Array(); };
    const transcoder = createFfmpegMediaTranscoder(deps({ runProcess }), { tempDir: root });
    const result = await transcoder.transcode(request, { maxOutputBytes: 48 });
    assert.equal(result.ok, false, name);
    assert.equal(!result.ok && result.reason, reason, name);
    assert.deepEqual(await readdir(root), [], `${name}: scratch removed`);
  }
});

test("the ffmpeg transcoder refuses an input over its maximum without running ffmpeg", async () => {
  const transcoder = createFfmpegMediaTranscoder(deps({ maxInputBytes: 8 }), { tempDir: await tempDir() });
  const result = await transcoder.transcode(request);
  assert.equal(!result.ok && result.reason, "too-large");
});

test("the ffmpeg transcoder does not start when the signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const transcoder = createFfmpegMediaTranscoder(deps(), { tempDir: await tempDir() });
  const result = await transcoder.transcode(request, { signal: controller.signal });
  assert.equal(!result.ok && result.reason, "canceled");
});

test("a busy lock returns the busy refusal before any scratch folder is made", async () => {
  const tempRoot = join(await tempDir(), "never-created");
  const transcoder = createFfmpegMediaTranscoder(deps({ lock: lockOf(false) }), { tempDir: tempRoot });
  assert.deepEqual(await transcoder.transcode(request), { ok: false, reason: "busy", message: MESSAGES.busy });
  assert.equal(existsSync(tempRoot), false);
});

/** A lock that records each acquire and release, so a failure path that leaks the lock is visible. */
function countingLock({ busy = false } = {}) {
  const counts = { acquired: 0, released: 0 };
  return { counts, lock: { tryAcquire: () => { if (busy) return undefined; counts.acquired += 1; return () => { counts.released += 1; }; } } };
}

test("the ffmpeg transcoder releases its lock and removes temp files when ffmpeg fails", async () => {
  const root = await tempDir();
  const { counts, lock } = countingLock();
  const transcoder = createFfmpegMediaTranscoder(deps({ lock, runProcess: async () => { throw new Error("ffmpeg crashed"); } }), { tempDir: root });
  const result = await transcoder.transcode(request);
  assert.equal(!result.ok && result.reason, "invalid");
  assert.deepEqual(counts, { acquired: 1, released: 1 });
  assert.deepEqual(await readdir(root), []);
});

test("the ffmpeg transcoder releases its lock when the temp folder cannot be made", async () => {
  const { counts, lock } = countingLock();
  const transcoder = createFfmpegMediaTranscoder(deps({ lock }), { tempDir: join(await tempDir(), "missing", "deeper") });
  const result = await transcoder.transcode(request);
  assert.equal(!result.ok && result.reason, "invalid");
  assert.deepEqual(counts, { acquired: 1, released: 1 });
});

test("the ffmpeg transcoder refuses before taking the lock, and reports busy without running when the lock is held", async () => {
  const free = countingLock();
  const tooLarge = createFfmpegMediaTranscoder(
    deps({ maxInputBytes: 8, lock: free.lock, findBinaries: async () => { throw new Error("must not look up ffmpeg"); } }),
    { tempDir: await tempDir() },
  );
  assert.equal(await tooLarge.transcode(request).then(result => !result.ok && result.reason), "too-large");
  assert.deepEqual(free.counts, { acquired: 0, released: 0 });
  const held = countingLock({ busy: true });
  const busy = createFfmpegMediaTranscoder(deps({ lock: held.lock }), { tempDir: await tempDir() });
  assert.deepEqual(await busy.transcode(request), { ok: false, reason: "busy", message: MESSAGES.busy });
});

// Real codec round trip; skipped on hosts without ffmpeg/ffprobe.
const hasFfmpeg = existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe");
test.skipIf(!hasFfmpeg)("a real ffmpeg turns a QuickTime clip into a faststart MP4", async () => {
  const work = await tempDir();
  const source = join(work, "clip.mov");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=2048x128:rate=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "mpeg4", "-c:a", "pcm_s16le", "-f", "mov", source]);
  const binaries = await findVideoBinaries({}, { env: process.env });
  assert.ok(binaries);
  // Use the real runner and detected binary pair; the host supplies media policy.
  const transcoder = createFfmpegMediaTranscoder({
    findBinaries: findVideoBinaries, runProcess: runLowPriorityVideoProcess, lock: createVideoExtractionLock({}),
    sniffContentType: sniffFixtureVideo, maxInputBytes: 64 * 1024 * 1024,
    messages: MESSAGES, env: process.env,
    sealStagedFile: createStagedFileAdapter({ filesystem, sniffContentType, withTempRoot: async () => { throw new Error("unused"); } }).sealStagedFile,
  }, { tempDir: await tempDir(), timeoutMs: 60_000 });
  const result = await transcoder.transcode({ input: await readFile(source), target: "mp4-h264-aac-faststart" });
  assert.ok(result.ok, !result.ok ? result.message : "");
  assert.equal(sniffFixtureVideo({ bytes: result.bytes }), "video/mp4");
  const verify = async (bytes: Uint8Array, width: number, name: string) => {
    const output = join(work, name);
    await writeFile(output, bytes);
    const metadata = JSON.parse(execFileSync(binaries.ffprobe, ['-v', 'error', '-show_entries',
      'stream=codec_name,codec_type,pix_fmt,width', '-of', 'json', output], { encoding: 'utf8' })) as {
      streams: { codec_type: string; codec_name: string; width?: number; pix_fmt?: string }[];
    };
    assert.deepEqual(metadata.streams.find(stream => stream.codec_type === 'video'),
      { codec_type: 'video', codec_name: 'h264', width, pix_fmt: 'yuv420p' });
    assert.equal(metadata.streams.find(stream => stream.codec_type === 'audio')?.codec_name, 'aac');
    const text = Buffer.from(bytes).toString('latin1');
    const moov = text.indexOf('moov');
    assert.ok(moov >= 0 && moov < text.indexOf('mdat'), 'faststart puts the moov index before media data');
  };
  await verify(result.bytes, 1920, 'web.mp4');
  const proxy = await transcoder.transcode({ input: await readFile(source), profile: 'proxy', maxWidth: 320 });
  assert.ok(proxy.ok, !proxy.ok ? proxy.message : '');
  await verify(proxy.bytes, 320, 'proxy.mp4');
}, 90_000);

test("staged conversion stops when cancellation arrives during sealing and releases the shared lock", async () => {
  const root = await tempDir();
  const path = join(root, "input.mp4");
  const bytes = mp4();
  await writeFile(path, bytes);
  const { lock, counts } = countingLock();
  const abort = new AbortController();
  const input = {
    path, root, byteLength: bytes.length, sha256: "fixture", contentType: "video/mp4",
    openChunks: () => { throw new Error("unexpected whole input read"); },
  };
  const process = vi.fn<VideoProcessRunner>(async ({ args }) => {
    assert.equal(args[args.indexOf("-i") + 1], path);
    await writeFile(args.at(-1)!, bytes);
    return new Uint8Array();
  });
  const sealStagedFile = vi.fn<Parameters<typeof createFfmpegMediaTranscoder>[0]["sealStagedFile"]>(async (required) => {
    abort.abort();
    return { ...input, path: required.path };
  });
  const consume = vi.fn(async () => "saved");
  const transcoder = createFfmpegMediaTranscoder(deps({ lock, runProcess: process, sealStagedFile }));
  const result = await transcoder.transcodeStaged({ input, target: request.target, consume }, { signal: abort.signal, maxOutputBytes: 768 });
  assert.deepEqual(result, { ok: false, reason: "canceled", message: MESSAGES.canceled });
  assert.deepEqual(sealStagedFile.mock.calls, [[{ root, path: join(root, "output.mp4"), maxBytes: 768 }, { signal: abort.signal }]]);
  assert.deepEqual(consume.mock.calls, []);
  assert.deepEqual(counts, { acquired: 1, released: 1 });
});

test("staged input refused before binary lookup or conversion does not take the lock", async () => {
  const input = {
    path: "/not-opened/input", root: "/not-opened", byteLength: 85, sha256: "fixture", contentType: "video/mp4",
    openChunks: () => { throw new Error("input should not be read"); },
  };
  const consume = vi.fn(async () => "saved");
  const findBinaries = vi.fn<VideoBinaryFinder>(async () => BINARIES);
  const { lock, counts } = countingLock();
  const transcoder = createFfmpegMediaTranscoder(deps({ maxInputBytes: 84, findBinaries, lock }));
  const abort = new AbortController();
  abort.abort();
  const staged = { input, target: request.target, consume };
  assert.deepEqual(await transcoder.transcodeStaged(staged, { signal: abort.signal }), { ok: false, reason: "canceled", message: MESSAGES.canceled });
  assert.deepEqual(await transcoder.transcodeStaged(staged), { ok: false, reason: "too-large", message: MESSAGES["too-large"] });
  assert.deepEqual(findBinaries.mock.calls, []);
  assert.deepEqual(consume.mock.calls, []);
  assert.deepEqual(counts, { acquired: 0, released: 0 });
});

test.each(['unavailable', 'busy'] as const)('staged conversion refuses %s without invoking the process or consumer', async reason => {
  const { lock, counts } = countingLock({ busy: reason === 'busy' });
  const findBinaries = vi.fn<VideoBinaryFinder>(async () => reason === 'unavailable' ? undefined : BINARIES);
  const runProcess = vi.fn<VideoProcessRunner>(noRun);
  const consume = vi.fn(async () => 'published');
  const input = { path: '/not-opened/input', root: '/not-opened', byteLength: 32, sha256: 'fixture', contentType: 'video/mp4',
    openChunks: () => { throw new Error('unexpected input read'); } };
  const transcoder = createFfmpegMediaTranscoder(deps({ findBinaries, runProcess, lock }));
  assert.deepEqual(await transcoder.transcodeStaged({ input, consume, target: request.target }), { ok: false, reason, message: MESSAGES[reason] });
  assert.deepEqual(findBinaries.mock.calls, [[{}, { env: { PATH: '/usr/bin' } }]]);
  assert.deepEqual(runProcess.mock.calls, []);
  assert.deepEqual(consume.mock.calls, []);
  assert.deepEqual(counts, { acquired: 0, released: 0 });
});

test.each([
  { label: 'timeout without a signal', error: { reason: 'timeout' }, abort: false, reason: 'timeout' },
  { label: 'output limit without a signal', error: { reason: 'too-large' }, abort: false, reason: 'too-large' },
  { label: 'opaque failure without a signal', error: null, abort: false, reason: 'invalid' },
  { label: 'cancellation overriding a timeout', error: { reason: 'timeout' }, abort: true, reason: 'canceled' },
] as const)('staged conversion maps $label and releases its lock', async ({ error, abort, reason }) => {
  const { lock, counts } = countingLock();
  const controller = new AbortController();
  const runProcess = vi.fn<VideoProcessRunner>(async () => { if (abort) controller.abort(); throw error; });
  const consume = vi.fn(async () => 'published');
  const input = { path: '/staged/input', root: '/staged', byteLength: 32, sha256: 'fixture', contentType: 'video/mp4',
    openChunks: () => { throw new Error('unexpected input read'); } };
  const sealStagedFile = vi.fn<Parameters<typeof createFfmpegMediaTranscoder>[0]['sealStagedFile']>(async () => { throw new Error('unexpected sealing'); });
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess, lock, sealStagedFile }));
  const result = await transcoder.transcodeStaged({ input, consume, target: request.target }, abort ? { signal: controller.signal } : {});
  assert.deepEqual(result, { ok: false, reason, message: MESSAGES[reason] });
  assert.equal(runProcess.mock.calls.length, 1);
  assert.deepEqual(sealStagedFile.mock.calls, []);
  assert.deepEqual(consume.mock.calls, []);
  assert.deepEqual(counts, { acquired: 1, released: 1 });
});

test('staged conversion without a signal seals and consumes the output with the default byte limit', async () => {
  const { lock, counts } = countingLock();
  const input = { path: '/staged/input', root: '/staged', byteLength: 32, sha256: 'input-hash', contentType: 'video/quicktime',
    openChunks: () => { throw new Error('unexpected input read'); } };
  const output = { ...input, path: '/staged/output.mp4', sha256: 'output-hash', contentType: 'video/mp4' };
  const runProcess = vi.fn<VideoProcessRunner>(async () => new Uint8Array());
  const sealStagedFile = vi.fn<Parameters<typeof createFfmpegMediaTranscoder>[0]['sealStagedFile']>(async () => output);
  const consume = vi.fn(async () => 'asset-42');
  const transcoder = createFfmpegMediaTranscoder(deps({ runProcess, sealStagedFile, lock }));
  assert.deepEqual(await transcoder.transcodeStaged({ input, consume, target: request.target }), { ok: true, value: 'asset-42' });
  assert.deepEqual(sealStagedFile.mock.calls, [[{ root: '/staged', path: '/staged/output.mp4', maxBytes: 1024 }, {}]]);
  assert.deepEqual(consume.mock.calls, [[output]]);
  assert.deepEqual(counts, { acquired: 1, released: 1 });
});

test('scratch cleanup failure preserves a successful conversion and releases the lock', async () => {
  const root = await tempDir();
  const { lock, counts } = countingLock();
  const runProcess: VideoProcessRunner = async ({ args }) => { await writeFile(args.at(-1)!, mp4()); return new Uint8Array(); };
  const cleanup = vi.mocked(rm);
  cleanup.mockRejectedValueOnce(new Error('temporary cleanup failure'));
  try {
    const transcoder = createFfmpegMediaTranscoder(deps({ lock, runProcess }), { tempDir: root });
    assert.deepEqual(await transcoder.transcode(request), { ok: true, bytes: mp4() });
    assert.deepEqual(counts, { acquired: 1, released: 1 });
    const leftover = await readdir(root);
    assert.equal(leftover.length, 1);
    assert.deepEqual((await readdir(join(root, leftover[0]!))).sort(), ['input', 'output.mp4']);
  } finally { cleanup.mockReset(); cleanup.mockImplementation(filesystem.rm); }
});
