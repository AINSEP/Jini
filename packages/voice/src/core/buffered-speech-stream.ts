/**
 * @file The sending side of a live stream over any message transport. Audio is sent one message at a
 * time; whatever arrives meanwhile is joined into the next, so a slow receiver is never handed an
 * unbounded queue of messages.
 */
import type { TranscriptionStream } from "../contracts/speech-stream.js";
import type { TranscriptionResult } from "../contracts/transcription-result.js";
import { MAX_STREAM_CHUNK_SAMPLES } from "./speech-stream-limits.js";

// A minute of capture at 48 kHz, plus room. Waiting audio past this means the receiver has stopped reading.
const MAX_WAITING_SAMPLES = 48_000 * 90;

/** One stream the receiver has already opened. */
export interface SpeechStreamWire {
  /** False when the receiver dropped the stream. */
  audio(samples: Float32Array): Promise<boolean>;
  finish(): Promise<TranscriptionResult>;
  cancel(): Promise<void>;
  /** Stop delivering partial words. */
  mute(): void;
}

/** Join waiting chunks into one message, leaving what does not fit for the next. */
function takeMessage(waiting: Float32Array[]): Float32Array {
  let length = 0;
  let taken = 0;
  while (taken < waiting.length && length + waiting[taken]!.length <= MAX_STREAM_CHUNK_SAMPLES) {
    length += waiting[taken]!.length;
    taken += 1;
  }
  if (taken === 0) {
    const first = waiting[0]!;
    waiting[0] = first.subarray(MAX_STREAM_CHUNK_SAMPLES);
    return first.slice(0, MAX_STREAM_CHUNK_SAMPLES);
  }
  const message = new Float32Array(length);
  let offset = 0;
  for (const chunk of waiting.splice(0, taken)) {
    message.set(chunk, offset);
    offset += chunk.length;
  }
  return message;
}

export function createBufferedSpeechStream(wire: SpeechStreamWire): TranscriptionStream {
  const waiting: Float32Array[] = [];
  let waitingSamples = 0;
  let sending: Promise<void> | undefined;
  let broken = false;
  let closed = false;

  async function send(): Promise<void> {
    while (!broken && waiting.length > 0) {
      const message = takeMessage(waiting);
      waitingSamples -= message.length;
      broken = await wire.audio(message).then((accepted) => !accepted, () => true);
    }
    sending = undefined;
  }
  // The receiver drops an abandoned stream by itself, so a failed cancel costs nothing.
  const release = () => wire.cancel().then(() => undefined, () => undefined);
  function close(): void {
    closed = true;
    wire.mute();
  }

  return {
    write(samples) {
      if (broken || closed) return;
      waiting.push(samples);
      waitingSamples += samples.length;
      if (waitingSamples > MAX_WAITING_SAMPLES) broken = true;
      sending ??= send();
    },
    async finish() {
      close();
      await sending;
      if (broken) {
        void release();
        throw new Error("Live speech recognition stopped.");
      }
      return await wire.finish();
    },
    cancel() {
      if (closed) return;
      close();
      waiting.length = 0;
      void release();
    },
  };
}
