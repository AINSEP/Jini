# `@jini-ai/artifacts`

An in-memory artifact store with validated, host-supplied manifests. The universal root entry
exports the store, manifest types/validation, and `ArtifactStoreToken` (`jini.artifactStore`).

The unused publication guard, stub-regression scanner and `./node` entry, runtime rewrite chain,
and streaming tag suppressor were retired in [w2-042](../../development/cut-log/w2-042.md).
The store/manifest package remains pending a separate package retirement; no stored files were changed.

## Usage

```ts
import { createInMemoryArtifactStore } from '@jini-ai/artifacts';

const store = createInMemoryArtifactStore({}, {
  taxonomy: {
    allowedKinds: new Set(['document']),
    allowedRenderers: new Set(['markdown']),
    allowedExports: new Set(['md']),
  },
});
await store.create({ name: 'report.md', content: '# Findings', artifactManifest: {
  kind: 'document', renderer: 'markdown', exports: ['md'],
} });
const record = await store.get({ name: 'report.md' });
```

`ArtifactStore` provides create/get/list. Creates validate before decoding or replacing the old
record; lists sort by descending manifest update time. `ArtifactRecord.content` is `Uint8Array`.
Hosts can inject a codec, manifest inferrer and clock; the default taxonomy accepts no kinds.
The store has no disk persistence, quota, delete or publication workflow, and returns records by reference.

`ArtifactManifestRequiredError` and `ArtifactManifestInvalidError` preserve typed failures for missing
or invalid manifests. Manifest path, taxonomy and metadata-size validation remain unchanged.

The root is ESM and runtime-universal. `@jini-ai/core` supplies its DI token.
Apache-2.0; see the repo `NOTICE` and archived provenance ledger.
