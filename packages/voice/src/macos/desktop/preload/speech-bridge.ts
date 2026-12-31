import { speechChannels } from "./channels.js";
import { createSpeechStreamOpener } from "./speech-stream-bridge.js";
// Sandboxed Electron preloads have a restricted require polyfill. Bundle this bridge into the
// CommonJS preload so only Electron remains external; runtime package/sibling requires would fail.
// Expose a narrow bridge through context isolation rather than granting the page Node/Electron APIs.
import type { SpeechBridge, TranscriptionAvailability, TranscriptionResult } from "../../../index.js";
export interface SpeechRendererIpcPort {
  invoke(requiredArgs: { channel: string }, optionalArgs?: { args?: unknown[] }): Promise<unknown>;
  /** Listen for messages from the main process; returns the unsubscribe. Needed for live words. */
  on?(requiredArgs: { channel: string; listener: (payload: unknown) => void }): () => void;
}
/** Build a narrow renderer bridge. Bundle into sandboxed preloads before loading. */
export function createSpeechBridge({ ipcRenderer, channelNamespace }: { ipcRenderer: SpeechRendererIpcPort; channelNamespace: string }): SpeechBridge {
  const channels = speechChannels({ channelNamespace });
  return {
    ...(ipcRenderer.on ? { openStream: createSpeechStreamOpener({
      // Called as methods: a host may implement the port as a class.
      ipcRenderer: {
        invoke: (required, optional) => ipcRenderer.invoke(required, optional),
        on: (required) => ipcRenderer.on!(required),
      },
      channelNamespace,
    }) } : {}),
    isAvailable: () => ipcRenderer.invoke({ channel: channels.isAvailable }) as Promise<TranscriptionAvailability>,
    transcribe: ({ samples, sampleRate }) => ipcRenderer.invoke({ channel: channels.transcribe }, { args: [samples, sampleRate] }) as Promise<TranscriptionResult>,
  };
}
/** Expose only the speech capability under a caller-owned renderer global. */
export function exposeSpeechBridge({ contextBridge, ipcRenderer, channelNamespace, globalName }: {
  contextBridge: { exposeInMainWorld(args: { name: string; bridge: SpeechBridge }): void };
  ipcRenderer: SpeechRendererIpcPort; channelNamespace: string; globalName: string;
}): void {
  contextBridge.exposeInMainWorld({ name: globalName, bridge: createSpeechBridge({ ipcRenderer, channelNamespace }) });
}
