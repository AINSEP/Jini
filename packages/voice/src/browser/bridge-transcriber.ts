import type { EncodedAudioBridge, EncodedAudioTranscriber } from "../contracts/speech-transcription.js";

/** Fix the provider at creation, so a clip goes where the user had chosen when its recorder was built. */
export function createBridgeTranscriber({ bridge, provider }: { bridge: EncodedAudioBridge; provider: string }): EncodedAudioTranscriber {
  return { transcribe: request => bridge.transcribe({ ...request, provider }) };
}
