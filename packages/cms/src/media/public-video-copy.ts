import { orFallback } from '@jini-ai/core/errors/idioms';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findVideoBinaries, runLowPriorityVideoProcess } from './video-frames.ffmpeg.js';
import { sniffContentType } from './content-type-sniffer.js';
import { stripPublicVideoMetadata } from './public-video-metadata.js';

type Input = { contentType: string; bytes: Uint8Array };
type Copy = { status: 'stripped'; bytes: Uint8Array } | { status: 'unavailable' | 'failed' };
const formats: ReadonlyMap<string, string> = new Map([
  ['video/mp4', 'mp4'], ['video/quicktime', 'mov'], ['video/x-m4v', 'mp4'], ['video/webm', 'webm'],
]);

/** Remux without re-encoding. A seekable file supports movies with a trailing index. */
async function remux({ bytes, contentType }: Input): Promise<Copy> {
  const format = formats.get(contentType);
  const binaries = await findVideoBinaries({}, {});
  if (!binaries || !format) return { status: 'unavailable' };
  const dir = await mkdtemp(join(tmpdir(), 'public-video-'));
  try {
    const input = join(dir, 'source');
    const output = join(dir, 'copy');
    await writeFile(input, bytes);
    await runLowPriorityVideoProcess({ command: binaries.ffmpeg, args: [
      '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm',
      '-i', input, '-map', '0', '-c', 'copy', '-map_metadata', '-1', '-map_metadata:s', '-1',
      '-map_chapters', '-1', '-fflags', '+bitexact', '-f', format, output,
    ] }, { timeoutMs: 30_000, maxOutputBytes: 65_536 });
    const copy = await readFile(output);
    return sniffContentType({ bytes: copy }).startsWith('video/') ? { status: 'stripped', bytes: copy } : { status: 'failed' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Keep the existing offset-preserving scrub on hosts without a remuxer and for legacy clips. */
export async function publicVideoCopy(input: Input, { strip = remux, reporter }: {
  reporter?: Pick<ErrorReporter, 'record'> | undefined;
  strip?: ((input: Input) => Promise<Copy>) | undefined;
} = {}) {
  const result = await orFallback<Copy>({
    work: () => strip(input), fallback: { status: 'failed' }, step: 'Prepare public video',
  }, { observe: failure => reporter?.record({ ...failure, operation: 'media.videoCopy' }) });
  const bytes = result.status === 'stripped' ? result.bytes : input.bytes;
  return { status: result.status, bytes: stripPublicVideoMetadata({ contentType: input.contentType, bytes }) };
}
