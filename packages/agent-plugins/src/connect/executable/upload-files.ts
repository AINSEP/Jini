import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { FileHandle } from 'node:fs/promises';
import type { AgentPluginUploadFile, AgentPluginUploadFiles } from './http-upload.js';

const logger = createConsoleLogger({ prefix: '[jini:plugin-upload]' });

type OpenApprovedFile = (input: Parameters<AgentPluginUploadFiles['open']>[0]) => Promise<FileHandle>;

async function readChunk(file: FileHandle, offset: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
  const bytes = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(bytes, filled, length - filled, offset + filled);
    // Descriptor reads can be short. EOF before the requested length means the snapshot changed.
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  signal.throwIfAborted();
  return bytes.subarray(0, filled);
}

async function bindDescriptor(file: FileHandle): Promise<AgentPluginUploadFile> {
  const initial = await file.stat();
  if (!initial.isFile()) throw new Error('An upload requires a regular file.');
  return {
    size: initial.size,
    async read({ offset, length, signal }) {
      const chunk = await readChunk(file, offset, length, signal);
      const current = await file.stat();
      // Check after reading so a concurrent write cannot silently change bytes in the chunk.
      if (current.size !== initial.size || current.mtimeMs !== initial.mtimeMs || current.ctimeMs !== initial.ctimeMs) {
        throw new Error('The selected file changed during upload.');
      }
      return chunk;
    },
    close: () => file.close(),
  };
}

/** The host resolves an approved, immutable reference to an open descriptor. This adapter owns
 * positional reads and closure; plugin arguments never resolve to a path here. */
export function createNodePluginUploadFiles({ openApprovedFile }: { openApprovedFile: OpenApprovedFile }): AgentPluginUploadFiles {
  return {
    async open(input) {
      input.signal.throwIfAborted();
      let file: FileHandle | undefined;
      try {
        file = await openApprovedFile(input);
        input.signal.throwIfAborted();
        return await bindDescriptor(file);
      } catch (error) {
        // Filesystem errors may include local path details. Keep those on the host.
        logger.warn({ message: 'An approved upload file could not be opened.' }, { error });
        await file?.close();
        input.signal.throwIfAborted();
        throw new Error('The approved upload file could not be opened.');
      }
    },
  };
}
