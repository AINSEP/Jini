import { Readable } from "node:stream";
import { abortable } from "@jini-ai/core/provider-entry";
import { createConsoleLogger } from "@jini-ai/core/primitives/logger";
import { bestEffort } from "@jini-ai/core/errors/idioms";
import { createHash } from "node:crypto";
import type * as nodeFs from "node:fs/promises";
import { join } from "node:path";
import type { StagedMediaFile } from "@jini-ai/core/contracts/site/cms-media";

export interface StagedFileDependencies {
  filesystem: Pick<typeof nodeFs, "open" | "stat" | "chmod">;
  withTempRoot: <T>(required: { work: (owned: { root: string }) => Promise<T> }, optional?: Record<string, never>) => Promise<T>;
  sniffContentType: (required: { bytes: Uint8Array }) => string | undefined;
}

async function* openChunks({ filesystem, path }: { filesystem: StagedFileDependencies["filesystem"]; path: string }, { signal }: { signal?: AbortSignal } = {}): AsyncIterable<Uint8Array> {
  signal?.throwIfAborted();
  const file = await filesystem.open(path, "r");
  try {
    while (true) {
      signal?.throwIfAborted();
      const buffer = Buffer.alloc(64 * 1024);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  } finally { await file.close(); }
}

function extendSniffPrefix({ prefix, length, chunk }: { prefix: Buffer | undefined; length: number; chunk: Uint8Array }): number {
  if (!prefix || length >= prefix.length) return length;
  const head = chunk.subarray(0, prefix.length - length);
  prefix.set(head, length);
  return length + head.length;
}

// A source can stop sending without closing. Cancellation must wake the pending read
// before we can close the partial file and release its temporary directory.
async function* stagedChunks(chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal) {
  if (!signal) { yield* chunks; return; }
  const iterator = chunks[Symbol.asyncIterator]();
  let complete = false;
  try {
    while (true) {
      const next = await abortable(signal, () => iterator.next());
      if (next.done) {
        complete = true;
        return;
      }
      yield next.value;
    }
  } finally {
    if (signal.aborted) {
      if (chunks instanceof Readable) chunks.destroy();
      // Async generators queue return() behind a pending next(). Never wait on it during cancellation.
      void bestEffort({ work: () => iterator.return?.(), logger: createConsoleLogger({ prefix: "[staged-file]" }), step: 'cancel staged file input' });
    }
    if (!signal.aborted && !complete) await iterator.return?.();
  }
}

/** Copies only bounded input and retains just enough prefix bytes for the final type sniff. */
async function copyStagedInput({ file, chunks, byteLength, cap, prefix, hash, onProgress, signal }: {
  file: nodeFs.FileHandle; chunks: AsyncIterable<Uint8Array>; byteLength: number | undefined; cap: number;
  prefix: Buffer | undefined; hash: ReturnType<typeof createHash>;
  onProgress: ((progress: { bytes: number }) => void) | undefined; signal: AbortSignal | undefined;
}): Promise<{ length: number; prefixLength: number }> {
  let length = 0;
  let prefixLength = 0;
  for await (const chunk of stagedChunks(chunks, signal)) {
    signal?.throwIfAborted();
    length += chunk.byteLength;
    if (byteLength !== undefined && length > byteLength) throw new Error("staged source length mismatch");
    if (length > cap) throw Object.assign(new Error('staged source exceeds size limit'), { reason: 'too-large' });
    prefixLength = extendSniffPrefix({ prefix, length: prefixLength, chunk });
    await file.writeFile(chunk);
    hash.update(chunk);
    onProgress?.({ bytes: length });
  }
  if (byteLength !== undefined && length !== byteLength) throw new Error("staged source length mismatch");
  return { length, prefixLength };
}

async function withStagedFile<T>({ deps, chunks, byteLength, contentType, maxBytes, onProgress, consume }: {
  deps: StagedFileDependencies; chunks: AsyncIterable<Uint8Array>; byteLength?: number; contentType?: string;
  maxBytes?: number; onProgress?: (progress: { bytes: number }) => void;
  consume: (staged: StagedMediaFile) => Promise<T>;
}, { signal }: { signal?: AbortSignal } = {}): Promise<T> {
  const cap = maxBytes ?? byteLength;
  if (cap === undefined || !Number.isSafeInteger(cap) || cap < 0) throw new RangeError('A finite staged byte limit is required.');
  signal?.throwIfAborted();
  return deps.withTempRoot({ work: async ({ root }) => {
    const path = join(root, "input");
    const file = await deps.filesystem.open(path, "wx", 0o600);
    const hash = createHash("sha256");
    const prefix = contentType === undefined ? Buffer.alloc(Math.min(cap, 64 * 1024)) : undefined;
    let copied: Awaited<ReturnType<typeof copyStagedInput>>;
    try {
      copied = await copyStagedInput({ file, chunks, byteLength, cap, prefix, hash, onProgress, signal });
    } finally { await file.close(); }
    signal?.throwIfAborted();
    const { length, prefixLength } = copied;
    const mime = contentType ?? (prefix && deps.sniffContentType({ bytes: prefix.subarray(0, prefixLength) })) ?? 'application/octet-stream';
    return consume(Object.freeze({ path, root, byteLength: length, contentType: mime, sha256: hash.digest("hex"),
      openChunks: (_required: Record<string, never>, optional: { signal?: AbortSignal } = {}) => openChunks({ filesystem: deps.filesystem, path }, optional),
    }));
  } }, {});
}

async function sealStagedFile({ deps, root, path, maxBytes }: {
  deps: StagedFileDependencies; root: string; path: string; maxBytes: number;
}, { signal }: { signal?: AbortSignal } = {}): Promise<StagedMediaFile> {
  await deps.filesystem.chmod(path, 0o600);
  const { size: byteLength } = await deps.filesystem.stat(path);
  if (byteLength > maxBytes) throw Object.assign(new Error("staged output exceeds limit"), { reason: "too-large" });
  const hash = createHash("sha256");
  let length = 0;
  let contentType: string | undefined;
  for await (const chunk of openChunks({ filesystem: deps.filesystem, path }, signal ? { signal } : {})) {
    if (length === 0) contentType = deps.sniffContentType({ bytes: chunk });
    length += chunk.byteLength;
    if (length > byteLength) throw Object.assign(new Error("staged output grew"), { reason: "too-large" });
    hash.update(chunk);
  }
  if (length !== byteLength || contentType !== "video/mp4") throw Object.assign(new Error("invalid staged output"), { reason: "invalid" });
  return Object.freeze({ path, root, byteLength, contentType, sha256: hash.digest("hex"),
    openChunks: (_required: Record<string, never>, optional: { signal?: AbortSignal } = {}) => openChunks({ filesystem: deps.filesystem, path }, optional),
  });
}

export function createStagedFileAdapter(deps: StagedFileDependencies, _optional: Record<string, never> = {}) {
  return {
    withStagedFile: <T>(required: Omit<Parameters<typeof withStagedFile<T>>[0], "deps">, optional: { signal?: AbortSignal } = {}) => withStagedFile({ deps, ...required }, optional),
    sealStagedFile: (required: Omit<Parameters<typeof sealStagedFile>[0], "deps">, optional: { signal?: AbortSignal } = {}) => sealStagedFile({ deps, ...required }, optional),
  };
}
