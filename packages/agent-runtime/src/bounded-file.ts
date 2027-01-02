/** @file Reads files a CLI wrote without trusting their size. */
import { open } from 'node:fs/promises';

/** The last `maxBytes` of a regular file, and whether that is all of it. */
export async function readFileEnd({ path, maxBytes }: { path: string; maxBytes: number }): Promise<{ text: string; whole: boolean }> {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Expected a regular file.');
    const length = Math.min(info.size, maxBytes);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, info.size - length);
    return { text: buffer.toString('utf8', 0, bytesRead), whole: length === info.size };
  } finally { await file.close(); }
}

/** The text of a file of at most `maxBytes`. Throws for a larger one. */
export async function readTextFile(required: { path: string; maxBytes: number }): Promise<string> {
  const { text, whole } = await readFileEnd(required);
  if (!whole) throw new Error('The file is larger than expected.');
  return text;
}
