import fs from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isUint8Array } from 'node:util/types';
import { hasJpegSignature, hasPngSignature, hasWebpSignature } from '@jini-ai/core/primitives';

export type CliImage = {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  bytes: Uint8Array;
};

type StageOptions = {
  signal?: AbortSignal;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
};

function limit(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('Invalid CLI image limit');
  return value;
}

function extension(mime: CliImage['mimeType'], body: Uint8Array): string {
  if (mime === 'image/png' && hasPngSignature({ body })) return 'png';
  if (mime === 'image/jpeg' && hasJpegSignature({ body })) return 'jpg';
  if (mime === 'image/webp' && hasWebpSignature({ body })) return 'webp';
  throw new TypeError('Invalid CLI image signature or MIME type');
}

function admit(images: readonly CliImage[], options: StageOptions) {
  const maxFiles = limit(options.maxFiles === undefined ? 4 : options.maxFiles);
  const maxBytes = limit(options.maxFileBytes === undefined ? 25 * 1024 * 1024 : options.maxFileBytes);
  let remaining = limit(options.maxTotalBytes === undefined ? 100 * 1024 * 1024 : options.maxTotalBytes);
  const count = images.length;
  if (count > maxFiles) throw new RangeError('CLI image count limit exceeded');
  const files = [];
  for (let index = 0; index < count; index++) {
    const { bytes, mimeType } = images[index]!;
    if (!isUint8Array(bytes) || !bytes.byteLength) throw new TypeError('Invalid CLI image bytes');
    if (bytes.byteLength > maxBytes) throw new RangeError('CLI image file byte limit exceeded');
    if (bytes.byteLength > remaining) throw new RangeError('CLI image total byte limit exceeded');
    // Copy even Buffer views. Check and write the very same snapshot.
    const body = new Uint8Array(bytes);
    // A typed-array subclass can shadow byteLength. Never admit more than budgeted.
    if (body.byteLength > maxBytes || body.byteLength > remaining) {
      throw new RangeError('CLI image byte limit exceeded');
    }
    remaining -= body.byteLength;
    files.push({ name: `${index}.${extension(mimeType, body)}`, body });
  }
  return files;
}

async function privateRoot(root: string): Promise<string> {
  if (!isAbsolute(root)) throw new Error('CLI image root must be absolute');
  const path = resolve(root);
  const uid = process.geteuid?.();
  const parents = [];
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    parents.push(parent);
    if (parent === dirname(parent)) break;
  }
  // Walk from the filesystem root so a replaceable component is never followed.
  for (const parent of parents.reverse()) {
    const stat = await fs.lstat(parent);
    const shared = (stat.mode & 0o022) !== 0;
    const trusted = stat.uid === 0 || stat.uid === uid || parent === dirname(parent);
    // A trusted sticky directory protects the next (also ownership-checked) entry.
    if (!stat.isDirectory() || (uid !== undefined && (!trusted || (shared && !(stat.mode & 0o1000))))) {
      throw new Error('Unsafe CLI image root ancestor');
    }
  }
  const stat = await fs.lstat(path);
  if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077)))) {
    throw new Error('Expected a private CLI image root');
  }
  return path;
}

function closer(root: string, signal?: AbortSignal) {
  let pending: Promise<void> | undefined;
  // An abort listener cannot reject to the caller. Retain its outcome until
  // the owner joins it through close(), including failures that need a retry.
  const remove = () => fs.rm(root, { recursive: true, force: true }).then(() => true, () => false);
  let background: Promise<boolean> | undefined;
  function onAbort() {
    background = remove();
  }
  function close(): Promise<void> {
    signal?.removeEventListener('abort', onAbort);
    return pending ??= (background ?? remove()).then(removed => {
      if (!removed) {
        background = undefined;
        pending = undefined;
        throw new Error('CLI image cleanup failed');
      }
    });
  }
  return { close, watch: () => signal?.addEventListener('abort', onAbort, { once: true }) };
}

/**
 * Stage already authorized images under a stable, private, host-owned absolute root.
 * Hosts using ACLs must enforce equivalent privacy and prevent ancestor replacement.
 * Abort removes the directory even after handoff. Always await close in finally
 * after process settlement to join cleanup and observe any failure.
 */
export async function stageCliImages(
  { root, images }: { root: string; images: readonly CliImage[] },
  options: StageOptions = {},
): Promise<{ root: string; paths: readonly string[]; close(): Promise<void> }> {
  const { signal } = options;
  signal?.throwIfAborted();
  const files = admit(images, options);
  const parent = await privateRoot(root);
  signal?.throwIfAborted();
  const directory = await fs.mkdtemp(join(parent, 'cli-images-'));
  const { close, watch } = closer(directory, signal);
  try {
    await fs.chmod(directory, 0o700);
    const paths = [];
    for (const { name, body } of files) {
      signal?.throwIfAborted();
      const path = join(directory, name);
      await fs.writeFile(path, body, { flag: 'wx', mode: 0o400, signal });
      await fs.chmod(path, 0o400); // Restore owner read even under a restrictive umask.
      paths.push(path);
    }
    signal?.throwIfAborted();
    watch();
    return { root: directory, paths, close };
  } catch (cause) {
    try {
      await close();
    } catch {
      throw new Error('CLI image staging and cleanup failed', { cause });
    }
    throw cause;
  }
}
