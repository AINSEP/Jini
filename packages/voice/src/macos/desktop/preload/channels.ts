/** Get both IPC channel names from a required, caller-owned namespace. */
export function speechChannels({ channelNamespace }: { channelNamespace: string }): { isAvailable: string; transcribe: string } {
  return { isAvailable: `${channelNamespace}:isAvailable`, transcribe: `${channelNamespace}:transcribe` };
}

/** The channel for transcribing an encoded clip, in the same caller-owned namespace. */
export function encodedAudioChannel({ channelNamespace }: { channelNamespace: string }): string {
  return `${channelNamespace}:transcribeEncoded`;
}

/** Most samples one audio message of a live stream carries: over a second at 48 kHz. */
export const MAX_STREAM_CHUNK_SAMPLES = 65_536;

/** The channels of a live stream. `partial` is main to renderer; the others are invoked. */
export function speechStreamChannels({ channelNamespace }: { channelNamespace: string }): {
  start: string; audio: string; finish: string; cancel: string; partial: string;
} {
  const prefix = `${channelNamespace}:stream`;
  return { start: `${prefix}Start`, audio: `${prefix}Audio`, finish: `${prefix}Finish`, cancel: `${prefix}Cancel`, partial: `${prefix}Partial` };
}
