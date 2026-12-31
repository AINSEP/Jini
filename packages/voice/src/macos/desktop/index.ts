export { encodeMonoWav, float32ToInt16Pcm, buildWavHeader, WAV_HEADER_BYTES } from "./pcm-wav-encoder.js";
export { registerSpeechIpc, MAX_TRANSCRIBE_SAMPLES } from "./speech-ipc.js";
export type { RegisterSpeechIpcArgs, SpeechIpcEvent, SpeechIpcMessages, SpeechIpcPort } from "./speech-ipc.js";
export { registerNativeSpeechIpc } from "./native-speech-ipc.js";
export { speechChannels, speechStreamChannels } from "./preload/channels.js";
export type { NativeSpeechHost, NativeSpeechIpcMain } from "./native-speech-ipc.js";
export type { SpeechIpcErrorOptions } from "./speech-ipc-errors.js";
export type { SpeechStreamLimits } from "./speech-stream-ipc.js";
export type { TranscriptionPort } from "../../index.js";
export { registerEncodedAudioIpc, MAX_ENCODED_AUDIO_BYTES } from "./encoded-audio-ipc.js";
export type {
  EncodedAudioIpcEvent, EncodedAudioIpcMain, EncodedAudioIpcMessages, EncodedAudioIpcOptions,
  EncodedAudioIpcRequest, EncodedAudioSender, RegisterEncodedAudioIpcArgs,
} from "./encoded-audio-ipc.js";
export { encodedAudioChannel } from "./preload/channels.js";
