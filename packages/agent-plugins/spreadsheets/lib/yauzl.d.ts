declare module "yauzl" {
  import type { Readable } from "node:stream";
  interface Entry { uncompressedSize: number }
  interface Zip {
    eachEntry(): AsyncIterable<Entry>;
    openReadStreamPromise(entry: Entry): Promise<Readable>;
    close(): void;
  }
  export function fromBufferPromise(bytes: Buffer, options: { lazyEntries: boolean; validateEntrySizes: boolean }): Promise<Zip>;
}
