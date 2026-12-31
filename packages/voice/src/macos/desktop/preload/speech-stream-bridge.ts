/**
 * @file The renderer side of live recognition, bundled into the preload like the rest of this
 * folder. Audio is sent one message at a time; whatever arrives meanwhile is joined into the next,
 * so a slow main process is never handed an unbounded queue of messages.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { MAX_STREAM_CHUNK_SAMPLES, speechStreamChannels } from "./channels.js";
import type { SpeechRendererIpcPort } from "./renderer-ipc-port.js";
import type { OpenTranscriptionStream, TranscriptionResult, TranscriptionStream } from "../../../index.js";

// A minute of capture at 48 kHz, plus room. Waiting audio past this means main has stopped reading.
const MAX_WAITING_SAMPLES = 48_000 * 90;

const logger = createConsoleLogger({ prefix: "[voice]" });

/** Only the class of failure is logged: the message can quote a path or the words. */
function logStreamProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;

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

function createStream(invoke: Invoke, channels: ReturnType<typeof speechStreamChannels>, id: string, unsubscribe: () => void): TranscriptionStream {
  const waiting: Float32Array[] = [];
  let waitingSamples = 0;
  let sending: Promise<void> | undefined;
  let broken = false;
  let closed = false;

  async function send(): Promise<void> {
    while (!broken && waiting.length > 0) {
      const message = takeMessage(waiting);
      waitingSamples -= message.length;
      broken = await invoke(channels.audio, id, message).then((accepted) => accepted !== true, () => true);
    }
    sending = undefined;
  }
  // The main process drops an abandoned stream by itself, so a failed cancel costs nothing.
  const release = () => invoke(channels.cancel, id).then(() => undefined, () => undefined);
  function close(): void {
    closed = true;
    unsubscribe();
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
      return await invoke(channels.finish, id) as TranscriptionResult;
    },
    cancel() {
      if (closed) return;
      close();
      waiting.length = 0;
      void release();
    },
  };
}

export function createSpeechStreamOpener({ ipcRenderer, channelNamespace }: {
  ipcRenderer: SpeechRendererIpcPort & Required<Pick<SpeechRendererIpcPort, "on">>;
  channelNamespace: string;
}): OpenTranscriptionStream {
  const channels = speechStreamChannels({ channelNamespace });
  const invoke: Invoke = (channel, ...args) => ipcRenderer.invoke({ channel }, { args });
  return async ({ sampleRate, onPartial }) => {
    // A main process without these handlers rejects: there is no live recognition to be had.
    const id = await orFallback({ work: () => invoke(channels.start, sampleRate), fallback: undefined, step: "start live speech recognition" }, { observe: logStreamProblem });
    if (typeof id !== "string") return undefined;
    const unsubscribe = ipcRenderer.on({ channel: channels.partial, listener: (payload) => {
      const { streamId, text } = payload as { streamId?: unknown; text?: unknown };
      if (streamId === id && typeof text === "string") onPartial(text);
    } });
    return createStream(invoke, channels, id, unsubscribe);
  };
}
