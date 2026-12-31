/**
 * @file Live recognition from a web page, over the handler in `../http`. It is an
 * `OpenTranscriptionStream`, so it resolves `undefined` whenever there is no live stream to be had
 * and the caller transcribes the finished recording instead.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { SPEECH_STREAM_ID_PARAM, SPEECH_STREAM_RATE_PARAM, type SpeechStreamAction, type StreamAudioReply, type StreamPartialLine, type StreamStartedLine } from "../contracts/speech-stream-http.js";
import type { OpenTranscriptionStream } from "../contracts/speech-stream.js";
import type { TranscriptionResult } from "../contracts/transcription-result.js";
import { createBufferedSpeechStream, type SpeechStreamWire } from "../core/buffered-speech-stream.js";

const logger = createConsoleLogger({ prefix: "[voice]" });

/** Only the class of failure is logged: the message can quote a path or the words. */
function logProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

export interface HttpSpeechStreamOptions {
  /** Extra request headers, such as the host's credential or CSRF token. */
  headers?: (() => Record<string, string> | Promise<Record<string, string>>) | undefined;
}

type Post = (action: SpeechStreamAction, params: Record<string, string>, init?: RequestInit) => Promise<Response>;

function createPost({ url, fetch: send }: { url: string; fetch: typeof fetch }, { headers }: HttpSpeechStreamOptions): Post {
  return async (action, params, init = {}) => send(`${url.replace(/\/$/, "")}/${action}?${new URLSearchParams(params)}`, {
    ...init, method: "POST", credentials: "same-origin",
    headers: { ...await headers?.(), ...init.headers as Record<string, string> | undefined },
  });
}

/** The JSON lines of a response, including a last one with no newline. */
async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffered += done ? "\n" : decoder.decode(value, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop()!;
      for (const line of lines.filter(Boolean)) yield JSON.parse(line) as Record<string, unknown>;
      if (done) return;
    }
  } finally {
    void reader.cancel().catch((error: unknown) => logProblem({ error, step: "close live words" }));
    reader.releaseLock();
  }
}

async function startStream(post: Post, sampleRate: number, signal: AbortSignal) {
  const response = await post("start", { [SPEECH_STREAM_RATE_PARAM]: String(sampleRate) }, { signal });
  if (!response.ok || !response.body) return undefined;
  const lines = jsonLines(response.body);
  const id = ((await lines.next()).value as Partial<StreamStartedLine> | undefined)?.streamId;
  if (typeof id === "string") return { id, lines };
  await lines.return(undefined);
  return undefined;
}

/** Delivers partial words until the server ends the response or the stream is muted. */
async function listen(lines: AsyncGenerator<Record<string, unknown>>, onPartial: (text: string) => void, muted: () => boolean): Promise<void> {
  for await (const line of lines) {
    const text = (line as Partial<StreamPartialLine>).partial;
    if (typeof text === "string" && !muted()) onPartial(text);
  }
}

function httpWire(post: Post, id: string, { mute, hangUp }: { mute(): void; hangUp(): void }): SpeechStreamWire {
  const params = { [SPEECH_STREAM_ID_PARAM]: id };
  return {
    async audio(samples) {
      // A copy owns exactly these samples: the caller's view can be part of a larger buffer.
      const response = await post("audio", params, { body: samples.slice().buffer as ArrayBuffer, headers: { "content-type": "application/octet-stream" } });
      return response.ok && (await response.json() as Partial<StreamAudioReply>).accepted === true;
    },
    async finish() {
      try {
        const response = await post("finish", params);
        if (!response.ok) throw new Error(`Live speech recognition failed (HTTP ${response.status}).`);
        return await response.json() as TranscriptionResult;
      } finally { hangUp(); }
    },
    async cancel() {
      try { await post("cancel", params); }
      finally { hangUp(); }
    },
    mute,
  };
}

/**
 * Build the opener for the handler mounted at `url`. `fetch` is the page's own, injected. Use it as a
 * `SpeechBridge`'s `openStream`.
 */
export function createHttpSpeechStreamOpener(required: { url: string; fetch: typeof fetch }, options: HttpSpeechStreamOptions = {}): OpenTranscriptionStream {
  const post = createPost(required, options);
  return async ({ sampleRate, onPartial }) => {
    // Held open for the partials; closing it also tells the server this page is gone.
    const connection = new AbortController();
    const started = await orFallback({ work: () => startStream(post, sampleRate, connection.signal), fallback: undefined, step: "start live speech recognition" }, { observe: logProblem });
    if (!started) {
      connection.abort();
      return undefined;
    }
    let muted = false;
    void listen(started.lines, onPartial, () => muted).catch((error: unknown) => {
      if (!connection.signal.aborted) logProblem({ error, step: "read live words" });
    });
    return createBufferedSpeechStream(httpWire(post, started.id, { mute: () => { muted = true; }, hangUp: () => connection.abort() }));
  };
}
