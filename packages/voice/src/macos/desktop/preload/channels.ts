/** Get both IPC channel names from a required, caller-owned namespace. */
export function speechChannels({ channelNamespace }: { channelNamespace: string }): { isAvailable: string; transcribe: string } {
  return { isAvailable: `${channelNamespace}:isAvailable`, transcribe: `${channelNamespace}:transcribe` };
}

/** The channel for transcribing an encoded clip, in the same caller-owned namespace. */
export function encodedAudioChannel({ channelNamespace }: { channelNamespace: string }): string {
  return `${channelNamespace}:transcribeEncoded`;
}
