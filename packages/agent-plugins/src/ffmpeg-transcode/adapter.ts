/**
 * @file ffmpeg adapter for {@link MediaTranscoderPort}: a local ffmpeg binary, run at low priority where supported on
 * private temp files, one conversion at a time per lock.
 *
 * Reuses `video-frames.ffmpeg.ts`'s binary discovery, low-priority process runner (process-group
 * kill, timeout, abort) and lock type. Arguments are always an array, never a shell string, and
 * input parsing is restricted to local files and the container demuxers phones and browsers produce.
 * Since the move out of the CMS package those three arrive as host-supplied ports rather than imports.
 *
 * Why-comment — conversion is a host capability with local process risk, not a dependency of
 * portable media services. The host hands in binary discovery, the process runner (process-group
 * kill, timeout, abort), the lock, the byte sniffer and the policy, so this file imports no media
 * package. ffmpeg is never bundled.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MediaTranscoderPort, StagedMediaFile, StagedMediaTranscoderPort, VideoTranscodeFailureReason, VideoTranscodeResult } from "@jini-ai/core/contracts/site/cms-media";

/** Local executables the converter needs; ffprobe ships with ffmpeg and is only located, never run here. */
export interface VideoBinaries { readonly nice?: string; readonly ffmpeg: string; readonly ffprobe: string }
export type VideoBinaryFinder = (required: Record<string, never>, optional: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }) => Promise<VideoBinaries | undefined>;
export type VideoProcessRunner = (required: { command: string; args: readonly string[] }, optional: { timeoutMs: number; maxOutputBytes: number; signal?: AbortSignal; onStdoutChunk?: (chunk: Uint8Array) => void }) => Promise<Uint8Array>;
export interface VideoExtractionLock {
  /** Synchronous acquisition prevents races before the first awaited step. */
  tryAcquire(required: Record<string, never>, optional: Record<string, never>): (() => void) | undefined;
}

/** Long clips at low priority are slow; a hard bound still stops a stuck decoder. */
export const VIDEO_TRANSCODE_TIMEOUT_MS = 30 * 60_000;
// The MP4 goes to a bounded output file. Drain stdout without accumulating it.
const discardStdout = () => {};
const DIAGNOSTIC_OUTPUT_BYTES = 64 * 1024;

function encoderArgs(name: string): string[] {
  return name === "libx264"
    ? ["-c:v", name, "-preset", "veryfast", "-crf", "23"]
    : ["-c:v", name, "-b:v", "4M"];
}

// An encoder in the FFmpeg build can still lack a working driver. Encode one silent frame
// under the same lock before touching the original, keeping device failures distinct from bad input.
async function checkEncoder({ videoEncoder, binaries, runProcess, signal, timeoutMs }:
  Pick<RunRequest, "videoEncoder" | "binaries" | "runProcess" | "signal" | "timeoutMs">): Promise<Failure | undefined> {
  if (videoEncoder === "libx264") return undefined;
  const unavailable = { ok: false, reason: "unavailable",
    message: `The H.264 video encoder "${videoEncoder}" is unavailable. Check FFmpeg and the device driver or choose libx264.` } as const;
  if (!/^(?:h264(?:_[a-z0-9]+)*|libopenh264|libx264rgb)$/.test(videoEncoder)) return unavailable;
  const args = ["-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=640x480",
    "-frames:v", "1", ...encoderArgs(videoEncoder), "-pix_fmt", "yuv420p", "-f", "null", "-"];
  try {
    await runProcess({ command: binaries.ffmpeg, args },
      { timeoutMs, maxOutputBytes: DIAGNOSTIC_OUTPUT_BYTES, ...stagedSignalOptions(signal) });
    return undefined;
  } catch (error) {
    const reason = stagedProcessFailureReason(error, signal);
    if (reason === "canceled" || reason === "timeout") throw error;
    return unavailable;
  }
}

/**
 * The exact ffmpeg argument list for a web-safe MP4. Pure, so it is tested without a binary.
 * Beyond the planned codec flags: `-pix_fmt yuv420p` because phone HEVC is often 10-bit and a
 * 10-bit H.264 stream does not play in browsers; `-maxrate/-bufsize` cap the bitrate of large
 * videos; `-fs` stops writing past the output cap; `-n` never overwrites an existing file.
 * @complexity O(1).
 */
export function buildVideoTranscodeArgs(
  { input, output, maxOutputBytes }: { input: string; output: string; maxOutputBytes: number },
  { videoEncoder = "libx264" }: { videoEncoder?: string } = {},
): string[] {
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
    "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
    "-i", input,
    // First video and (if any) first audio stream; subtitles/data tracks are dropped.
    "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
    ...encoderArgs(videoEncoder), "-maxrate", "8M", "-bufsize", "16M",
    "-vf", "scale='min(1920,iw)':-2", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart", "-fs", String(maxOutputBytes), "-f", "mp4", output,
  ];
}

/** Everything the host must supply; none of it is optional so no ambient lookup can sneak in. */
export interface FfmpegMediaTranscoderRequired {
  sealStagedFile: (required: { root: string; path: string; maxBytes: number }, optional?: { signal?: AbortSignal }) => Promise<StagedMediaFile>;
  findBinaries: VideoBinaryFinder;
  runProcess: VideoProcessRunner;
  /** Share with the frame extractor's lock to keep one ffmpeg per process; defaults to a per-adapter lock. The host now supplies it, so there is no default here. */
  lock: VideoExtractionLock;
  /** Names the real type of the converted bytes; only an MP4 result is accepted. */
  sniffContentType: (required: { bytes: Uint8Array }) => string | undefined;
  /** Largest original accepted, and the default cap on the converted output. */
  maxInputBytes: number;
  /** Plain-words message per failure reason, owned by the host's media policy. */
  messages: Readonly<Record<VideoTranscodeFailureReason, string>>;
  /** Environment handed to binary discovery. */
  env: NodeJS.ProcessEnv;
}

export interface FfmpegMediaTranscoderOptional {
  /** FFmpeg H.264 encoder name. Individual calls can override this default. */
  videoEncoder?: string | undefined;
  /** Directory for private per-conversion temp folders (defaults to the OS temp directory). */
  tempDir?: string | undefined;
  timeoutMs?: number | undefined;
}

type Failure = Extract<VideoTranscodeResult, { ok: false }>;
const PROCESS_REASONS: ReadonlySet<string> = new Set(["unavailable", "timeout", "canceled", "invalid"]);

interface RunRequest {
  videoEncoder: string;
  binaries: VideoBinaries; directory: string; input: Uint8Array; signal: AbortSignal | undefined;
  maxOutputBytes: number; timeoutMs: number; runProcess: VideoProcessRunner;
  sniffContentType: FfmpegMediaTranscoderRequired["sniffContentType"]; failure: (reason: VideoTranscodeFailureReason) => Failure;
}

/** Writes the input, runs ffmpeg, and reads back a size-checked MP4. Temp files are the caller's to remove. */
async function transcodeInDirectory({ videoEncoder, binaries, directory, input, signal, maxOutputBytes, timeoutMs, runProcess, sniffContentType, failure }: RunRequest): Promise<VideoTranscodeResult> {
  const inputPath = join(directory, "input");
  const outputPath = join(directory, "output.mp4");
  await writeFile(inputPath, input, { mode: 0o600, flag: "wx" });
  const args = buildVideoTranscodeArgs({ input: inputPath, output: outputPath, maxOutputBytes }, { videoEncoder });
  await runProcess({ command: binaries.ffmpeg, args },
    { timeoutMs, maxOutputBytes: DIAGNOSTIC_OUTPUT_BYTES, onStdoutChunk: discardStdout, ...(signal ? { signal } : {}) });
  // -fs is packet-granular, so check the real size before loading the file.
  if ((await stat(outputPath)).size > maxOutputBytes) return failure("too-large");
  const bytes = new Uint8Array(await readFile(outputPath));
  return sniffContentType({ bytes }) === "video/mp4" ? { ok: true, bytes } : failure("invalid");
}

/** The shared runner rejects with an error carrying `reason`; anything else is an unreadable clip. */
function reasonOf(error: unknown): VideoTranscodeFailureReason {
  const reason = (error as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" && PROCESS_REASONS.has(reason) ? reason as VideoTranscodeFailureReason : "invalid";
}

/** Refusals that need neither a binary nor scratch space (an aborted call or an oversize input), checked before the lock. */
function earlyRefusal(
  { input, maxInputBytes }: { input: { readonly byteLength: number }; maxInputBytes: number },
  { signal }: { signal: AbortSignal | undefined },
): VideoTranscodeFailureReason | undefined {
  if (signal?.aborted) return "canceled";
  return input.byteLength > maxInputBytes ? "too-large" : undefined;
}

function stagedCommand({ input, maxOutputBytes, signal, videoEncoder }: {
  videoEncoder: string;
  input: StagedMediaFile; maxOutputBytes: number; signal: AbortSignal | undefined;
}): { path: string; args: string[] } {
  signal?.throwIfAborted();
  const path = join(input.root, "output.mp4");
  return { path, args: buildVideoTranscodeArgs({ input: input.path, output: path, maxOutputBytes }, { videoEncoder }) };
}

function stagedSignalOptions(signal: AbortSignal | undefined): { signal?: AbortSignal } {
  return signal ? { signal } : {};
}

function stagedProcessFailureReason(error: unknown, signal: AbortSignal | undefined): VideoTranscodeFailureReason {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (signal?.aborted) return "canceled";
  return reason === "too-large" ? "too-large" : reasonOf(error);
}

function stagedAbortRequested(signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted);
}

/** Runs one conversion in a fresh private temp folder; the folder and the held lock are released in every outcome. */
async function transcodeHoldingLock(
  { release, tempDir, run }: { release: () => void; tempDir: string; run: Omit<RunRequest, "directory"> },
  _optional: Record<string, never> = {},
): Promise<VideoTranscodeResult> {
  let directory: string | undefined;
  try {
    const refusedEncoder = await checkEncoder(run);
    if (refusedEncoder) return refusedEncoder;
    directory = await mkdtemp(join(tempDir, "video-transcode-"));
    return await transcodeInDirectory({ ...run, directory });
  } catch (error) {
    return run.failure(reasonOf(error));
  } finally {
    // Cleanup failure must not mask the result; the folder name is unique and private.
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    release();
  }
}

// Web-safe video conversion through a local ffmpeg binary (optional host codec).
/**
 * Creates the ffmpeg-backed transcoder. Missing FFmpeg or FFprobe is reported with the
 * host's own "unavailable" message. Temp files are removed in every outcome.
 * @complexity O(n) in video bytes plus one ffmpeg process.
 */
export function createFfmpegMediaTranscoder(
  { findBinaries, runProcess, lock, sniffContentType, maxInputBytes, messages, env, sealStagedFile }: FfmpegMediaTranscoderRequired,
  { videoEncoder: defaultEncoder = "libx264", tempDir = tmpdir(), timeoutMs = VIDEO_TRANSCODE_TIMEOUT_MS }: FfmpegMediaTranscoderOptional = {},
): MediaTranscoderPort & StagedMediaTranscoderPort {
  const failure = (reason: VideoTranscodeFailureReason): Failure => ({ ok: false, reason, message: messages[reason] });
  function conversionOptions({ videoEncoder = defaultEncoder, signal, maxOutputBytes = maxInputBytes }:
    Parameters<MediaTranscoderPort["transcode"]>[1] = {}) {
    return { videoEncoder, signal, maxOutputBytes };
  }
  // Why-comment — conversion is a host capability with local process risk, not a dependency of portable media services.
  return {
    async transcodeStaged({ input, consume }, options) {
      const { videoEncoder, signal, maxOutputBytes } = conversionOptions(options);
      const refused = earlyRefusal({ input, maxInputBytes }, { signal });
      if (refused) return failure(refused);
      const binaries = await findBinaries({}, { env });
      if (!binaries) return failure("unavailable");
      const release = lock.tryAcquire({}, {});
      if (!release) return failure("busy");
      try {
        let output: StagedMediaFile;
        try {
          const refusedEncoder = await checkEncoder({ videoEncoder, binaries, runProcess, signal, timeoutMs });
          if (refusedEncoder) return refusedEncoder;
          const { path, args } = stagedCommand({ input, maxOutputBytes, signal, videoEncoder });
          await runProcess({ command: binaries.ffmpeg, args },
            { timeoutMs, maxOutputBytes: DIAGNOSTIC_OUTPUT_BYTES, onStdoutChunk: discardStdout, ...stagedSignalOptions(signal) });
          if (stagedAbortRequested(signal)) return failure("canceled");
          output = await sealStagedFile({ root: input.root, path, maxBytes: maxOutputBytes }, stagedSignalOptions(signal));
        } catch (error) {
          return failure(stagedProcessFailureReason(error, signal));
        }
        if (stagedAbortRequested(signal)) return failure("canceled");
        return { ok: true, value: await consume(output) };
      } finally { release(); }
    },
    async transcode({ input }, options) {
      const { videoEncoder, signal, maxOutputBytes } = conversionOptions(options);
      const refused = earlyRefusal({ input, maxInputBytes }, { signal });
      if (refused) return failure(refused);
      const binaries = await findBinaries({}, { env });
      if (!binaries) return failure("unavailable");
      const release = lock.tryAcquire({}, {});
      if (!release) return failure("busy");
      return transcodeHoldingLock({ release, tempDir, run: { videoEncoder, binaries, input, signal, maxOutputBytes, timeoutMs, runProcess, sniffContentType, failure } });
    },
  };
}
