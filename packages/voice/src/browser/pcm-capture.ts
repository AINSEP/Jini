/**
 * @file The one impure piece of this feature: actual microphone capture via the Web Audio API,
 * and the one call out to `SpeechBridge.transcribe`. the host's push-to-talk hook takes this
 * behind an injectable `PushToTalkCapture` interface so its own orchestration (state transitions,
 * error handling, calling `onTranscript`) is testable against a fake. This file's capture,
 * transcription and cleanup paths are tested with Web Audio boundary fakes in
 * `mic-capture.unit.test.ts`; no real microphone is opened by that test.
 *
 * Uses `ScriptProcessorNode` rather than an `AudioWorklet`. It is the deprecated API, kept here
 * deliberately for this first cut: an `AudioWorklet` needs its processor module loaded from a
 * separate URL (`audioContext.audioWorklet.addModule(...)`), which this Vite-bundled admin app has
 * no existing convention for serving — solving that packaging question is a reasonable follow-up,
 * not a blocker for a working v1. `ScriptProcessorNode` still works in every browser Electron ships.
 * This is now a reusable browser adapter, and the Voice hook accepts a capture source.
 */

import { observed } from "@jini-ai/core/errors/idioms";
import type { PushToTalkCapture, VoiceInputSource } from "../contracts/capture.js";
import type { SpeechBridge, TranscriptionResult } from "../contracts/speech-transcription.js";
import { DEFAULT_DURATION_MS, stopTracks, supportsMicrophone, VoiceCaptureError } from "./capture-support.js";
import { startLiveWords, type LiveWords } from "./live-words.js";

const CAPTURE_BUFFER_SIZE = 4096;
const CAPTURE_CHANNEL_COUNT = 1;
const CANCELLED = "capture-cancelled";

function supportsPcmCapture(): boolean {
  return supportsMicrophone() && typeof AudioContext === "function";
}

/**
 * Concatenates every captured chunk into one contiguous buffer — `voicePort.transcribe` takes one
 * complete recording, not a stream of chunks.
 * @complexity Time/space: O(n) in total sample count.
 */
function concatFloat32Chunks({ chunks }: { chunks: Float32Array[] }, _options = {}): Float32Array {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const combined = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return combined;
}

interface PcmGraph {
  stream: MediaStream;
  acceptingFrames: boolean;
  context?: AudioContext;
  processor?: ScriptProcessorNode;
  timer?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
}

function connectGraph(graph: PcmGraph, onChunk: (chunk: Float32Array) => void): void {
  const context = graph.context = new AudioContext();
  const source = context.createMediaStreamSource(graph.stream);
  const processor = graph.processor = context.createScriptProcessor(CAPTURE_BUFFER_SIZE, CAPTURE_CHANNEL_COUNT, CAPTURE_CHANNEL_COUNT);
  processor.onaudioprocess = (audioEvent) => {
    // A queued callback can still run after the processor has been detached.
    if (!graph.acceptingFrames) return;
    // Copy out of the input buffer — it is reused by the audio graph after this callback returns.
    onChunk(new Float32Array(audioEvent.inputBuffer.getChannelData(0)));
  };
  source.connect(processor);
  // Some browsers only fire `onaudioprocess` once the node is in the graph's path to the
  // destination, even though this app never plays the captured audio back.
  processor.connect(context.destination);
}

async function disposeGraph(graph: PcmGraph): Promise<void> {
  const { context, processor, stream } = graph;
  graph.acceptingFrames = false;
  clearTimeout(graph.timer);
  stopTracks(stream);
  if (processor) {
    processor.onaudioprocess = null;
    processor.disconnect();
  }
  if (context && context.state !== "closed") await context.close();
}

function closeGraph(graph: PcmGraph): Promise<void> {
  graph.closing ??= disposeGraph(graph);
  return graph.closing;
}

function boundPcmDuration(graph: PcmGraph, onDurationLimit?: () => void): void {
  graph.timer = setTimeout(() => {
    // Retain the cleanup result for release or cancellation without an unhandled timer rejection.
    observed({ promise: closeGraph(graph) });
    onDurationLimit?.();
  }, DEFAULT_DURATION_MS);
}

/** Only a caller that shows words, over a bridge that can stream, gets a live recognizer. */
function liveWords(voicePort: SpeechBridge, graph: PcmGraph, onPreview: ((text: string) => void) | undefined): LiveWords | undefined {
  if (!voicePort.openStream || !onPreview || !graph.context) return undefined;
  return startLiveWords({ open: (request) => voicePort.openStream!(request), sampleRate: graph.context.sampleRate, onWords: onPreview });
}

/**
 * Builds a real, microphone-backed {@link PushToTalkCapture}.
 * If cancelled during a permission request, `start` rejects when the browser settles it.
 *
 * @param voicePort - Already confirmed available by the caller (the host's push-to-talk hook only
 *   constructs this when the host's voice-port getter returned non-null).
 *   Prefer composing it via the Voice source, which also checks capture support before probing.
 * @complexity Time/space: O(1) to construct; `start`/`stopAndTranscribe` are O(n) in recording
 *   length plus the recognizer's own cost.
 */
export function createMicPushToTalkCapture(voicePort: SpeechBridge): PushToTalkCapture {
  let graph: PcmGraph | undefined;
  let chunks: Float32Array[] = [];
  let phase: "idle" | "starting" | "recording" | "closed" = "idle";
  let cancelled = false;
  let live: LiveWords | undefined;

  async function discardGraph(): Promise<void> {
    const owned = graph;
    graph = undefined;
    chunks = [];
    if (owned) await closeGraph(owned);
  }

  async function start({ onDurationLimit, onPreview }: Parameters<PushToTalkCapture["start"]>[0] = {}): Promise<void> {
    if (phase !== "idle") throw new VoiceCaptureError("capture-already-started");
    if (!supportsPcmCapture()) throw new VoiceCaptureError("capture-unavailable");
    phase = "starting";
    try {
      // The browser prompt cannot be aborted. Stay pending so the session cannot open a second
      // prompt, but treat either result as cancellation once this hold no longer owns it.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((error: unknown) => {
        if (cancelled) throw new VoiceCaptureError(CANCELLED, { cause: error });
        throw error;
      });
      if (cancelled) {
        stopTracks(stream);
        throw new VoiceCaptureError(CANCELLED);
      }
      graph = { stream, acceptingFrames: true };
      connectGraph(graph, (chunk) => {
        chunks.push(chunk);
        live?.write(chunk);
      });
      live = liveWords(voicePort, graph, onPreview);
      boundPcmDuration(graph, onDurationLimit);
      phase = "recording";
    } catch (error) {
      phase = "closed";
      await discardGraph();
      throw error;
    }
  }

  async function cancel(): Promise<void> {
    phase = "closed";
    cancelled = true;
    const preview = live;
    live = undefined;
    try {
      preview?.cancel();
    } finally {
      await discardGraph();
    }
  }

  async function stopAndTranscribe(): Promise<TranscriptionResult> {
    if (phase === "starting") await cancel();
    if (phase === "closed") throw new VoiceCaptureError(CANCELLED);
    phase = "closed";
    const captured = chunks;
    const sampleRate = graph?.context?.sampleRate ?? 16000;
    await discardGraph();
    if (cancelled) throw new VoiceCaptureError(CANCELLED);
    const streamed = await live?.finish();
    // A cancel can arrive while the final text is on its way.
    if (cancelled) throw new VoiceCaptureError(CANCELLED);
    return streamed ?? voicePort.transcribe({ samples: concatFloat32Chunks({ chunks: captured }), sampleRate });
  }

  return { start, stopAndTranscribe, cancel };
}

/** Pair browser PCM recording with a host's explicit renderer speech bridge. */
export function createPcmVoiceSource(bridge: SpeechBridge): VoiceInputSource {
  return {
    async isAvailable(): ReturnType<VoiceInputSource["isAvailable"]> {
      if (!supportsPcmCapture()) {
        return { available: false, reason: "capture-unavailable" };
      }
      return bridge.isAvailable();
    },
    createCapture: () => createMicPushToTalkCapture(bridge),
  };
}
