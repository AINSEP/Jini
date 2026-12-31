/**
 * @file The renderer side of live recognition, bundled into the preload like the rest of this
 * folder. Audio is sent one message at a time; whatever arrives meanwhile is joined into the next,
 * so a slow main process is never handed an unbounded queue of messages.
 * The queue itself is `core/buffered-speech-stream.ts`; this file carries it over IPC.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { createBufferedSpeechStream, type SpeechStreamWire } from "../../../core/buffered-speech-stream.js";
import { speechStreamChannels } from "./channels.js";
import type { SpeechRendererIpcPort } from "./renderer-ipc-port.js";
import type { OpenTranscriptionStream, TranscriptionResult } from "../../../index.js";

const logger = createConsoleLogger({ prefix: "[voice]" });

/** Only the class of failure is logged: the message can quote a path or the words. */
function logStreamProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;

function ipcWire(invoke: Invoke, channels: ReturnType<typeof speechStreamChannels>, id: string, unsubscribe: () => void): SpeechStreamWire {
  return {
    audio: async (samples) => await invoke(channels.audio, id, samples) === true,
    finish: async () => await invoke(channels.finish, id) as TranscriptionResult,
    cancel: async () => { await invoke(channels.cancel, id); },
    mute: unsubscribe,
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
    return createBufferedSpeechStream(ipcWire(invoke, channels, id, unsubscribe));
  };
}
