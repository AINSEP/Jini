import { expect, test } from 'vitest';
import * as nodeEntry from '../index.js';
import { findVideoBinaries } from '../binaries.js';
import { createFfmpegVideoCodecProbe, createFfmpegVideoFrameExtractor, VIDEO_CODEC_PROBE_TIMEOUT_MS } from '../frames.js';
import { createVideoExtractionLock, runLowPriorityVideoProcess } from '../process.js';
import { createFfmpegMediaTranscoder } from '../transcode.js';

test('the video/node entry exposes the owning adapters and shared host helpers', () => {
  const owned = {
    createFfmpegMediaTranscoder, createFfmpegVideoFrameExtractor, createFfmpegVideoCodecProbe,
    VIDEO_CODEC_PROBE_TIMEOUT_MS, createVideoExtractionLock, findVideoBinaries, runLowPriorityVideoProcess,
  };
  expect(Object.keys(nodeEntry).sort()).toEqual(Object.keys(owned).sort());
  for (const [name, binding] of Object.entries(owned)) expect(nodeEntry[name as keyof typeof owned], name).toBe(binding);
});
