/** Browser-safe types. FFmpeg adapters live at @jini-ai/video/node. */
export type {
  MediaTranscoderPort, StagedMediaFile, StagedMediaTranscoderPort,
  VideoCodec, VideoCodecProbePort, VideoTranscodeFailureReason, VideoTranscodeResult,
  VideoContactSheet, VideoFrame, VideoFrameExtractor, VideoFrameLimits, VideoFrameOptions,
  VideoFrameResult, VideoMetadata, VideoSheetLayout, VideoSheetTile,
} from '@jini-ai/core/contracts/site/cms-media';

export type VideoTranscodeProfile = 'web' | 'proxy';
