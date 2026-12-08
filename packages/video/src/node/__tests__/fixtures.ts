import type { VideoFrameLimits } from '../../index.js';
import { createFfmpegVideoFrameExtractor, type VideoAdapterOptions } from '../frames.js';

// Fixed host policy used by the original preview tests. The adapter has no built-in CMS limits.
export const previewLimits: VideoFrameLimits = {
  defaultFrames: 16, maxFrames: 64, maxSheets: 4, maxEdgePx: 768,
  maxInputBytes: 64 * 1024 * 1024, maxOutputBytes: 8 * 1024 * 1024,
  maxFrameBytes: 512 * 1024, maxSheetBytes: 2 * 1024 * 1024, timeoutMs: 60_000,
};

// Test double for the injected media sniffer. Recognizes the fixture brands and real round-trip MP4.
export function sniffFixtureVideo({ bytes }: { bytes: Uint8Array }): string | undefined {
  const brand = Buffer.from(bytes.subarray(4, 12)).toString('latin1');
  if (brand === 'ftypqt  ') return 'video/quicktime';
  if (brand === 'ftypM4V ') return 'video/x-m4v';
  return brand.startsWith('ftyp') ? 'video/mp4' : undefined;
}

export function createTestFrameExtractor(options: VideoAdapterOptions, _optional: Record<string, never> = {}) {
  return createFfmpegVideoFrameExtractor({ limits: previewLimits, sniffContentType: sniffFixtureVideo }, options);
}
