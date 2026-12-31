/**
 * @file Main-process handlers of live recognition. Audio arrives while the key is held, so every
 * message is checked like a finished recording is (page, shape, size) and also against a budget in
 * time. A stream that breaks any limit is dropped, not queued: the page still holds the whole
 * recording and transcribes that instead. Electron is injected, never imported.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { TranscriptionResult, TranscriptionStream } from "../../index.js";
import { MAX_STREAM_CHUNK_SAMPLES, speechStreamChannels } from "./preload/channels.js";
import { runSpeechIpc, type SpeechIpcErrorOptions } from "./speech-ipc-errors.js";
import { assertTrustedSender, readSamples, type RegisterSpeechIpcArgs, type SpeechIpcEvent } from "./speech-ipc.js";
import type { TranscriptionPort } from "../../index.js";

/** Events after which the page that opened a stream no longer exists. A reload is a navigation. */
const PAGE_GONE = ["destroyed", "did-navigate", "render-process-gone"] as const;

interface SpeechStreamSender {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
}
type StreamIpcEvent = SpeechIpcEvent & { sender: SpeechStreamSender };

export interface SpeechStreamLimits {
  /** A recording with no audio or release for this long is dropped. */
  idleTimeoutMs?: number | undefined;
  now?: (() => number) | undefined;
}

const logger = createConsoleLogger({ prefix: "[voice]" });

function logOpenProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

const IDLE_TIMEOUT_MS = 15_000;
const MAX_STREAMS = 8;
const MAX_STREAMS_PER_WINDOW = 2;
const MAX_PARTIAL_CHARS = 20_000;
// Audio captured while the recognizer was still starting arrives at once, so a minute is allowed
// in hand. After that, twice real time.
const BURST_SECONDS = 60;
// A tiny message costs the main process as much to handle as this many samples.
const MIN_CHARGE = 256;

interface Entry {
  sender: SpeechStreamSender;
  sampleRate: number;
  startedAt: number;
  samples: number;
  charged: number;
  finishing: boolean;
  stream?: TranscriptionStream | undefined;
  idle?: ReturnType<typeof setTimeout> | undefined;
}

type StreamArgs = Omit<RegisterSpeechIpcArgs, "ipcMain" | "port"> & {
  ipcMain: { handle(channel: string, listener: (event: SpeechIpcEvent, ...args: unknown[]) => unknown): void; removeHandler?(channel: string): void };
  openStream: NonNullable<TranscriptionPort["openStream"]>;
};
type Options = SpeechIpcErrorOptions & SpeechStreamLimits & { maxSamples: number };

/** The live streams by id, and the pages they belong to. */
function createStreamTable(idleTimeoutMs: number) {
  const entries = new Map<string, Entry>();
  const watched = new Map<SpeechStreamSender, () => void>();
  let count = 0;

  function drop(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    clearTimeout(entry.idle);
    entry.stream?.cancel();
  }
  const dropWhere = (matches: (entry: Entry) => boolean) => {
    for (const [id, entry] of entries) if (matches(entry)) drop(id);
  };
  function watch(sender: SpeechStreamSender): void {
    if (watched.has(sender)) return;
    const gone = () => dropWhere((entry) => entry.sender === sender);
    for (const event of PAGE_GONE) sender.on(event, gone);
    watched.set(sender, () => {
      for (const event of PAGE_GONE) sender.removeListener(event, gone);
    });
  }
  return {
    get: (id: unknown, sender: SpeechStreamSender): Entry | undefined => {
      const entry = typeof id === "string" ? entries.get(id) : undefined;
      return entry?.sender === sender ? entry : undefined;
    },
    has: (id: string) => entries.has(id),
    drop,
    arm(id: string, entry: Entry): void {
      clearTimeout(entry.idle);
      entry.idle = setTimeout(() => drop(id), idleTimeoutMs);
    },
    /** A new hold replaces this page's unreleased one. `undefined` when there is no room. */
    add(entry: Entry): string | undefined {
      dropWhere((other) => other.sender === entry.sender && !other.finishing);
      const own = [...entries.values()].filter((other) => other.sender === entry.sender).length;
      if (entries.size >= MAX_STREAMS || own >= MAX_STREAMS_PER_WINDOW) return undefined;
      watch(entry.sender);
      // Unguessable ids are not needed: every use is checked against the page that owns it.
      count += 1;
      const id = `speech-stream-${count}`;
      entries.set(id, entry);
      return id;
    },
    dispose(): void {
      dropWhere(() => true);
      for (const stop of watched.values()) stop();
      watched.clear();
    },
  };
}
type StreamTable = ReturnType<typeof createStreamTable>;

function checkedEvent(event: SpeechIpcEvent, { isTrustedSender, messages }: StreamArgs): StreamIpcEvent {
  assertTrustedSender(event, isTrustedSender, messages.senderRefused);
  return event as StreamIpcEvent;
}

async function openEntry(args: StreamArgs, table: StreamTable, id: string, entry: Entry): Promise<string | null> {
  const onPartial = (text: string) => {
    if (!table.has(id) || entry.sender.isDestroyed()) return;
    entry.sender.send(speechStreamChannels(args).partial, { streamId: id, text: text.slice(0, MAX_PARTIAL_CHARS) });
  };
  // Failing to open is not an error for the page: it transcribes the finished recording, which
  // reports whatever is wrong.
  const stream = await orFallback(
    { work: () => args.openStream({ sampleRate: entry.sampleRate, onPartial }), fallback: undefined, step: "open a live recognizer" },
    { observe: logOpenProblem },
  );
  // The page reloaded, or started another hold, while the recognizer was starting.
  if (!table.has(id)) {
    stream?.cancel();
    return null;
  }
  if (!stream) {
    table.drop(id);
    return null;
  }
  entry.stream = stream;
  table.arm(id, entry);
  return id;
}

/** Charges the message to the stream's budget; false once it has sent more than a person could. */
function withinBudget(entry: Entry, length: number, { maxSamples, now = Date.now }: Options): boolean {
  entry.samples += length;
  entry.charged += Math.max(length, MIN_CHARGE);
  const seconds = BURST_SECONDS + (2 * (now() - entry.startedAt)) / 1000;
  return entry.samples <= maxSamples && entry.charged <= entry.sampleRate * seconds;
}

function createHandlers(args: StreamArgs, table: StreamTable, options: Options) {
  const { messages } = args;
  const { now = Date.now, reporter } = options;
  return {
    start(event: SpeechIpcEvent, sampleRate: unknown): Promise<string | null> | null {
      const { sender } = checkedEvent(event, args);
      if (!Number.isInteger(sampleRate) || (sampleRate as number) < 8_000 || (sampleRate as number) > 192_000) throw new RangeError(messages.invalidRate);
      const entry: Entry = { sender, sampleRate: sampleRate as number, startedAt: now(), samples: 0, charged: 0, finishing: false };
      const id = table.add(entry);
      return id === undefined ? null : openEntry(args, table, id, entry);
    },
    audio(event: SpeechIpcEvent, id: unknown, samples: unknown): boolean {
      const { sender } = checkedEvent(event, args);
      const data = readSamples(samples, MAX_STREAM_CHUNK_SAMPLES, messages);
      const entry = table.get(id, sender);
      if (!entry?.stream || entry.finishing) return false;
      if (!withinBudget(entry, data.length, options)) {
        table.drop(id as string);
        return false;
      }
      entry.stream.write(data);
      table.arm(id as string, entry);
      return true;
    },
    finish(event: SpeechIpcEvent, id: unknown): Promise<TranscriptionResult> {
      const { sender } = checkedEvent(event, args);
      const entry = table.get(id, sender);
      if (entry) {
        entry.finishing = true;
        clearTimeout(entry.idle);
      }
      return runSpeechIpc({
        work: async () => {
          if (!entry?.stream) throw new Error("No live recording to finish.");
          try {
            return await entry.stream.finish();
          } finally {
            table.drop(id as string);
          }
        },
        step: "Finish live recording", message: "The recording could not be transcribed. Try recording again.",
      }, { reporter });
    },
    cancel(event: SpeechIpcEvent, id: unknown): void {
      const { sender } = checkedEvent(event, args);
      if (table.get(id, sender)) table.drop(id as string);
    },
  };
}

/** Register the live-recognition handlers; returns a disposer that also stops every recognizer. */
export function registerSpeechStreamIpc(args: StreamArgs, options: Options): () => void {
  const table = createStreamTable(options.idleTimeoutMs ?? IDLE_TIMEOUT_MS);
  const handlers = createHandlers(args, table, options);
  const channels = speechStreamChannels(args);
  const names = ["start", "audio", "finish", "cancel"] as const;
  for (const name of names) {
    args.ipcMain.handle(channels[name], handlers[name] as (event: SpeechIpcEvent, ...values: unknown[]) => unknown);
  }
  return () => {
    for (const name of names) args.ipcMain.removeHandler?.(channels[name]);
    table.dispose();
  };
}
