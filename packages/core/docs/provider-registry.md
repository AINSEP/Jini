# Provider registry — frozen contract (2026-10-21)

`@jini-ai/core/provider-registry` (also re-exported from `@jini-ai/core`) and
`@jini-ai/agent-plugins/lifecycle` (`defineProviderContribution`, `contributeProviders`).
Other cloud builds depend on these names and semantics. **Change only additively**; a breaking
change needs an owner decision and a migration of every consumer in the same change.

## Why

Four registry shapes grew independently (provider audit 2026-10-21, cross-cutting point 2). New
provider seams (mail, DNS, object storage, analytics sinks, search) use this one; the four existing
ones migrate later (below). The audit's provider discipline applies: open string id, typed
never-thrown call results, pre-resolved per-provider credentials, guarded outbound HTTP.

## Contract

| Export | Semantics |
|---|---|
| `PROVIDER_ID_PATTERN` | `^[a-z][a-z0-9_]{0,63}$` — the plugin-tool name grammar (agent-plugins `lifecycle/tools/manifest.ts`). |
| `createProviderRegistry<T>({ contract }, { defaultProviderId?, validate?, seed? })` | Independent registry per contract. `defaultProviderId` is validated eagerly (throws) but need not be registered yet. |
| `register({ definition })` | Core/built-in. **Throws** `ProviderRegistryError` (`invalid_id` / `invalid_provider` / `duplicate`). Core wins an id: an earlier plugin entry is displaced and a `displaced_by_core` refusal recorded, so plugin load order can never turn a core registration into a boot crash. |
| `contribute({ definition, pluginId, contract? })` | Plugin. **Never throws**; returns `false` and appends to `refusals()` (`contract_mismatch` / `invalid_id` / `invalid_provider` / `duplicate`); a throwing validator or provider/id getter is an `invalid_provider` refusal. First plugin to claim an id keeps it. |
| `get` / `has` / `list` / `getDefault` / `refusals` | Every method (and the result constructors) takes the reserved optional object `(required, optional = {})`. `get` returns `undefined` on a miss. Entries and snapshots are frozen; `provider` keeps its identity (not deep-frozen, so stateful adapters still work). `list` is registration order. |
| `ProviderResult<T>` | `{status:'ok',value}` · `{status:'rejected',error}` (definitively refused; nothing happened) · `{status:'unknown',error}` (indeterminate — reconcile, never blind-retry). Error codes are the named unions `ProviderRejectedCode` / `ProviderUnknownCode`; `message` is caller-safe. Constructors: `providerOk`, `providerRejected`, `providerUnknown`. |
| `ProviderContext` | `{ workspaceId, siteId?, providerAccountId?, mode: 'test'\|'live' }`. Credentials are never carried here — the host pre-resolves them per provider. Seams extend it (commerce adds `credentials`, `httpClient`, …). |
| `DomainRequirement` | `{ purpose: 'mail'\|'site'\|'tls', domain, providerId, records: DomainRecordRequirement[] }`. Lives in core, **not** devops/dns: mail/site/TLS providers declare needs; a DNS provider or the operator satisfies them. |
| `defineProviderContribution({ contract, filename, parse, validate }, { onReadError?, importRefusalReason?, importErrorReason? })` | Wraps `defineExecutablePluginContribution` (same trust gates: active plugin, bundled digest, contained `.mjs`). Descriptor minimum `{ id, module, label? }`. A bad id is refused **before** the module is imported. Items are `{ contract, pluginId, definition }`. Absent recovery policies default to refusal lines (unreadable manifest, throwing import/validator/parser, hostile descriptor), so one broken plugin never discards the others. Lives in agent-plugins because core cannot import agent-plugins (it already depends on core). |
| `contributeProviders({ registry, loaded })` | Offers loaded items to the registry; returns `{ accepted, refusals }` with loader refusals first, then registry refusals. Never throws. |

## Migration of the four existing registries (not done in this build)

All four use **hyphenated** ids today; the frozen grammar has underscores and no hyphens. Each
migration therefore needs an id decision first (owner question): map `-`→`_` with a read-side alias
for persisted ids, or keep the seam's legacy grammar behind a seam-local alias table.

1. **media `VendorAdapterRegistry`** (integrations `media-providers/dispatch/vendor-registry{,-core}.ts`).
   Keyed by `(providerId, routeKey)`, so either one registry per route key (`image`, `video`, …) or
   `T = Record<routeKey, VendorAdapter>` per provider id. Builtins via `seed`; drop the lazy
   `BuiltinVendorAdapterRegistry` singleton (already deprecated) and build once at composition;
   plugin vendors via `defineProviderContribution` with `contract: 'media'`. Ids today: `openai`,
   `custom-image`, `imagerouter`, `tavily-search` … → needs the hyphen decision.
2. **visitor-auth** (capability-providers `visitor-auth/registry.ts`). Closest shape already
   (register/get/has/list, append-only, throws on duplicate). `T = VisitorAuthProviderDefinition`
   minus `id` (moves to `definition.id`), `validatedCopy` becomes `validate` + a deep-freeze the seam
   keeps; `VisitorAuthRegistryError` codes map 1:1 (`duplicate-provider`→`duplicate`). Grammar today
   `^[a-z0-9][a-z0-9._-]*$` (dots and hyphens).
3. **`OAuthProviderRegistry`** (oauth `registry.ts`). Behaviour changes: today `register` silently
   **replaces** a duplicate and `get` **throws** `OAuthError` on a miss. Migrate as: descriptors via
   `seed`/`register` (`assertValidOAuthProvider` as `validate`), keep a thin seam wrapper whose `get`
   throws the existing `OAuthError` on `undefined`, keep `structuredClone` on read in the wrapper.
   Descriptor-only plugin providers (data, not code) stay on a data contribution, then `contribute`.
   Grammar today `^[a-z0-9][a-z0-9-]{0,63}$`.
4. **commerce `createPaymentProviderRegistry`** (commerce `payments/registry.ts`). Same throwing
   policy; `refund`/capabilities check becomes `validate`; `get` miss changes `null`→`undefined`
   (wrapper or caller update). Its local `ProviderContext` extends core's (`credentials`,
   `httpClient`, `now`, `webhookUrl`, `returnUrl`, `cancelUrl`); its `PaymentError` result maps onto
   `ProviderResult`. **Blocker:** commerce ids are also URL segments and env-var fragments
   (grammar `^[a-z0-9]+(-[a-z0-9]+)*$`), so the hyphen→underscore change touches webhook
   routes and env names. Another cloud build edits commerce today — migrate after it lands.

## v1 module contract (additive)

Use this recipe for a new provider seam. Existing seams keep their current contracts.
The registry owns identity, registration order, defaults and plugin refusals. Each
registered value is a lazy `ProviderEntry<Port, Capability>`.

1. **Define the fixed model and port** in `@jini-ai/core/contracts/<domain>`.
   Give requests and responses concrete domain types. Keep vendor SDK types inside
   the adapter. Export the required method names alongside the interface.
   An `OperationPort` has async methods returning `ProviderResult`. A `ResourcePort`
   mounts synchronously after load. Both use the same provider entry and registry.
2. **Publish each vendor at `./adapters/<vendor>`** in the domain package.
   Declare its SDK as an optional peer. Resolve credentials in the host and close
   over them in the adapter. List only credential key names in the entry.
3. **Register the definitions at host startup** with `createProviderRegistry`.
   Use `createProviderIdAliases` on reads for persisted hyphenated ids. Store new
   settings and registry definitions under canonical ids.
4. **Write tools once per port** in `./tools`. Pass in the registry. Select, invoke
   once or mount, then present the result. Only the composition root imports vendor entries.
5. **Run the shared conformance kit for every adapter**, then run the domain kit
   against its operations. Include unsupported requests and ambiguous writes.

For example, a read-only catalog seam can use the following model and adapter.
The adapter's local `client.js` is the only module that imports its optional SDK.

```ts
// @jini-ai/core/contracts/catalog
import type { ProviderResult } from '../provider-registry.js';
import type { OperationPort } from '../provider-entry.js';
import type { DomainModel } from './model.js';

export interface Lookup { key: string }
export interface Item extends DomainModel { schemaVersion: 1; name: string }
export const catalogMethods = ['lookup'] as const;
export const catalogPort = { kind: 'operation', methods: catalogMethods } as const;
export interface CatalogPort extends OperationPort<typeof catalogMethods[number]> {
  lookup(input: Lookup, opts: { signal?: AbortSignal }): Promise<ProviderResult<Item>>;
}
```

```ts
// ./adapters/example
import { defineProviderEntry } from '@jini-ai/core/provider-entry';
import { catalogPort, type CatalogPort } from '@jini-ai/core/contracts/catalog';

export function makeExample(token: string) {
  return {
    id: 'example_catalog',
    provider: defineProviderEntry<CatalogPort, 'lookup'>({
      contract: 'catalog', port: catalogPort, version: 1, capabilities: ['lookup'],
      credentialKeys: ['catalog_token'], remote: true,
      supports: input => typeof input === 'object' && input !== null
        && 'key' in input && typeof input.key === 'string',
      async load({ signal }) {
        const { createClient } = await import('./client.js');
        signal?.throwIfAborted();
        return createClient(token);
      },
    }),
  };
}
```

`defineProviderEntry` snapshots the descriptor, capability flags and credential
names. The registry checks the id. Pass `providerEntryValidator` to check the
entry metadata and match contributions to the host's port. The first load
checks for callable methods using the exported list. Keep additional checks
for safety or cross-field rules, such as a capability requiring an optional
method. Test behavior in the domain kit.

Concurrent loads share one promise. The first caller's signal controls initialization. A failed or
cancelled initialization releases the cache. Missing package imports raise
`MissingProviderPeerError` with the package to install. The host calls
`dispose?.()` when retiring the entry.

```ts
// Composition root
import { createProviderRegistry } from '@jini-ai/core/provider-registry';
import { createProviderIdAliases, providerEntryValidator, type ProviderEntry } from '@jini-ai/core/provider-entry';
import { catalogPort, type CatalogPort } from '@jini-ai/core/contracts/catalog';

const aliases = createProviderIdAliases({ 'example-catalog': 'example_catalog' });
const registry = createProviderRegistry<ProviderEntry<CatalogPort>>({ contract: 'catalog' }, {
  validate: providerEntryValidator({ contract: 'catalog', port: catalogPort }),
  seed: [makeExample(token)],
});
const legacy = aliases.get(registry, 'example-catalog');
```

```ts
// ./tools/lookup — receive registry, aliases and host options by injection
import { invokeProvider, selectProvider } from '@jini-ai/core/provider-entry';

const selected = await selectProvider(registry, {
  aliases, explicitId, settingId, request, credentialsPresent, probe: context,
});
if (selected.status !== 'ok') return selected;
return invokeProvider(selected.value, 'lookup',
  (port, options) => port.lookup(request, options), { signal, correlationId });
```

An explicit id overrides a workspace setting. Either choice is binding. A missing
or unavailable choice returns a rejection. Otherwise selection checks the configured
default and then registration order. Supply a set of available credential names or
a predicate `(key, providerId) => boolean`. A binding choice missing credentials
returns `not_configured` naming every missing key. A false `supports` returns
`unsupported`. An unusable default falls through to the first usable entry.
`supports` receives the request, which can be undefined. For availability checks,
pass a `ProviderContext` as `probe` to run `isAvailable`, or pass a host probe
that accepts the registration and returns `Promise<ProviderResult<true>>`.
Credential fallback skips remote and paid entries unless `allowAutoRemote: true`.
Configure a remote or paid default only with the user's consent.

`invokeProvider` passes the loaded port and signal options to the callback.
It preserves returned results. A deliberate `ProviderRejection` must carry a
caller-safe message. Other unrecognized throws yield `unknown`. Cancellation
before dispatch is a refusal. After dispatch the outcome may be unknown, so
reconcile the operation before considering a retry. Hooks receive only
`contract`, `providerId`, `operation`, `durationMs` and `correlationId`. Use a
fixed operation name and an opaque trace id. `onStart` opens the span,
`onError` reports a non-ok result and `onEnd` closes every span.

### Resources

A concrete resource interface extends `ResourcePort<MountInput, UpdateInput>`.
Its contract re-exports `resourceMethods` and `resourcePort` from
`@jini-ai/core/provider-entry`. Pass `port: resourcePort` to the same entry
factory and registration validator. After selection, await the lazy load.
Mount returns the handle immediately. Send later failures to `onError` and
destroy the handle when the host releases the resource.

```ts
const renderer = await selected.value.provider.load({ signal });
const handle = renderer.mount(input, { onError });
try {
  await handle.update(next);
} finally {
  handle.destroy();
}
```

### Shared models and exports

Extend `DomainModel` from `@jini-ai/core/contracts/model` and pin the model's
`schemaVersion` separately from the entry version. `Doc` and `TableData` use
version 1. The optional `native` object carries JSON values keyed by adapter
namespace. Only the writing adapter may read its namespace, for example
`native.tiptap`. Core, shared tools and other adapters pass it through opaquely.
Keep capabilities on the entry so hosts can inspect them before load.

Every export operation returns `Promise<ProviderResult<ExportResult<Output>>>`.
Include `dropped: []` for lossless exports. Otherwise name each omitted feature
in `dropped` and show the list on the result card.

Reuse the host's `ObjectStore` or `BlobStorage` for bytes, the card contracts in
`core/contracts/cards` and `ToolResultContentBlock` for tool output. For tabular
output, `toTableData(value, { maxRows, maxCells, sourceRef })` in
`@jini-ai/core/contracts/table` accepts JSON values. It defaults to 1,000 rows
and 10,000 data cells including null padding. It escapes formula-like headers
and strings, keeps numeric negatives numeric, and marks clipped data as
`truncated`. Nested values become JSON strings.

```ts
// Adapter conformance test with a working test credential
import { test } from 'vitest';
import { assertSharedRender, runProviderEntryConformance } from '@jini-ai/core/provider-entry/testkit';

runProviderEntryConformance(test, {
  makeEntry: () => makeExample(testToken),
  sampleRequest: capability => ({ key: capability }),
});

// Use a fixture containing adapter data and check the actual rendered content.
test('renders without adapter data', () =>
  assertSharedRender(doc, async shared => (await renderText(shared)) === 'Hello'));
```

The registrar is a test function such as Vitest's `test`. Each case gets a
fresh definition and disposes it afterwards. The kit checks the canonical id,
shared loads, cancellation, exception handling and one positive request per
declared capability. The domain suite owns the meaning of each capability.

The module guard checks registry composition and imports from `adapters/` in
`tools/`. Remove matching rows from `scripts/module-contract-baseline.json`
as existing debt is cleared. The guard reports matching rows and rejects new
violations, stale entries and any increase against the trusted base commit,
including duplicate rows and same-size substitutions.
