import { encodedAudioChannel } from "./channels.js";
import type { SpeechRendererIpcPort } from "./speech-bridge.js";
// Bundled into sandboxed preloads like `speech-bridge.ts`: keep runtime imports to siblings.
import type { EncodedAudioBridge, TranscriptionResult } from "../../../index.js";

export function createEncodedAudioBridge({ ipcRenderer, channelNamespace }: {
  ipcRenderer: SpeechRendererIpcPort;
  channelNamespace: string;
}): EncodedAudioBridge {
  const channel = encodedAudioChannel({ channelNamespace });
  return {
    transcribe: ({ bytes, mimeType, provider }) =>
      ipcRenderer.invoke({ channel }, { args: [bytes, mimeType, provider] }) as Promise<TranscriptionResult>,
  };
}
