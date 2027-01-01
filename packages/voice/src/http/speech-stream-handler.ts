/**
 * @file Serves live recognition over HTTP as a Fetch API handler, over a host's transcription port.
 * The host mounts it on its own server and supplies the authorization check; there is no default.
 * A stream that breaks a limit is dropped, not queued: the page still holds the whole recording and
 * transcribes that instead.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import {
  SPEECH_STREAM_ID_PARAM, SPEECH_STREAM_RATE_PARAM,
  type SpeechStreamAction, type StreamAudioReply, type StreamPartialLine, type StreamStartedLine,
} from "../contracts/speech-stream-http.js";
import type { TranscriptionPort } from "../contracts/wav-transcription.js";
import { MAX_PARTIAL_CHARS, STREAM_IDLE_TIMEOUT_MS, withinStreamBudget } from "../core/speech-stream-limits.js";
import { readAudio } from "./speech-stream-audio.js";
import { createHttpStreamTable, type HttpStreamEntry, type HttpStreamTable } from "./speech-stream-table.js";

export interface SpeechStreamHttpLimits {
  /** Streams open at once, over all callers. */
  maxStreams?: number | undefined;
  /** Samples one stream may carry; the default is five minutes at 48 kHz. */
  maxSamples?: number | undefined;
  /** How long one stream may stay open. */
  maxDurationMs?: number | undefined;
  /** A recording with no audio or release for this long is dropped. */
  idleTimeoutMs?: number | undefined;
  now?: (() => number) | undefined;
}

export interface SpeechStreamHttpHandler {
  handle(request: Request): Promise<Response>;
  /** Stops every recognizer and ends every open response. */
  dispose(): void;
}

// A reader that stops reading gets no further partials until it catches up.
const MAX_UNREAD_LINES = 16;
const logger = createConsoleLogger({ prefix: "[voice]" });

function logProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

interface Context {
  port: Pick<TranscriptionPort, "openStream">;
  table: HttpStreamTable;
  maxSamples: number;
  now: () => number;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const noStream = () => json({ streamId: null } satisfies StreamStartedLine);
const audioReply = (accepted: boolean, status?: number) => json({ accepted } satisfies StreamAudioReply, status);
const streamIdOf = (url: URL) => url.searchParams.get(SPEECH_STREAM_ID_PARAM) ?? "";

/** The response that names the stream, then carries its partial words. */
function partialChannel(onClosed: () => void) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    start: (started) => { controller = started; },
    cancel: () => { open = false; onClosed(); },
  });
  return {
    body,
    send(line: unknown): void {
      if (open && (controller.desiredSize ?? 0) > -MAX_UNREAD_LINES) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
    },
    end(): void {
      if (open) controller.close();
      open = false;
    },
  };
}

function sampleRateOf(url: URL): number | undefined {
  const rate = Number(url.searchParams.get(SPEECH_STREAM_RATE_PARAM));
  return Number.isInteger(rate) && rate >= 8_000 && rate <= 192_000 ? rate : undefined;
}

async function start(context: Context, request: Request, url: URL): Promise<Response> {
  const sampleRate = sampleRateOf(url);
  if (sampleRate === undefined) return json({ error: "The sample rate is not supported." }, 400);
  const open = context.port.openStream?.bind(context.port);
  if (!open || request.signal.aborted) return noStream();
  const { table } = context;
  const id = crypto.randomUUID();
  const disconnect = () => table.drop(id);
  const channel = partialChannel(disconnect);
  const end = () => {
    request.signal.removeEventListener("abort", disconnect);
    channel.end();
  };
  const entry: HttpStreamEntry = { sampleRate, startedAt: context.now(), samples: 0, charged: 0, finishing: false, end };
  if (!table.add(id, entry)) return noStream();
  // A caller that disconnects takes its stream with it.
  request.signal.addEventListener("abort", disconnect, { once: true });
  channel.send({ streamId: id } satisfies StreamStartedLine);
  const onPartial = (text: string) => { if (table.get(id)) channel.send({ partial: text.slice(0, MAX_PARTIAL_CHARS) } satisfies StreamPartialLine); };
  const stream = await orFallback({ work: () => open({ sampleRate, onPartial }), fallback: undefined, step: "open a live recognizer" }, { observe: logProblem });
  // The caller left, or the stream ran out of time, while the recognizer was starting.
  if (!stream || !table.get(id)) {
    stream?.cancel();
    table.drop(id);
    return noStream();
  }
  entry.stream = stream;
  table.arm(id);
  return new Response(channel.body, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}

/** The entry that can still take audio or be finished. */
function liveEntry(table: HttpStreamTable, id: string) {
  const entry = table.get(id);
  return entry?.stream && !entry.finishing ? entry : undefined;
}

async function audio(context: Context, request: Request, url: URL): Promise<Response> {
  const id = streamIdOf(url);
  if (!liveEntry(context.table, id)) return audioReply(false);
  const read = await readAudio(request);
  if ("status" in read) {
    context.table.drop(id);
    return audioReply(false, read.status);
  }
  // The stream can have been finished or dropped while the audio was arriving.
  const entry = liveEntry(context.table, id);
  if (!entry) return audioReply(false);
  if (!withinStreamBudget(entry, { length: read.samples.length, maxSamples: context.maxSamples, now: context.now() })) {
    context.table.drop(id);
    return audioReply(false);
  }
  entry.stream!.write(read.samples);
  context.table.arm(id);
  return audioReply(true);
}

async function finish({ table }: Context, request: Request, url: URL): Promise<Response> {
  const id = streamIdOf(url);
  const entry = liveEntry(table, id);
  if (!entry) return json({ error: "No live recording to finish." }, 409);
  table.finishing(entry);
  const disconnect = () => table.drop(id);
  request.signal.addEventListener("abort", disconnect, { once: true });
  try {
    return json(await entry.stream!.finish());
  } catch (error) {
    logProblem({ error, step: "finish a live recording" });
    return json({ error: "The recording could not be transcribed. Try recording again." }, 500);
  } finally {
    request.signal.removeEventListener("abort", disconnect);
    table.drop(id);
  }
}

async function cancel({ table }: Context, _request: Request, url: URL): Promise<Response> {
  table.drop(streamIdOf(url));
  return new Response(null, { status: 204 });
}

const ACTIONS: ReadonlyMap<string, typeof start> = new Map<SpeechStreamAction, typeof start>([["start", start], ["audio", audio], ["finish", finish], ["cancel", cancel]]);

/**
 * Build the handler. The last path segment names the action, so it can be mounted under any path.
 * `authorize` runs before every request and must refuse whoever may not use the recognizer,
 * including cross-site requests where the host authenticates with cookies.
 */
export function createSpeechStreamHttpHandler({ port, authorize }: {
  port: Pick<TranscriptionPort, "openStream">;
  authorize: (request: Request) => boolean | Promise<boolean>;
}, limits: SpeechStreamHttpLimits = {}): SpeechStreamHttpHandler {
  if (typeof authorize !== "function") throw new Error("A speech stream handler needs an authorization check.");
  const { maxStreams = 8, maxSamples = 48_000 * 60 * 5, maxDurationMs = 6 * 60_000, idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS, now = Date.now } = limits;
  const table = createHttpStreamTable({ maxStreams, maxDurationMs, idleTimeoutMs });
  const context: Context = { port, table, maxSamples, now };
  return {
    async handle(request) {
      const allowed = await orFallback({ work: async () => await authorize(request), fallback: false, step: "check speech authorization" }, { observe: logProblem });
      if (allowed !== true) return json({ error: "This request is not allowed to use speech recognition." }, 403);
      const url = new URL(request.url);
      const action = ACTIONS.get(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
      if (!action) return json({ error: "Unknown speech stream action." }, 404);
      if (request.method !== "POST") return json({ error: "Use POST." }, 405);
      return action(context, request, url);
    },
    dispose: () => table.dispose(),
  };
}
