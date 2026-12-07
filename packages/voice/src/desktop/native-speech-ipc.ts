/**
 * Electron-native binding of `../../speech`'s IPC handlers: adapts Electron's positional
 * `ipcMain.handle(channel, (event, samples, sampleRate) => …)` to the package's object-argument
 * port and lazily builds the default transcription port (macOS on-device, else unavailable).
 * This is the one module that knows both "there is an Electron IPC channel" and "there is a
 * transcription port"; it has no recognition logic of its own.
 *
 * **Every call is validated before it costs anything.** The channels are reachable from every page
 * that runs a preload exposing the host's voice bridge — a site's admin AND its public pages, and
 * the host's home window. So the sender's page is checked first, then the sample rate, then the
 * samples' type and length, all before a single sample is copied. `samples` arrives by structured
 * clone, so `{ length: 2_000_000_000 }` crosses IPC in a few bytes; a naive
 * `Float32Array.from(samples)` then allocated 8 GB in the main process.
 *
 * Wiring: the host injects its IPC `channelNamespace` (shared with its preload bridge), all error
 * wording, and the macOS recognizer config; register once before any window opens.
 */
// Voice now keeps the default macOS port factory separate: the host must select and pass a port.
import {
  registerSpeechIpc,
  type SpeechIpcEvent, type SpeechIpcMessages, type RegisterSpeechIpcArgs,
} from "./speech-ipc.js";
import type { SpeechIpcErrorOptions } from "./speech-ipc-errors.js";
import type { TranscriptionPort } from "../contracts/wav-transcription.js";

export interface NativeSpeechHost {
  channelNamespace: string;
  messages: SpeechIpcMessages;
}

/** The slice of Electron's `ipcMain` used here, positional as Electron declares it. */
export interface NativeSpeechIpcMain {
  handle(channel: string, listener: (event: SpeechIpcEvent, ...args: unknown[]) => unknown): void;
  removeHandler?(channel: string): void;
}

/** Adapt native IPC without changing the renderer's positional payloads. @complexity O(1) to register; O(n) per recording. */
export function registerNativeSpeechIpc({ ipcMain, isTrustedSender, host, port }: {
  ipcMain: NativeSpeechIpcMain;
  isTrustedSender: RegisterSpeechIpcArgs["isTrustedSender"];
  host: NativeSpeechHost;
  port: TranscriptionPort;
}, options: SpeechIpcErrorOptions & { maxSamples?: number } = {}): () => void {
  // Fail before constructing native dependencies when the host forgot its sender policy.
  // Port construction is now host-owned. The registrar refuses before attaching any handlers.
  return registerSpeechIpc({
    channelNamespace: host.channelNamespace, messages: host.messages, port, isTrustedSender,
    ipcMain: {
      handle: ({ channel, handler }) => ipcMain.handle(channel, (event, samples, sampleRate) => handler({ event, samples, sampleRate })),
      removeHandler: ({ channel }) => ipcMain.removeHandler?.(channel),
    },
  }, options);
}
