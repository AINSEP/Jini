# `@jini-ai/artifacts`

## Integration update (2026-10-01)

This section supersedes the deferred-conversion notes and positional examples below. All public
callables now accept required/optional objects, including the store and manifest APIs.

```ts
const store = createInMemoryArtifactStore({}, {
  taxonomy,
  inferManifest: ({ entry }) => entry.endsWith('.md')
    ? { kind: 'document', renderer: 'markdown', exports: ['md'] } : null,
  now: () => new Date().toISOString(),
});
await store.get({ name: 'report.md' });
resolveArtifactManifest({ input, taxonomy, inferManifest }, { now });
validateArtifactManifestInput({ manifest, entry, taxonomy }, { preserveUpdatedAt: true });
noopManifestInferrer({ entry });
```

`ArtifactRecord.content` is typed as `Uint8Array`; decode text with `new TextDecoder().decode(content)`.
Node still produces Buffer instances by default. Browser/edge runtimes use native UTF-8/base64
primitives without a Buffer polyfill; custom decoders are injected as `contentCodec.decode({ content },
{ encoding })`. Validation precedes decoding. Manifest metadata size remains bounded in UTF-8 bytes.
The existing root (universal) and `./node` (Node) export maps remain unchanged; the existing barrel
exposes `ArtifactContentCodecPort`. Verification is not run (owner directive); see INTEGRATION-REPORT.md.


The 2026-10-01 breaking argument conversion is documented in [API-CONVERSION.md](./API-CONVERSION.md). Required values use the first object; optional settings use the second. Pre-existing dirty APIs remain deferred and are explicitly listed there.


A store for the files an agent produces during a run — an HTML page, a Markdown doc, an SVG — with the
guard rails that make those files safe to show and safe to publish. Every artifact carries a validated
manifest, so a renderer knows what it is looking at; a publication guard refuses to ship content still
full of placeholder text; a stub guard catches the regression where a re-run replaces a real artifact
with a near-empty one; and a text suppressor keeps artifact markup out of the visible chat stream
while it is still being written. The root entry point is pure decision logic and types — Node-only
disk scanning lives behind `./node`.

## Install

```sh
npm install @jini-ai/artifacts
```

No peer dependencies. `@jini-ai/core` is a regular dependency (for the DI token), installed
automatically. `ArtifactStoreToken` uses core's object-based token factory and has the ID
`jini.artifactStore`, version `1` and singleton cardinality.

## What you get

**The store port** — `ArtifactStore` (`create` / `get` / `list`) with `CreateArtifactInput`
(`{ name, content, encoding?, artifactManifest? }`) and `ArtifactRecord`, plus
`ArtifactStoreToken` for binding one into a `@jini-ai/core` composition, and
`createInMemoryArtifactStore({}, options)` as the reference implementation. `create` throws
`ArtifactManifestRequiredError` when no manifest was supplied and the inferrer produced none, and
`ArtifactManifestInvalidError` when the resolved manifest fails taxonomy validation.

**Manifests** — `ArtifactManifest`, `ArtifactStatus`, `ArtifactManifestTaxonomy` /
`emptyArtifactManifestTaxonomy`, with `validateArtifactManifestInput`, `sanitizeManifest`,
`parsePersistedManifest`, `resolveArtifactManifest`, and the `ManifestInferrer` seam
(`noopManifestInferrer` is the default).

**Publication guard** — `assertArtifactPublicationAllowed`, `shouldBlockPublication`,
`findBlockedPlaceholders`, `isPublicationGuardedKind`, `buildArtifactPublicationBlockedMessage`,
`ArtifactPublicationBlockedError`, `ARTIFACT_PUBLICATION_BLOCKED_CODE`, and
`PublicationGuardConfig` / `emptyPublicationGuardConfig`. Both `guardedKinds` and
`blockedPlaceholders` are entirely config — this package ships an empty default rather than opinions
about your content.

**Stub guard** — the pure half: `classifyArtifactStubGuard`, `readArtifactStubGuardConfigFromEnv`,
`slugifyArtifactIdentifier`, `artifactIdentifiersMatch`, `EMPTY_SLUG_FALLBACK_NAME`,
`ArtifactStubGuardMode` (`'reject' | 'warn' | 'off'`), `ArtifactStubGuardConfig` /
`DEFAULT_ARTIFACT_STUB_GUARD_CONFIG`, `PriorArtifactSibling`, `ArtifactStubGuardWarning`,
`EvaluateArtifactStubGuardResult`, `ArtifactRegressionError`.

**Text suppression** — `createTaggedTextSuppressor`, `createXmlTagTextSuppressor({ tagNames })`,
`createToolCallTextSuppressor`, and `emitWithTextSuppressor`, with `ArtifactTextSuppressor` /
`ArtifactTextSuppressorStats` / `StreamTextEvent` / `StreamEventSink`.

**Runtime compat** — `RuntimeCompatNormalizer`, `noopRuntimeCompatNormalizer`, and
`composeRuntimeCompatNormalizers`, for adapting an older persisted artifact body forward.

**`./node`** — the disk-touching half of the stub guard: `findPriorArtifactSiblings` and
`evaluateArtifactStubGuard` with `EvaluateArtifactStubGuardInput`.

## Usage

```ts
import {
  createInMemoryArtifactStore,
  createXmlTagTextSuppressor,
  emitWithTextSuppressor,
  assertArtifactPublicationAllowed,
  type ArtifactManifestTaxonomy,
} from '@jini-ai/artifacts';

// The taxonomy is yours; the shipped default accepts nothing on purpose.
const taxonomy: ArtifactManifestTaxonomy = {
  allowedKinds: new Set(['document', 'page']),
  allowedRenderers: new Set(['markdown', 'html']),
  allowedExports: new Set(['md', 'html', 'pdf']),
};

const store = createInMemoryArtifactStore({}, {
  taxonomy,
  inferManifest: ({ entry }) =>
    entry.endsWith('.md') ? { kind: 'document', renderer: 'markdown', exports: ['md'] } : null,
});

const record = await store.create({
  name: 'report.md',
  content: '# Findings\n',
  artifactManifest: {
    kind: 'document',
    renderer: 'markdown',
    exports: ['md'],
    title: 'Findings',
  },
});

// Refuse to publish content still full of placeholders.
assertArtifactPublicationAllowed({ kind: 'document', value: record.content, config: {
  guardedKinds: new Set(['document']),
  blockedPlaceholders: ['TODO', 'Lorem ipsum'],
} });

// Keep artifact markup out of the visible stream while it streams.
const suppressor = createXmlTagTextSuppressor({ tagNames: ['artifact'] });
emitWithTextSuppressor({
  suppressor,
  onEvent: (ev) => process.stdout.write(ev.delta),
  text: 'hello <artifact>',
});
```

For the disk-backed regression check, import the Node half explicitly:

```ts
import { evaluateArtifactStubGuard } from '@jini-ai/artifacts/node';
```

`PublicationGuardConfig`, `ArtifactManifestTaxonomy`, and `EvaluateArtifactStubGuardInput` are the
types to read for exact field names before wiring real config through.

## Entry points

| subpath | what's behind it | extra dep it pulls in |
|---|---|---|
| `.` | The store port and its in-memory reference, manifests, the publication guard, the pure stub-guard decision logic, text suppression, runtime compat, and `ArtifactStoreToken`. | none |
| `./node` | `findPriorArtifactSiblings` / `evaluateArtifactStubGuard` — the real disk I/O half of the stub guard. Split out so importing the universal logic never forces a resolver to also resolve `node:fs`/`node:path`. | none (Node built-ins) |

## What's swappable

`ArtifactStore` is the port; `createInMemoryArtifactStore` is explicitly a reference implementation
with no durable persistence, so a real adapter (disk, S3, a database) is expected to replace it and
bind through `ArtifactStoreToken`. `ManifestInferrer` decides what an unmanifested artifact becomes.
`ArtifactManifestTaxonomy` and `PublicationGuardConfig` are both caller-supplied and both ship
*empty* — this package validates against your taxonomy rather than asserting one. `ArtifactStubGuardMode`
lets a host pick reject/warn/off. `RuntimeCompatNormalizer` is composable. Fixed: the manifest
validation and sanitization rules themselves, the stub-guard classification logic, and the
suppressor state machines.

## Runtime

`jini.runtime: "universal"` — per-entry, `.` is universal (no Node or browser globals) and `./node`
is Node-only.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and the design decisions behind each
generalization. Apache-2.0, inherited from Open Design — see the repo `NOTICE`.

Document-linked sources use `saveDocumentArtifact` / `readDocumentArtifact` with the existing
`ArtifactStore`. Hosts opt their manifest taxonomy into kinds `chart` and `slides`, renderer
`document-artifact`, and export `json`. Chart sources pin a document revision, worksheet and A1
rectangle; slide sources retain stable slide IDs, editable titles, bodies and speaker notes.
`documentArtifactSurfaceProperties` supplies the link metadata for A2UI `createSurface`; snapshots
preserve it. Resolving document access, rendering a preview, and native file export use host adapters.

## Generated output for a completed run

Create one in-memory instance per run. Keep issuance and completion in the generator.
Bind the reader to the authenticated app and run on the host. A name is display metadata.
The reader only accesses bytes issued by this instance.

```ts
const access = createRunArtifactAccess({ appId, runId });
const claim = access.issue(await store.create(input));
// After the run succeeds
access.complete();
const output = access.read({ appId, runId, claim, maxBytes });
```

Retain the instance while the output is needed. Releasing it or restarting the host
ends access to those snapshots.
