declare module 'yauzl' {
  interface Entry {
    readonly fileName: string;
    readonly generalPurposeBitFlag: number;
    readonly compressedSize: number;
    readonly uncompressedSize: number;
  }
  interface Zip {
    readonly entryCount: number;
    eachEntry(): AsyncIterable<Entry>;
    openReadStreamPromise(entry: Entry): Promise<AsyncIterable<Buffer>>;
    close(): void;
  }
  const yauzl: {
    fromBufferPromise(buffer: Buffer, options: { lazyEntries: boolean; validateEntrySizes: boolean; strictFileNames: boolean }): Promise<Zip>;
  };
  export default yauzl;
}
