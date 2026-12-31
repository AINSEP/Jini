interface ZipSource<Entry> {
  eachEntry(): AsyncIterable<Entry>;
  openReadStreamPromise(entry: Entry): Promise<AsyncIterable<Uint8Array> & { destroy?(): void }>;
}

/** Stream one entry at a time. The caller owns archive closure and admission policy.
 * No stream opens until the policy accepts the metadata and requests bytes. */
export async function* readZipEntries<Entry, Result>({ zip, project }: {
  zip: ZipSource<Entry>;
  project: (entry: Entry, read: () => AsyncIterable<Uint8Array>) => Result;
}, _options = {}): AsyncIterable<Result> {
  for await (const entry of zip.eachEntry()) {
    yield project(entry, async function* read() {
      const stream = await zip.openReadStreamPromise(entry);
      try { yield* stream; }
      finally { stream.destroy?.(); }
    });
  }
}
