import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { VideoProcessError } from './process.js';

export interface VideoBinaries { readonly ffmpeg: string; readonly ffprobe: string }

export interface VideoBinaryOptions {
  readonly ffmpegPath?: string;
  readonly ffprobePath?: string;
  /** Pass the host's environment to enable environment and PATH discovery. */
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}

export type VideoBinaryFinder = (
  required: Record<string, never>, optional?: VideoBinaryOptions,
) => Promise<VideoBinaries | undefined>;

type BinaryName = keyof VideoBinaries;

export class VideoBinaryUnavailableError extends VideoProcessError {
  constructor(message: string) { super('unavailable', message); }
}

// Build 1 ships no platform packages. A later build can supply an executable here.
function platformPackageBinary(_required: { name: BinaryName; platform: NodeJS.Platform }): string | undefined {
  return undefined;
}

async function executable(path: string, windows: boolean): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  try {
    await access(path, windows ? constants.F_OK : constants.X_OK);
    return (await stat(path)).isFile();
  } catch { return false; }
}

async function resolveBinary({ name, configured, env, platform }: {
  name: BinaryName; configured: string | undefined; env: NodeJS.ProcessEnv; platform: NodeJS.Platform;
}): Promise<string | undefined> {
  const windows = platform === 'win32';
  // An explicit path is authoritative, including when it is broken. Do not run a different binary.
  if (configured !== undefined) return await executable(configured, windows) ? configured : undefined;
  const packaged = platformPackageBinary({ name, platform });
  if (packaged !== undefined && await executable(packaged, windows)) return packaged;
  const path = env['PATH'] ?? (windows ? env['Path'] : undefined) ?? '';
  const basename = windows ? `${name}.exe` : name;
  for (const directory of path.split(windows ? ';' : delimiter).filter(isAbsolute)) {
    const candidate = join(directory, basename);
    if (await executable(candidate, windows)) return candidate;
  }
  return undefined;
}

async function resolveVideoBinaries({ ffmpegPath, ffprobePath, env = {}, platform = process.platform }: VideoBinaryOptions) {
  const [ffmpeg, ffprobe] = await Promise.all([
    resolveBinary({ name: 'ffmpeg', configured: ffmpegPath ?? (env['FFMPEG_PATH'] || undefined), env, platform }),
    resolveBinary({ name: 'ffprobe', configured: ffprobePath ?? (env['FFPROBE_PATH'] || undefined), env, platform }),
  ]);
  return { ffmpeg, ffprobe };
}

/** Discover only absolute executable files without running FFmpeg or FFprobe. */
export const findVideoBinaries: VideoBinaryFinder = async (_required, options = {}) => {
  const { ffmpeg, ffprobe } = await resolveVideoBinaries(options);
  return ffmpeg && ffprobe ? { ffmpeg, ffprobe } : undefined;
};

export async function requireVideoBinaries(
  { findBinaries, missingMessage }: { findBinaries?: VideoBinaryFinder | undefined; missingMessage: string }, options: VideoBinaryOptions,
): Promise<VideoBinaries> {
  if (findBinaries && findBinaries !== findVideoBinaries) {
    const binaries = await findBinaries({}, options);
    if (binaries) return binaries;
    throw new VideoBinaryUnavailableError(missingMessage);
  }
  const { ffmpeg, ffprobe } = await resolveVideoBinaries(options);
  if (ffmpeg && ffprobe) return { ffmpeg, ffprobe };
  const missing = ffmpeg ? 'FFprobe' : ffprobe ? 'FFmpeg' : 'FFmpeg and FFprobe';
  throw new VideoBinaryUnavailableError(`This host needs ${missing} to work with video. Install the missing tools or configure their paths.`);
}
