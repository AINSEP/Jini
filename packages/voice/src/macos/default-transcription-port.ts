import type { TranscriptionPort } from "../contracts/wav-transcription.js";
import { resolveTranscriptionPort, type TranscriptionMessages } from "./transcription-port.js";
import type { MacTranscriberDeps } from "./mac-on-device-transcriber.js";
import { createNativeMacTranscriptionPort, type NativeMacTranscriberConfig } from "./native-mac-transcriber.js";

/** Everything product-specific about the speech feature, owned by the host. */
export interface MacSpeechHost {
  transcriptionMessages: TranscriptionMessages;
  mac: NativeMacTranscriberConfig;
}

/**
 * Resolve a lazy host transcription port. @complexity O(1).
 * Former option: Which platform's default port to build when `port` is omitted; defaults to this process's.
 * The host now explicitly provides the platform when building the port, then injects the port into IPC.
 */
export function buildDefaultTranscriptionPort({ platform, host }: { platform: string; host: MacSpeechHost },
  overrides: Partial<MacTranscriberDeps> = {}): TranscriptionPort {
  return resolveTranscriptionPort({ platform, messages: host.transcriptionMessages, createMacPort: () => createNativeMacTranscriptionPort(host.mac, overrides) });
}
