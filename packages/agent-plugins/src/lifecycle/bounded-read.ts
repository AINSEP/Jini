import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";

// Listed in package.json jini.isolation.shared: both the lifecycle skill reader and the
// admin-surfaces installed-file reader open plugin text through these same no-follow flags and cap.
/** No-follow, non-blocking, read-only flags for opening installed plugin text files. */
export const TEXT_OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Read at most cap + 1 bytes. Probing one byte past the cap detects a file that grew after stat. */
export async function readBoundedBytes(handle: FileHandle, cap: number): Promise<Buffer> {
  const buffer = Buffer.alloc(cap + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
    if (!bytesRead) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}
