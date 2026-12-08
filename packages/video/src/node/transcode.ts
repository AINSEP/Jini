/** Local FFmpeg adapters for the buffered and staged conversion ports. Media policy stays with the host. */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MediaTranscoderPort, StagedMediaFile, StagedMediaTranscoderPort, VideoTranscodeFailureReason, VideoTranscodeResult } from "@jini-ai/core/contracts/site/cms-media";

import type { VideoTranscodeProfile } from '../index.js';
import { requireVideoBinaries, type VideoBinaries, type VideoBinaryFinder, type VideoBinaryOptions } from './binaries.js';
import { encoderArgs, selectH264Encoder, type H264Encoder } from './encoders.js';
import { defaultExtractionLock, runLowPriorityVideoProcess, VideoProcessError, type VideoExtractionLock, type VideoProcessRunner } from './process.js';

/** Long clips at low priority are slow; a hard bound still stops a stuck decoder. */
export const VIDEO_TRANSCODE_TIMEOUT_MS = 30 * 60_000;
// The MP4 goes to a bounded output file. Drain stdout without accumulating it.
const discardStdout = () => {};
const DIAGNOSTIC_OUTPUT_BYTES = 64 * 1024;

/**
 * The exact ffmpeg argument list for a web-safe MP4. Pure, so it is tested without a binary.
 * Beyond the planned codec flags: `-pix_fmt yuv420p` because phone HEVC is often 10-bit and a
 * 10-bit H.264 stream does not play in browsers; `-maxrate/-bufsize` cap the bitrate of large
 * videos; `-fs` stops writing past the output cap; `-n` never overwrites an existing file.
 * @complexity O(1).
 */
export function buildVideoTranscodeArgs(
  { input, output, maxOutputBytes, encoder = "libx264", maxWidth = 1920 }: {
    input: string; output: string; maxOutputBytes: number; encoder?: H264Encoder; maxWidth?: number;
  },
  _optional: Record<string, never> = {},
): string[] {
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
    "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
    "-i", input,
    // First video and (if any) first audio stream; subtitles/data tracks are dropped.
    "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
    "-c:v", encoder, ...encoderArgs({ encoder }),
    "-vf", `scale='min(${maxWidth},trunc(iw/2)*2)':-2`, "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart", "-fs", String(maxOutputBytes), "-f", "mp4", output,
  ];
}

/** Host file services and media policy. */
export interface FfmpegMediaTranscoderRequired extends VideoBinaryOptions {
  sealStagedFile: (required: { root: string; path: string; maxBytes: number }, optional?: { signal?: AbortSignal }) => Promise<StagedMediaFile>;
  findBinaries?: VideoBinaryFinder;
  runProcess?: VideoProcessRunner;
  /** Defaults to the lock shared by the built-in transcode, frame and probe adapters. */
  lock?: VideoExtractionLock;
  /** Names the real type of the converted bytes; only an MP4 result is accepted. */
  sniffContentType: (required: { bytes: Uint8Array }) => string | undefined;
  /** Largest original accepted, and the default cap on the converted output. */
  maxInputBytes: number;
  /** Plain-words message per failure reason, owned by the host's media policy. */
  messages: Readonly<Record<VideoTranscodeFailureReason, string>>;
}

export interface FfmpegMediaTranscoderOptional {
  /** Directory for private per-conversion temp folders (defaults to the OS temp directory). */
  tempDir?: string | undefined;
  timeoutMs?: number | undefined;
}

type TranscodeRequest = Parameters<MediaTranscoderPort["transcode"]>[0] | {
  readonly input: Uint8Array;
  readonly profile: VideoTranscodeProfile;
  /** Optional narrower cap, in pixels. Output is never wider than 1920. */
  readonly maxWidth?: number;
};

export interface FfmpegMediaTranscoder extends MediaTranscoderPort, StagedMediaTranscoderPort {
  transcode(required: TranscodeRequest, optional?: Parameters<MediaTranscoderPort["transcode"]>[1]): Promise<VideoTranscodeResult>;
}

type Failure = Extract<VideoTranscodeResult, { ok: false }>;
const PROCESS_REASONS: ReadonlySet<string> = new Set(["unavailable", "timeout", "canceled", "invalid"]);

interface RunRequest {
  binaries: VideoBinaries; directory: string; input: Uint8Array; signal: AbortSignal | undefined;
  maxOutputBytes: number; timeoutMs: number; runProcess: VideoProcessRunner; maxWidth: number;
  sniffContentType: FfmpegMediaTranscoderRequired["sniffContentType"]; failure: (reason: VideoTranscodeFailureReason, message?: string) => Failure;
}

/** Writes the input, runs ffmpeg, and reads back a size-checked MP4. Temp files are the caller's to remove. */
async function transcodeInDirectory({ binaries: { ffmpeg }, directory, input, signal, maxOutputBytes, timeoutMs, runProcess, sniffContentType, failure, maxWidth }: RunRequest): Promise<VideoTranscodeResult> {
  const encoder = await selectH264Encoder({ command: ffmpeg, runProcess }, { timeoutMs, signal });
  const inputPath = join(directory, "input");
  const outputPath = join(directory, "output.mp4");
  await writeFile(inputPath, input, { mode: 0o600, flag: "wx" });
  const args = buildVideoTranscodeArgs({ input: inputPath, output: outputPath, maxOutputBytes, encoder, maxWidth });
  await runProcess({ command: ffmpeg, args },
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

function stagedCommand({ input, maxOutputBytes, signal, encoder }: {
  input: StagedMediaFile; maxOutputBytes: number; signal: AbortSignal | undefined; encoder: H264Encoder;
}): { path: string; args: string[] } {
  signal?.throwIfAborted();
  const path = join(input.root, "output.mp4");
  return { path, args: buildVideoTranscodeArgs({ input: input.path, output: path, maxOutputBytes, encoder }) };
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
    directory = await mkdtemp(join(tempDir, "video-transcode-"));
    return await transcodeInDirectory({ ...run, directory });
  } catch (error) {
    return run.failure(reasonOf(error), unavailableMessage(error));
  } finally {
    // Cleanup failure must not mask the result; the folder name is unique and private.
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    release();
  }
}

function unavailableMessage(error: unknown): string | undefined {
  return error instanceof VideoProcessError && error.reason === "unavailable" ? error.message : undefined;
}

function outputWidth(request: TranscodeRequest): number | undefined {
  const requested = "profile" in request ? request.maxWidth ?? (request.profile === "proxy" ? 640 : 1920) : 1920;
  return Number.isFinite(requested) && requested >= 2 ? 2 * Math.floor(Math.min(requested, 1920) / 2) : undefined;
}

// Web-safe video conversion through a local ffmpeg binary (optional host codec).
/**
 * Creates the ffmpeg-backed transcoder. Checks for a supported encoder before starting encode.
 * Temp files are removed in every buffered outcome. The host owns staged input and output files.
 * @complexity O(n) in video bytes plus one ffmpeg process.
 */
export function createFfmpegMediaTranscoder(
  { findBinaries, runProcess = runLowPriorityVideoProcess, lock = defaultExtractionLock, sniffContentType, maxInputBytes, messages, sealStagedFile, ...binaryOptions }: FfmpegMediaTranscoderRequired,
  { tempDir = tmpdir(), timeoutMs = VIDEO_TRANSCODE_TIMEOUT_MS }: FfmpegMediaTranscoderOptional = {},
): FfmpegMediaTranscoder {
  const failure = (reason: VideoTranscodeFailureReason, message = messages[reason]): Failure => ({ ok: false, reason, message });
  const discover = () => requireVideoBinaries({ findBinaries, missingMessage: messages.unavailable }, binaryOptions);
  const prepare = async (input: { byteLength: number }, signal: AbortSignal | undefined) => {
    const refused = earlyRefusal({ input, maxInputBytes }, { signal });
    if (refused) return failure(refused);
    let binaries: VideoBinaries;
    try { binaries = await discover(); }
    catch (error) { return failure(reasonOf(error), unavailableMessage(error)); }
    if (signal?.aborted) return failure('canceled');
    const release = lock.tryAcquire({}, {});
    return release ? { ok: true as const, binaries, release } : failure('busy');
  };
  // Why-comment — conversion is a host capability with local process risk, not a dependency of portable media services.
  return {
    async transcodeStaged({ input, consume }, { signal, maxOutputBytes = maxInputBytes } = {}) {
      const prepared = await prepare(input, signal);
      if (!prepared.ok) return prepared;
      const { binaries: { ffmpeg }, release } = prepared;
      try {
        let output: StagedMediaFile;
        try {
          const encoder = await selectH264Encoder({ command: ffmpeg, runProcess }, { timeoutMs, signal });
          const { path, args } = stagedCommand({ input, maxOutputBytes, signal, encoder });
          await runProcess({ command: ffmpeg, args },
            { timeoutMs, maxOutputBytes: DIAGNOSTIC_OUTPUT_BYTES, onStdoutChunk: discardStdout, ...stagedSignalOptions(signal) });
          if (stagedAbortRequested(signal)) return failure("canceled");
          output = await sealStagedFile({ root: input.root, path, maxBytes: maxOutputBytes }, stagedSignalOptions(signal));
        } catch (error) {
          return failure(stagedProcessFailureReason(error, signal), signal?.aborted ? undefined : unavailableMessage(error));
        }
        if (stagedAbortRequested(signal)) return failure("canceled");
        return { ok: true, value: await consume(output) };
      } finally { release(); }
    },
    async transcode(request, { signal, maxOutputBytes = maxInputBytes } = {}) {
      const { input } = request;
      const maxWidth = outputWidth(request);
      if (maxWidth === undefined) return failure("invalid", "Video width must be at least two pixels.");
      const prepared = await prepare(input, signal);
      if (!prepared.ok) return prepared;
      const { binaries, release } = prepared;
      return transcodeHoldingLock({ release, tempDir, run: { binaries, input, signal, maxOutputBytes, timeoutMs, runProcess, sniffContentType, failure, maxWidth } });
    },
  };
}
