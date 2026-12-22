import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import type { EncodedAudioTranscriber, TranscriptionResult } from "../contracts/speech-transcription.js";
import { DEFAULT_DURATION_MS, stopTracks, supportsMicrophone, VoiceCaptureError } from "./capture-support.js";
import { startRecorderSession, type RecorderLimits } from "./media-recorder-session.js";

type Encoding = Pick<MediaRecorderCaptureOptions, "mimeTypes" | "audioBitsPerSecond">;

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const MAX_BROWSER_TIMER_MS = 2 ** 31 - 1;

export interface MediaRecorderCaptureOptions extends Partial<RecorderLimits> {
  /** Recording formats in order of preference. The browser's default applies when none is supported. */
  mimeTypes?: readonly string[] | undefined;
  /** Requested encoder bitrate. Lower it to keep long clips within `maxBytes`. */
  audioBitsPerSecond?: number | undefined;
}

function checkedLimits(
  { maxDurationMs = DEFAULT_DURATION_MS, maxBytes = DEFAULT_MAX_BYTES }: MediaRecorderCaptureOptions,
): RecorderLimits {
  if (!Number.isSafeInteger(maxDurationMs) || maxDurationMs <= 0 || maxDurationMs > MAX_BROWSER_TIMER_MS) {
    throw new VoiceCaptureError("invalid-recording-limits");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new VoiceCaptureError("invalid-recording-limits");
  return { maxDurationMs, maxBytes };
}

function checkedEncoding({ mimeTypes, audioBitsPerSecond }: MediaRecorderCaptureOptions): Encoding {
  if (audioBitsPerSecond !== undefined && (!Number.isSafeInteger(audioBitsPerSecond) || audioBitsPerSecond <= 0)) {
    throw new VoiceCaptureError("invalid-recording-limits");
  }
  return { mimeTypes, audioBitsPerSecond };
}

function recorderOptions({ mimeTypes, audioBitsPerSecond }: Encoding): MediaRecorderOptions {
  const mimeType = mimeTypes?.find(type => MediaRecorder.isTypeSupported(type));
  return {
    ...(mimeType === undefined ? {} : { mimeType }),
    ...(audioBitsPerSecond === undefined ? {} : { audioBitsPerSecond }),
  };
}

function supportsEncodedCapture(): boolean {
  return supportsMicrophone() && typeof MediaRecorder === "function";
}

function createRecorder(stream: MediaStream, encoding: Encoding): MediaRecorder {
  try {
    return new MediaRecorder(stream, recorderOptions(encoding));
  } catch (cause) {
    stopTracks(stream);
    throw new VoiceCaptureError("recording-failed", { cause });
  }
}

/** Create a single bounded capture session. Browser APIs are acquired on start, never on import. */
export function createMediaRecorderCapture(
  transcriber: EncodedAudioTranscriber,
  options: MediaRecorderCaptureOptions = {},
): PushToTalkCapture {
  const limits = checkedLimits(options);
  const encoding = checkedEncoding(options);
  let session: ReturnType<typeof startRecorderSession> | undefined;
  let started = false;
  let stopping = false;
  let cancelled = false;

  async function start({ onDurationLimit }: { onDurationLimit?: () => void } = {}): Promise<void> {
    if (started || cancelled) throw new VoiceCaptureError("capture-already-started");
    if (!supportsEncodedCapture()) throw new VoiceCaptureError("capture-unavailable");
    started = true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (cancelled) {
      stopTracks(stream);
      return;
    }
    session = startRecorderSession({ stream, recorder: createRecorder(stream, encoding), limits, onDurationLimit });
  }

  async function cancel(): Promise<void> {
    cancelled = true;
    session?.cancel();
    session = undefined;
  }

  async function stopAndTranscribe(): Promise<TranscriptionResult> {
    if (stopping) throw new VoiceCaptureError("capture-already-stopped");
    if (!session) {
      await cancel();
      throw new VoiceCaptureError("capture-cancelled");
    }
    stopping = true;
    const result = await session.stop();
    session = undefined;
    if (cancelled) throw new VoiceCaptureError("capture-cancelled");
    if ("failure" in result) throw result.failure;
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    // Release/cancel can race both the final recorder event and the asynchronous Blob read.
    if (cancelled) throw new VoiceCaptureError("capture-cancelled");
    return transcriber.transcribe({ bytes, mimeType: result.mimeType });
  }

  return { start, stopAndTranscribe, cancel };
}

/** Pair encoded browser capture with a host transcriber, without probing permission or networking. */
export function createMediaRecorderVoiceSource(
  transcriber: EncodedAudioTranscriber,
  options: MediaRecorderCaptureOptions = {},
): VoiceInputSource {
  // Reject bad options when the source is built, not on the first hold.
  checkedLimits(options);
  checkedEncoding(options);
  return {
    async isAvailable(): ReturnType<VoiceInputSource["isAvailable"]> {
      if (!supportsEncodedCapture()) return { available: false, reason: "capture-unavailable" };
      return { available: true };
    },
    createCapture: () => createMediaRecorderCapture(transcriber, options),
  };
}
