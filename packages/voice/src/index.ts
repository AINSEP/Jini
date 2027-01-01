export type { TranscriptionPort, TranscriptionPreparation, TranscriptionReadiness } from "./contracts/wav-transcription.js";
export type { OpenTranscriptionStream, TranscriptionStream, TranscriptionStreamRequest } from "./contracts/speech-stream.js";
export type { UnsupportedVoicePlatformError } from "./core/unsupported-platform.js";
export type { PushToTalkCapture, VoiceInputSource, VoiceReadiness, VoiceReadinessSource } from "./contracts/capture.js";
export { validateMonoPcmWav } from "./contracts/pcm-wav.js";
export type {
  EncodedAudioBridge,
  EncodedAudioTranscriber,
  EncodedAudioTranscriptionRequest,
  SpeechBridge,
  SpeechTranscribeRequest,
  TranscriptionAvailability,
  TranscriptionResult,
} from "./contracts/speech-transcription.js";
export {
  describePushToTalkIndicator,
  INITIAL_PUSH_TO_TALK_STATE,
  nextPushToTalkState,
  type MicFailure,
  type PushToTalkEvent,
  type PushToTalkIndicator,
  type PushToTalkState,
  type PushToTalkStatus,
} from "./core/push-to-talk-state.js";
export { SPACE_HOLD_TO_TALK_MS, SPACE_KEY } from "./core/space-hold-config.js";
export { voiceCaptureFailureCopy, captureFailureCode as voiceCaptureFailureCode, type VoiceCaptureFailureCode } from "./core/voice-capture-failures.js";
export { preferSpeechBridge } from "./core/prefer-speech-bridge.js";
export { transcriptionWaitMs } from "./core/transcription-wait.js";
export {
  resolveSpaceHoldKeyDown,
  resolveSpaceHoldKeyUp,
  type SpaceHoldKeyDownAction,
  type SpaceHoldKeyDownInput,
  type SpaceHoldKeyUpAction,
  type SpaceHoldPhase,
} from "./core/space-hold-rules.js";
