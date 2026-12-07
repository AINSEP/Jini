import { stopTracks, VoiceCaptureError } from "./capture-support.js";

export interface RecorderLimits {
  maxDurationMs: number;
  maxBytes: number;
}

type RecordedClip = { blob: Blob; mimeType: string };
type RecordingOutcome = RecordedClip | { failure: VoiceCaptureError };

interface RecorderSession {
  stop(): Promise<RecordingOutcome>;
  cancel(): void;
}
interface StartRecorderArgs {
  recorder: MediaRecorder;
  stream: MediaStream;
  limits: RecorderLimits;
  onDurationLimit: (() => void) | undefined;
}

// Request periodic chunks so size is checked while recording, not after holding the entire clip.
const CHUNK_INTERVAL_MS = 250;

function collectClip(recorder: MediaRecorder, chunks: Blob[], mimeType: string): RecordingOutcome {
  if (!chunks.length) return { failure: new VoiceCaptureError("empty-recording") };
  const actualType = mimeType || recorder.mimeType;
  if (!actualType) return { failure: new VoiceCaptureError("recording-type-unknown") };
  return { blob: new Blob(chunks, { type: actualType }), mimeType: actualType };
}

function beginRecording(recorder: MediaRecorder, reject: (failure: VoiceCaptureError) => void): void {
  try {
    recorder.start(CHUNK_INTERVAL_MS);
  } catch (cause) {
    const failure = new VoiceCaptureError("recording-failed", { cause });
    reject(failure);
    throw failure;
  }
}

function scheduleDurationStop({ stop, maxDurationMs, onDurationLimit }: {
  stop: RecorderSession["stop"];
  maxDurationMs: number;
  onDurationLimit: (() => void) | undefined;
}): ReturnType<typeof setTimeout> {
  // Reaching the cap ends capture, but only the caller's explicit release may transcribe.
  // The hold controller now uses this notification to run the same release path at the limit.
  return setTimeout(() => {
    void stop();
    onDurationLimit?.();
  }, maxDurationMs);
}

/** Owns the stream as soon as the recorder is constructed, including failure before start returns. */
export function startRecorderSession({ recorder, stream, limits, onDurationLimit }: StartRecorderArgs): RecorderSession {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let released = false;
  let resolve!: (outcome: RecordingOutcome) => void;
  // An asynchronous recorder error is retained until release instead of becoming an unhandled rejection.
  const outcome = new Promise<RecordingOutcome>(done => { resolve = done; });
  const chunks: Blob[] = [];
  let bytes = 0;
  let mimeType = "";

  function release(): void {
    if (released) return;
    released = true;
    clearTimeout(timer);
    stopTracks(stream);
  }

  function finish(result: RecordingOutcome): void {
    recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
    chunks.length = 0;
    release();
    resolve(result);
  }

  function stop(): Promise<RecordingOutcome> {
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch (cause) {
      finish({ failure: new VoiceCaptureError("recording-failed", { cause }) });
    } finally {
      release();
    }
    return outcome;
  }

  function reject(failure: VoiceCaptureError): void {
    finish({ failure });
    void stop();
  }

  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return;
    bytes += data.size;
    if (bytes > limits.maxBytes) {
      reject(new VoiceCaptureError("recording-too-large"));
      return;
    }
    chunks.push(data);
    mimeType ||= data.type;
  };
  recorder.onerror = cause => reject(new VoiceCaptureError("recording-failed", { cause }));
  recorder.onstop = () => finish(collectClip(recorder, chunks, mimeType));

  beginRecording(recorder, reject);
  timer = scheduleDurationStop({ stop, maxDurationMs: limits.maxDurationMs, onDurationLimit });
  return { stop, cancel: () => reject(new VoiceCaptureError("capture-cancelled")) };
}
