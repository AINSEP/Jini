# `@jini-ai/integrations/media-providers`

A gateway for generating images, video, and audio across many vendors behind one call. You register
model capabilities (which models exist, what sizes/durations/aspect ratios each accepts, whether it
supports image-to-video), hand a `MediaGenerationRequest` to the dispatch engine, and get bytes back
— with the per-vendor request building, response parsing, size/duration snapping, and SSRF guarding
already done. Generation costs real money, so two things default to *off*: the execution policy denies
everything until a host opts in, and a missing renderer fails closed rather than silently returning a
placeholder.

## Install

```sh
npm install @jini-ai/integrations
```

The engine depends on `@jini-ai/core`. The explicit Node transport adapter uses the optional
`@jini-ai/platform` peer. SQLite task storage uses the host-injected opener; importing the engine
or catalog does not open a database. Vendor modules are inert on import; the host owns registration.

## What you get

**Vendor catalogue as reference data** — `MEDIA_PROVIDERS`, `IMAGE_MODELS`, `VIDEO_MODELS`,
`AUDIO_MODELS_BY_KIND`, `MEDIA_ASPECTS`, `VIDEO_LENGTHS_SEC`, `AUDIO_DURATIONS_SEC`,
`PROVIDER_CREDENTIAL_ENV_VARS`, with lookups `findMediaModel`, `findProvider`, `modelsForSurface`.

**Dispatch engine** — `createMediaDispatchEngine({ registry, httpClient, guardedFetch }, { credentials, allowStubFallback })` →
`MediaDispatchEngine` with `generate({ surface, model }, optionalRequestFields)` → `MediaGenerationResult`
(`{ bytes, providerNote, suggestedExt?, providerId, usedStubFallback, warnings }`).
`resolveProviderCredentialsFromEnv({ providerId, env })` fills `ProviderCredentials` from the documented
env-var names. `allowStubFallback` defaults to `false`: with no real renderer for a
(provider, surface) pair, generation throws rather than returning placeholder bytes that could be
mistaken for a real result.

**Provider contributions** — `createMediaProviderRegistry()` combines built-in catalog rows and
registered adapters. Plugins contribute through `mediaProviderDefinition` and the shared registry.
Use `createMediaWire()` to lend plugins the existing request/response and guarded download helpers.
`renderCustomOpenAIImage` remains for the live custom-image override path.

**Video request building** — `buildVideoRequest`, `resolveWireModel`, `deriveVideoFamily`,
`normalizeVideoResponse`, and the snapping helpers `snapDuration`, `snapResolutionToken`,
`snapSizeToSupported`, `snapVeoSize` (an out-of-range request is clamped and reported in `warnings`,
not rejected).

**Guarded transport** — injected `httpClient` and `guardedFetch` ports pin vetted DNS peers, refuse
redirects, and bound downloads. Private and loopback peers are denied unless the host explicitly
configures its guarded client for development. Standalone URL preview and submit-and-poll stores
were retired in w2-122; synchronous generation and the task store remain active.

**Task store port** — `MediaTaskStore` (`create` / `get` / `update` / `listByOwner` / `delete` /
`reconcileOnBoot`), with `createInMemoryMediaTaskStore()` and the durable
`createSqliteMediaTaskStore(dbPath)` → `SqliteMediaTaskStore` (adds `close()`). `reconcileOnBoot`
marks tasks still `queued`/`running` after a restart as `interrupted`, since nothing can resume them.

**Policy port** — `MediaPolicy` (`evaluate({ surface }, { model })` → denial or `null`),
`createAllowlistMediaPolicy({}, policy)`, `MediaExecutionPolicy`, and
`DEFAULT_MEDIA_EXECUTION_POLICY` — which is `{ mode: 'disabled' }`. Deny by default is deliberate: a
host must opt in rather than getting unrestricted, real-money generation by omitting a config.

**Attachment staging** — `createFsAttachmentStaging({ cwd }, options)` → `AttachmentStaging`,
with `stage({ imagePaths }, { uploadRoot })`.

**DI tokens** — `MediaTaskStoreToken`, `MediaPolicyToken`.

## Usage

```ts
import {
  createBuiltinVendorAdapterRegistry,
  createMediaDispatchEngine,
  createAllowlistMediaPolicy,
  createInMemoryMediaTaskStore,
  resolveProviderCredentialsFromEnv,
} from '@jini-ai/integrations/media-providers';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '@jini-ai/integrations/media-providers/node';

// Deny-by-default: this must be opted into explicitly.
const policy = createAllowlistMediaPolicy({}, {
  mode: 'enabled',
  allowedSurfaces: ['image'],
  allowedModels: ['dall-e-3'],
});

const denial = policy.evaluate({ surface: 'image' }, { model: 'dall-e-3' });
if (denial) throw new Error(`${denial.code}: ${denial.message}`);

const engine = createMediaDispatchEngine({
  registry: createBuiltinVendorAdapterRegistry(),
  httpClient: createNodeMediaHttpClient({}),
  guardedFetch: nodeMediaGuardedFetch,
}, {
  credentials: { openai: resolveProviderCredentialsFromEnv({ providerId: 'openai', env: process.env }) },
  // allowStubFallback stays false — a missing renderer must fail, not fake a result.
});

const result = await engine.generate({
  surface: 'image',
  model: 'dall-e-3',
}, {
  prompt: 'a lighthouse at dusk',
  aspect: '16:9',
});

console.log(result.providerId, result.bytes.length, result.warnings);

const tasks = createInMemoryMediaTaskStore();
// This legacy task-store API awaits conversion by its current file owner.
await tasks.reconcileOnBoot({ terminalTtlMs: 7 * 24 * 60 * 60 * 1000 });
```

`MediaGenerationRequest`, `ModelCapability`, and `MediaTaskCreateInput` are the types to read for
their full field sets — `MediaGenerationRequest` in particular carries a dozen optional dials
(`duration`, `voice`, `audioKind`, `language`, `loop`, `imageRef`, …) beyond the four used above.

## What's swappable

The host owns the `MediaTaskStore`, `MediaPolicy`, provider registry and guarded outbound ports.
The engine carries the injected transport through vendor requests and returned-asset downloads.
`requestInit.dispatcher` is rejected because it could replace the DNS-pinned socket. Configure
pooling, DNS and private-network development policy on the guarded client. See [API.md](API.md).
`ProviderCredentials` are passed in, never read from the environment implicitly — you call
`resolveProviderCredentialsFromEnv` yourself if you want that. Fixed: each vendor's actual HTTP
contract, the SSRF blocklist rules, and the snapping logic.

## Wiring

Why the engine takes its transport as ports: [extraction plan](../../../../ADS-memory/reports/jini-port/extraction-plan.md).

**Ports the host injects** (all carried by `MediaDispatchEngineRequired`, `RenderContext`,
and the internal `assertAndFetchExternalAsset` options):

- `httpClient: HttpClientPort` (`@jini-ai/core/primitives`), a policy-enforcing guarded client.
- `guardedFetch: MediaGuardedFetch`, which projects that client's bounded response into a fetch
  `Response` for vendor adapters. `fetchMediaOutbound` requires it; render contexts refuse network I/O without it.

**Provides:** `createMediaDispatchEngine`, the provider registry and guarded asset downloads.

```ts
import { createBuiltinVendorAdapterRegistry, createMediaDispatchEngine } from '@jini-ai/integrations/media-providers';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '@jini-ai/integrations/media-providers/node';

const engine = createMediaDispatchEngine(
  { registry: createBuiltinVendorAdapterRegistry(), httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch },
  { credentials },
);
```

`dispatch/node.ts` is the composer: it is the only non-test file here that imports
`@jini-ai/platform`, and it binds the platform's guarded fetch as `nodeMediaGuardedFetch`. The engine
never imports it: every host passes `guardedFetch` explicitly and construction fails without it.

**Must never import:** `@jini-ai/platform` (or any other package's implementation) outside
`dispatch/node.ts`, a raw `fetch`, or host code.

## Runtime

`jini.runtime: "node"` — `Buffer`, `undici`, `node:dns` for the SSRF guard, `node:fs` for attachment
staging.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance, exactly which vendors are ported versus
deferred, and this package's maturity status. Apache-2.0, inherited from Open Design — see the repo
`NOTICE`.
