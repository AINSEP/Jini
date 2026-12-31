/**
 * @file The wire shape of live recognition over HTTP, shared by the server handler and the browser
 * client. Every request is a `POST` to `<base>/<action>`. `start` answers with JSON lines and stays
 * open for the life of the stream: first {@link StreamStartedLine}, then one line per partial. Closing
 * that response drops the stream. `audio` carries float32 samples as its body.
 */
export const SPEECH_STREAM_ACTIONS = ["start", "audio", "finish", "cancel"] as const;
export type SpeechStreamAction = (typeof SPEECH_STREAM_ACTIONS)[number];

export const SPEECH_STREAM_ID_PARAM = "stream";
export const SPEECH_STREAM_RATE_PARAM = "sampleRate";

/** `streamId: null` means there is no live recognition: transcribe the finished recording instead. */
export interface StreamStartedLine { streamId: string | null }
export interface StreamPartialLine { partial: string }
export interface StreamAudioReply { accepted: boolean }
