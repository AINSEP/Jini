/**
 * @file Main-process handler for encoded clips. The renderer's provider choice reaches the host's
 * transcriber unchanged, and the work is aborted when the sending window or the application closes.
 * Electron is injected, never imported.
 */
import type { TranscriptionResult } from "../../index.js";
import { encodedAudioChannel } from "./preload/channels.js";
import { runSpeechIpc, type SpeechIpcErrorOptions } from "./speech-ipc-errors.js";
import type { SpeechIpcEvent } from "./speech-ipc.js";

export const MAX_ENCODED_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_PROVIDER_LENGTH = 100;
const CANCELLED = Symbol("cancelled");

export interface EncodedAudioSender {
  isDestroyed(): boolean;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(event: "destroyed", listener: () => void): unknown;
}
export interface EncodedAudioIpcEvent extends SpeechIpcEvent { sender: EncodedAudioSender }
export interface EncodedAudioIpcMain {
  handle(channel: string, listener: (event: EncodedAudioIpcEvent, ...args: unknown[]) => unknown): void;
  removeHandler?(channel: string): void;
}
export interface EncodedAudioIpcMessages {
  senderRefused: string; missingSenderGuard: string; invalidAudio: string; invalidProvider: string; cancelled: string;
  tooLarge(args: { maxBytes: number }): string;
}
export interface EncodedAudioIpcRequest { bytes: Uint8Array; mimeType: string; provider: string; signal: AbortSignal }
export interface RegisterEncodedAudioIpcArgs {
  ipcMain: EncodedAudioIpcMain;
  isTrustedSender: (args: { senderUrl: string }) => boolean;
  channelNamespace: string;
  /** Reject an unknown provider here; only the host knows which ones it offers. */
  transcribe: (request: EncodedAudioIpcRequest) => Promise<TranscriptionResult>;
  messages: EncodedAudioIpcMessages;
}
export interface EncodedAudioIpcOptions extends SpeechIpcErrorOptions {
  maxBytes?: number;
  /** Electron's `app`, so quitting aborts work in flight. */
  app?: { once(event: "will-quit", listener: () => void): unknown; removeListener(event: "will-quit", listener: () => void): unknown } | undefined;
}

type Clip = Omit<EncodedAudioIpcRequest, "signal">;

function readClip([bytes, mimeType, provider]: unknown[], maxBytes: number, messages: EncodedAudioIpcMessages): Clip {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new TypeError(messages.invalidAudio);
  if (bytes.length > maxBytes) throw new RangeError(messages.tooLarge({ maxBytes }));
  if (typeof mimeType !== "string" || !mimeType.startsWith("audio/")) throw new TypeError(messages.invalidAudio);
  if (typeof provider !== "string" || !provider || provider.length > MAX_PROVIDER_LENGTH) throw new TypeError(messages.invalidProvider);
  return { bytes, mimeType, provider };
}

function assertTrusted(event: EncodedAudioIpcEvent, guard: RegisterEncodedAudioIpcArgs["isTrustedSender"], message: string): void {
  const url = event.senderFrame?.url;
  if (typeof url !== "string" || !guard({ senderUrl: url })) throw new Error(message);
}

/** Settles with `CANCELLED` as soon as the signal aborts, even if the transcriber ignores it. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof CANCELLED> {
  let abort!: () => void;
  const cancellation = new Promise<typeof CANCELLED>(resolve => {
    abort = () => resolve(CANCELLED);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([cancellation, work]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Register the trusted encoded-audio handler; returns a disposer that also aborts work in flight. */
export function registerEncodedAudioIpc(
  { ipcMain, isTrustedSender, channelNamespace, transcribe, messages }: RegisterEncodedAudioIpcArgs,
  { maxBytes = MAX_ENCODED_AUDIO_BYTES, app, ...errorOptions }: EncodedAudioIpcOptions = {},
): () => void {
  if (typeof isTrustedSender !== "function") throw new Error(messages.missingSenderGuard);
  const inFlight = new Set<AbortController>();
  const abortAll = () => { for (const controller of inFlight) controller.abort(); };
  const channel = encodedAudioChannel({ channelNamespace });

  async function run(sender: EncodedAudioSender, clip: Clip): Promise<TranscriptionResult> {
    if (sender.isDestroyed()) throw new Error(messages.cancelled);
    const controller = new AbortController();
    const abort = () => controller.abort();
    inFlight.add(controller);
    sender.once("destroyed", abort);
    try {
      const result = await runSpeechIpc({
        work: () => untilAborted(transcribe({ ...clip, signal: controller.signal }), controller.signal),
        step: "Transcribe recording", message: "The recording could not be transcribed. Try recording again.",
      }, errorOptions);
      if (result === CANCELLED) throw new Error(messages.cancelled);
      return result;
    } finally {
      inFlight.delete(controller);
      sender.removeListener("destroyed", abort);
    }
  }

  ipcMain.handle(channel, (event, ...args) => {
    assertTrusted(event, isTrustedSender, messages.senderRefused);
    return run(event.sender, readClip(args, maxBytes, messages));
  });
  app?.once("will-quit", abortAll);
  return () => {
    ipcMain.removeHandler?.(channel);
    app?.removeListener("will-quit", abortAll);
    abortAll();
  };
}
