/** The part of a `FileHandle` that writes at the current position. */
export type ChunkWriter = { write(buffer: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }> };

/** Write all of `chunk`. `FileHandle.write` may write only part of a buffer, so the rest is written until none is left. */
export async function writeAll(file: ChunkWriter, chunk: Uint8Array) {
  for (let offset = 0; offset < chunk.byteLength;) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) throw new Error('The file system accepted no bytes.');
    offset += bytesWritten;
  }
}

/** Whether a file system error means the disk, or the user's quota on it, is full. */
export function isDiskFull(error: unknown) {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return code === 'ENOSPC' || code === 'EDQUOT';
}
