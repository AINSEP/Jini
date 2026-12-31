/**
 * @file One live recognition: a helper process speaking `speech-stream-protocol.ts`. Every way it
 * can go wrong ends the same way, with the process killed and `finish` rejected, because the
 * caller still holds the whole recording.
 */
import { observed, orFallbackSync } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { TranscriptionStream, TranscriptionStreamRequest } from "../contracts/speech-stream.js";
import type { TranscriptionResult } from "../contracts/speech-transcription.js";
import { audioFrame, createMessageReader, endFrame, type HelperStreamMessage } from "./speech-stream-protocol.js";

/** The part of a Node child process used here, so a test can supply a fake one. */
export interface HelperStreamProcess {
  stdin: {
    write(data: Uint8Array): unknown;
    end(): unknown;
    readonly writableLength: number;
    on(event: "error", listener: () => void): unknown;
  };
  stdout: { setEncoding(encoding: "utf8"): unknown; on(event: "data", listener: (chunk: string) => void): unknown };
  on(event: "error" | "close", listener: () => void): unknown;
  kill(signal: "SIGKILL"): unknown;
}
export type SpawnHelperStream = (args: { file: string; args: string[] }) => HelperStreamProcess;

export interface HelperStreamLimits {
  /** Covers the macOS permission question, which the helper waits 15 seconds for. */
  readyTimeoutMs?: number;
  finalTimeoutMs?: number;
  /** Audio the helper has not yet read. Past this it is not keeping up. */
  maxBufferedBytes?: number;
}

const READY_TIMEOUT_MS = 20_000;
const FINAL_TIMEOUT_MS = 8_000;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

const logger = createConsoleLogger({ prefix: "[voice]" });

/** Only the class of failure is logged: the message can quote a path or the words. */
function logStreamProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}

function createSession(child: HelperStreamProcess, onPartial: (text: string) => void, limits: Required<HelperStreamLimits>) {
  const ready = deferred<boolean>();
  const final = deferred<TranscriptionResult>();
  // Nobody awaits the transcript of a cancelled or never-opened stream.
  observed({ promise: final.promise });
  let over = false;
  let ending = false;
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(fail, limits.readyTimeoutMs);

  function close(): void {
    over = true;
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
  function fail(): void {
    if (over) return;
    close();
    ready.resolve(false);
    final.reject(new Error("Live speech recognition stopped."));
  }
  const handlers: { [K in HelperStreamMessage["type"]]: (message: Extract<HelperStreamMessage, { type: K }>) => void } = {
    ready: () => {
      clearTimeout(timer);
      ready.resolve(true);
    },
    partial: ({ text }) => onPartial(text),
    final: ({ text, elapsedMs }) => {
      // A transcript of a recording that had not ended would miss its last words.
      if (!ending) fail();
      else {
        close();
        final.resolve({ text, elapsedMs });
      }
    },
    error: fail,
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", createMessageReader((message) => {
    if (over) return;
    if (!message) fail();
    else (handlers[message.type] as (value: HelperStreamMessage) => void)(message);
  }));
  child.stdin.on("error", fail);
  child.on("error", fail);
  child.on("close", fail);

  const stream: TranscriptionStream = {
    write(samples) {
      if (over || ending) return;
      if (child.stdin.writableLength > limits.maxBufferedBytes) fail();
      else child.stdin.write(audioFrame(samples));
    },
    finish() {
      if (over || ending) return final.promise;
      ending = true;
      timer = setTimeout(fail, limits.finalTimeoutMs);
      child.stdin.write(endFrame());
      child.stdin.end();
      return final.promise;
    },
    cancel: fail,
  };
  return { ready: ready.promise, stream };
}

/** Start the helper and wait until it takes audio. `undefined` if it never does. */
export async function openHelperStream(
  { spawn, file, args, onPartial }: { spawn: SpawnHelperStream; file: string; args: string[]; onPartial: TranscriptionStreamRequest["onPartial"] },
  { readyTimeoutMs = READY_TIMEOUT_MS, finalTimeoutMs = FINAL_TIMEOUT_MS, maxBufferedBytes = MAX_BUFFERED_BYTES }: HelperStreamLimits = {},
): Promise<TranscriptionStream | undefined> {
  // Not being able to start it is the same as not having it; the finished recording reports why.
  const child = orFallbackSync<HelperStreamProcess | undefined>({ work: () => spawn({ file, args }), fallback: undefined, step: "start the speech helper" }, { observe: logStreamProblem });
  if (!child) return undefined;
  const session = createSession(child, onPartial, { readyTimeoutMs, finalTimeoutMs, maxBufferedBytes });
  return await session.ready ? session.stream : undefined;
}
