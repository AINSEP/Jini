import type { TranscriptionPort } from "../index.js";
import { speechFailure, speechFailureCode } from "../core/speech-failure.js";

export interface TranscriptionMessages {
  unsupportedPlatform(args: { platform: string }): string;
  unavailable(args: { reason: string }): string;
}
export interface ResolveTranscriptionPortDeps {
  platform: string; createMacPort: () => TranscriptionPort; messages: TranscriptionMessages;
}
/** Return a port that reports a host-owned reason and rejects transcription. */
export function unavailablePort({ reason, message }: { reason: string; message: (args: { reason: string }) => string }): TranscriptionPort {
  return {
    isAvailable: async () => ({ available: false, reason }),
    transcribe: async () => { throw speechFailure({ message: message({ reason }), code: speechFailureCode(reason) }); },
  };
}
/** Select lazily so unsupported platforms never construct the native implementation. */
export function resolveTranscriptionPort({ platform, createMacPort, messages }: ResolveTranscriptionPortDeps): TranscriptionPort {
  if (platform !== "darwin") return unavailablePort({ reason: messages.unsupportedPlatform({ platform }), message: messages.unavailable });
  return createMacPort();
}
