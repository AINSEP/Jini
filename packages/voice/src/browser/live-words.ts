/**
 * @file The live-recognition side of one recording. It may fail or never start: the caller keeps
 * every sample, so all that is ever lost is the preview.
 */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { OpenTranscriptionStream, TranscriptionStream } from "../contracts/speech-stream.js";
import type { TranscriptionResult } from "../contracts/speech-transcription.js";

const logger = createConsoleLogger({ prefix: "[voice]" });

function logStreamProblem(message: string, error: unknown): void {
  logger.warn({ message }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

export interface LiveWords {
  write(samples: Float32Array): void;
  /** The final transcript, or `undefined` when the whole recording must be transcribed instead. */
  finish(): Promise<TranscriptionResult | undefined>;
  cancel(): void;
}

export function startLiveWords(
  { open, sampleRate, onWords }: { open: OpenTranscriptionStream; sampleRate: number; onWords: (text: string) => void },
): LiveWords {
  let stream: TranscriptionStream | undefined;
  let closed = false;
  // Said while the recognizer was still starting; it must hear the recording from the beginning.
  let early: Float32Array[] = [];

  async function connect(): Promise<void> {
    const opened = await open({ sampleRate, onPartial: (text) => { if (!closed) onWords(text); } });
    if (closed) opened?.cancel();
    else adopt(opened);
    early = [];
  }
  function adopt(opened: TranscriptionStream | undefined): void {
    if (!opened) return;
    stream = opened;
    for (const samples of early) opened.write(samples);
  }
  void connect().catch((error: unknown) => logStreamProblem("Could not start live speech recognition", error));

  function close(): TranscriptionStream | undefined {
    closed = true;
    early = [];
    return stream;
  }

  return {
    write(samples) {
      if (closed) return;
      if (stream) stream.write(samples);
      else early.push(samples);
    },
    async finish() {
      // Not waiting for a recognizer that is still starting: the recording is already complete.
      const opened = close();
      if (!opened) return undefined;
      try {
        return await opened.finish();
      } catch (error) {
        logStreamProblem("Live speech recognition failed; transcribing the recording", error);
        return undefined;
      }
    },
    cancel() {
      close()?.cancel();
      stream = undefined;
    },
  };
}
