Spec ID: SPEC-JINI-ARTIFACTS-API
Version: 3.0.0
Last Edited: 2026-12-01
Hash: sha256:ee125d00a1b85a3bc878adc451201ba5f02540307a89ba1c4694620edffb7100
spec_mode: reverse_spec


# API contract: artifacts

## Entry points and signatures

Exports: `@jini-ai/artifacts` (`.`), runtime-universal. Unused helpers and the Node entry were retired; see [w2-042](../../../../development/cut-log/w2-042.md).

| Root export | Return / dependencies |
|---|---|
| `validateArtifactManifestInput({ manifest: unknown, entry: unknown, taxonomy }, optional: ValidateManifestOptions = {})` | `{ ok: true, value: ArtifactManifest \| null } \| { ok: false, error: string }` |
| `sanitizeManifest({ manifest: Record<string, unknown>, entry: string }, optional: ValidateManifestOptions = {})` | `ArtifactManifest`; requires already validated fields |
| `parsePersistedManifest({ raw, fallbackEntry, taxonomy })` | `ArtifactManifest \| null` |
| `noopManifestInferrer({ entry })` | `null` |
| `resolveArtifactManifest({ input: CreateArtifactInput, taxonomy, inferManifest }, optional: ValidateManifestOptions = {})` | `ArtifactManifest` or typed error |
| `createInMemoryArtifactStore({}, options: InMemoryArtifactStoreOptions = {})` | `ArtifactStore`; optional `taxonomy`, `inferManifest`, `now: () => string`, `contentCodec` |
| `new ArtifactManifestRequiredError({ name })`; `new ArtifactManifestInvalidError({ message })` | `Error` with stable `code` |

`ArtifactManifestTaxonomy` supplies `allowedKinds`, `allowedRenderers`, `allowedExports` as read-only sets; `emptyArtifactManifestTaxonomy` accepts none. `ValidateManifestOptions` has `preserveUpdatedAt`, `now`. `ManifestInferrer({ entry }): Partial<ArtifactManifest> | null` is caller-supplied.

`ArtifactManifest` carries version, kind, title, entry, renderer, status (`streaming | complete | error`), exports, created/updated strings; optional primary (`string | true`), supporting files, source context ID and metadata. `CreateArtifactInput` requires `name`, string `content`; optional encoding (`utf8 | base64`) and unknown manifest.

`ArtifactStore.create(input: CreateArtifactInput): Promise<ArtifactRecord>`; `get({ name }): Promise<ArtifactRecord | null>`; `list(): Promise<ArtifactRecord[]>`. Records contain name, `Uint8Array` content and manifest. `ArtifactContentCodecPort.decode({ content }, { encoding? }): Uint8Array` supplies decoding. `ArtifactStoreToken` is the typed DI token `jini.artifactStore` and binds nothing automatically.

## Minimal wiring

```ts
import { createInMemoryArtifactStore } from '@jini-ai/artifacts';
const taxonomy = {
  allowedKinds: new Set(['document']), allowedRenderers: new Set(['html']),
  allowedExports: new Set(['html']),
};
const store = createInMemoryArtifactStore({}, { taxonomy });
await store.create({ name: 'report.html', content: html,
  artifactManifest: { kind: 'document', renderer: 'html', exports: ['html'] } });
```

Consumers own policy and persistent adapters. Evidence: manifest/store source and retained source tests; no local execution.

## Supplementary public contracts

These names are also reachable through the current export map. Parameter declarations below preserve source defaults, destructuring and collaborator types; linked declarations define result and DTO details. They do not add runtime validation beyond the behavior and error contracts. Types erase at runtime.

| Additional exported names | Kind and source |
|---|---|
| `ArtifactStatus` | type; [manifest.ts](../../src/manifest.ts) |

## Current manifest boundary

The current `package.json` exposes `.`. Internal source exports do not create additional supported import paths. The contracts above describe source, not generated output.
