import { VideoProcessError, type VideoProcessRunner } from './process.js';

const preference = ['libx264', 'h264_videotoolbox', 'h264_mf'] as const;
export type H264Encoder = typeof preference[number];

// Scoped to the runner so injected environments don't share their discovery results.
const encoderCache = new WeakMap<VideoProcessRunner, Map<string, H264Encoder | null>>();

/** Select once per binary. An interrupted or failed inspection is safe to try again. */
export async function selectH264Encoder(
  { command, runProcess }: { command: string; runProcess: VideoProcessRunner },
  { timeoutMs, signal }: { timeoutMs: number; signal: AbortSignal | undefined },
): Promise<H264Encoder> {
  let cache = encoderCache.get(runProcess);
  if (!cache) { cache = new Map(); encoderCache.set(runProcess, cache); }
  let encoder = cache.get(command);
  if (encoder === undefined) {
    const raw = await runProcess({ command, args: ['-hide_banner', '-encoders'] },
      { timeoutMs: Math.min(10_000, timeoutMs), maxOutputBytes: 128 * 1024, ...(signal ? { signal } : {}) });
    const names = new Set([...Buffer.from(raw).toString('utf8').matchAll(/^\s*V[A-Z.]{5}\s+(\S+)/gm)].map(([, name]) => name));
    encoder = preference.find(name => names.has(name)) ?? null;
    cache.set(command, encoder);
  }
  if (encoder) return encoder;
  throw new VideoProcessError('unavailable', 'This copy of FFmpeg has no supported H.264 encoder. Install FFmpeg with H.264 encoding to convert this video.');
}

export function encoderArgs({ encoder }: { encoder: H264Encoder }): string[] {
  if (encoder === 'libx264') return ['-preset', 'veryfast', '-crf', '23', '-maxrate', '8M', '-bufsize', '16M'];
  if (encoder === 'h264_videotoolbox') return ['-allow_sw', '1', '-b:v', '4M'];
  return ['-b:v', '4M'];
}
