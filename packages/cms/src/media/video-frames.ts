import type { VideoFrameLimits } from '@jini-ai/core/contracts/site/cms-media';

/** CMS video preview sampling and resource limits, independent of a host, codec or AI provider. */
export const VIDEO_MAX_FRAMES = 64;
export const VIDEO_DEFAULT_FRAMES = 16;
export const VIDEO_MAX_EDGE_PX = 768;
export const VIDEO_MAX_INPUT_BYTES = 64 * 1024 * 1024;
export const VIDEO_MAX_FRAME_BYTES = 512 * 1024;
/** Aggregate raw JPEG payload budget; base64 expands this to about 10.67 MiB plus metadata. */
export const VIDEO_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const VIDEO_MAX_SHEET_BYTES = 2 * 1024 * 1024;
export const VIDEO_MAX_SHEETS = 4;
// One shared deadline: serial source batches and JPEG sheet assembly need launch/seek
// headroom at low priority. This remains a hard bound, not a per-process allowance.
export const VIDEO_EXTRACTION_TIMEOUT_MS = 60_000;

export const VIDEO_FRAME_LIMITS: VideoFrameLimits = {
  maxFrames: VIDEO_MAX_FRAMES,
  defaultFrames: VIDEO_DEFAULT_FRAMES,
  maxEdgePx: VIDEO_MAX_EDGE_PX,
  maxInputBytes: VIDEO_MAX_INPUT_BYTES,
  maxFrameBytes: VIDEO_MAX_FRAME_BYTES,
  maxOutputBytes: VIDEO_MAX_OUTPUT_BYTES,
  maxSheetBytes: VIDEO_MAX_SHEET_BYTES,
  maxSheets: VIDEO_MAX_SHEETS,
  timeoutMs: VIDEO_EXTRACTION_TIMEOUT_MS,
};

export const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
