import type { SniffedContentType } from './content-type-sniffer.js';
import type { BlobStorePort } from './ports.js';
import { publicVideoCopy } from './public-video-copy.js';
import { stripPublicVideoMetadata } from './public-video-metadata.js';

type Video = Awaited<ReturnType<typeof publicVideoCopy>> & {
  sniffed: SniffedContentType;
  etag: string;
};

type Request = {
  digest: string;
  produce: () => Promise<Video>;
  fallback: () => Video;
};

/** Shared stores must atomically retain the chosen representation, including a failed remux. */
export interface PublicVideoStore {
  getOrCreate(request: Request): Promise<Video>;
}

export class VideoQueueFull extends Error {}

/**
 * Never evict a playing clip to admit another. Once a budget is exhausted, new
 * digests use the deterministic, offset-preserving scrub. Capacity only decreases,
 * so an uncached fallback cannot later become a remux during the store's lifetime.
 */
class MemoryVideoStore implements PublicVideoStore {
  private readonly copies = new Map<string, Video | null>();
  private remaining = 512 * 1024 * 1024;

  find(digest: string) {
    return this.copies.get(digest);
  }

  async getOrCreate({ digest, produce, fallback }: Request): Promise<Video> {
    const stored = this.find(digest);
    if (stored !== undefined) return stored ?? fallback();
    if (this.copies.size >= 1024 || this.remaining === 0) return fallback();
    const result = await produce();
    if (this.copies.size >= 1024) return fallback();
    const size = result.bytes.buffer.byteLength;
    if (size > this.remaining) {
      this.copies.set(digest, null);
      return fallback();
    }
    this.remaining -= size;
    this.copies.set(digest, result);
    return result;
  }
}

/** One coordinator per handler, shared across requests after the access and blob lookups. */
export class PublicVideoCopies {
  private readonly memory = new MemoryVideoStore();
  private readonly reads = new Map<string, Promise<Uint8Array>>();
  private readonly pending = new Map<string, Promise<Video>>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;

  find(digest: string) {
    return this.memory.find(digest) ?? this.pending.get(digest);
  }

  /** Concurrent cold ranges share the source read as well as the remux. */
  read({ store, storageKey }: { store: BlobStorePort; storageKey: string }): Promise<Uint8Array> {
    const job = this.reads.get(storageKey);
    if (job) return job;
    const read = store.get({ storageKey }).finally(() => this.reads.delete(storageKey));
    this.reads.set(storageKey, read);
    return read;
  }

  resolve({ digest, sniffed, bytes, hash, options }: {
    digest: string;
    sniffed: SniffedContentType;
    bytes: Uint8Array;
    hash: (input: { identity: string; bytes?: Uint8Array }) => string;
    options: (NonNullable<Parameters<typeof publicVideoCopy>[1]> & { store?: PublicVideoStore }) | undefined;
  }): Promise<Video> {
    const job = this.pending.get(digest);
    if (job) return job;
    const input = { contentType: sniffed, bytes };
    const tag = (copy: Awaited<ReturnType<typeof publicVideoCopy>>): Video => ({
      ...copy, sniffed, etag: `"${hash({ identity: '', bytes: copy.bytes })}"`,
    });
    const created = (options?.store ?? this.memory).getOrCreate({
      digest,
      produce: () => this.limitedRemux(async () => tag(await publicVideoCopy(input, options))),
      fallback: () => tag({ status: 'unavailable', bytes: stripPublicVideoMetadata(input) }),
    }).finally(() => this.pending.delete(digest));
    this.pending.set(digest, created);
    return created;
  }

  private async limitedRemux(produce: Request['produce']): Promise<Video> {
    if (this.waiting.length >= 8) throw new VideoQueueFull('Video processing queue is full');
    if (this.running < 2) this.running++;
    else await new Promise<void>(resolve => this.waiting.push(resolve));
    try {
      return await produce();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
