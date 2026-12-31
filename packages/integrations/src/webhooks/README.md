# Webhooks

Agent tools over these services live in `tools/` (`@jini-ai/integrations/webhooks/tools`): the six-tool catalog, handlers, authored risk map and views take the host's repositories, origin registry, authorizer and delete-confirmation port; the host binds its own search vocabulary and dialog wording.

The approved subset is subscriptions, delivery, signing and their ports. There are no DB,
plugin, root-key custody or UI adapters. The host supplies HTTP, repositories, envelope store,
clock, IDs, URL policy and signer. Existing wire envelopes and retry scheduling are preserved.

```ts
const signer = createKeyringBackedSigner({ keyring, vocabulary: { timestampField, signatureField } });
await processDueDeliveries(
  { deps: { subscriptionRepo, deliveryRepo, envelopeStore, httpClient, signer, clock,
    headers: { signature: signatureHeaderName, deliveryId: deliveryHeaderName, eventId: eventHeaderName } } },
  { batchSize: 20, hooks, random },
);
```

`signPayload` requires `secret`, `rawBody`, `timestampSeconds` and `vocabulary` in one object.
`verifySignature` additionally requires `header`, `nowSeconds` and `toleranceSeconds`.
Wire field names and HTTP header names have no product defaults. Signers use the current
subscription secret generation, as the extracted implementation did; verification accepts
multiple signature values for externally supplied overlap headers. No new rotation behavior
is introduced. Sign the exact serialized body that is sent.

Delivery timestamps use the injected clock. Optional random controls equal-jitter backoff,
which starts at five minutes, doubles, and caps at six hours; default attempt limit is eight.
A throwing or vetoing hook fails closed before HTTP. Subscriptions are soft-disabled.
`createSubscription({ deps, input }, { createdByPluginId })` keeps optional attribution in
argument two. Target policy receives `{ url }`.

`WebhookDeliveryRepoPort.enqueue({ record }, { envelope })` must persist a unique
(workspace, subscription, event) delivery atomically. `claimPending` must claim atomically,
increment attempts, return snapshots and reclaim retry-eligible rows according to the host's
lease policy. The service's sequential duplicate check is retained for parity and is not a
concurrency guarantee. Durable adapters should co-persist the envelope; the separate envelope
save remains for adapters with separate storage. The envelope port keys by globally unique
delivery ID, retaining the original contract. List-based duplicate checks load all historical
rows for a subscription; a future optimized adapter/service API can replace that cost.

`RootKeyHandle`, `KeyringPort`, `SecretSealerPort` and `SealedSecret` live in `../secrets` (`@jini-ai/integrations/secrets`) and structurally map to
`@jini-ai/platform/secrets` from the concurrent secrets extraction. In particular, seal requires
AAD in argument one; open takes `{ sealed }` plus optional `{ aad }`. The signer uses only
`Pick<KeyringPort, "deriveSigningSecret">`. There is no platform import and no sealing adapter
in this subpath. HKDF salt, info derivation and algorithm remain in the host/keyring adapter.

Runtime/type/build/package verification is pending by owner directive.

Transport contract: core `HttpClientPort.send({ request }, { redirect? })` receives signed body
bytes inside `request`; webhooks use core `Clock.nowMs()` and `IdGenerator.newId()`.
Repository `markFailed({ workspaceId, id, error, responseStatus, nextStatus, nextAttemptAt },
{ deadAtIso })` keeps the optional terminal timestamp and stored records unchanged.
Webhook validation/not-found/veto errors take `{ message }` plus optional `{ options }`.

## Text notifications to any https link

`sendTextNotification` posts to Slack and Discord webhooks on its own. `allowAnyHttps` admits other
links, whose name can resolve to anything, so it needs a `fetch` that checks the address it connects
to. This one resolves the name once and refuses private addresses and redirects:

```ts
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch } from "@jini-ai/platform/http/guarded";

const client = createHttpClient({ ...createNodeGuardedHttpPorts({}), userAgent: "my-app", policy: {
  allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
  connectTimeoutMs: 10_000, maxResponseBytes: 1_000_000, maxDecompressedBytes: 1_000_000,
} });
const fetch = (input, { method, headers, body, signal }) =>
  guardedFetch({ client, url: String(input), timeoutMs: 10_000 }, { method, headers, body, signal, totalDeadlineMs: 10_000 });
await sendTextNotification({ url, text }, { fetch, allowAnyHttps: true });
```

## Wiring

`./webhooks/sql` adapters are bound by the host's storage composition with host-owned table names:
`new SqlWebhookDeliveryRepo({ kernel, tables }, {})` and
`new SqlWebhookSubscriptionRepo({ kernel, tables, assertVersionedWrite }, {})`. The subscription
repo does not import an optimistic-concurrency implementation; the host passes one
(normally `@jini-ai/core/optimistic-concurrency`'s `assertVersionedWrite`) through
`WebhookSubscriptionSqlRequired`, and the conditional `UPDATE … WHERE version = :expectedVersion`
stays in the adapter.

`./webhooks/site/repo.memory` holds the zero-infrastructure halves of the same ports
(`InMemoryWebhookSubscriptionRepo`, `InMemoryWebhookDeliveryRepo`) plus `InMemoryDeliveryEnvelopeStore`
(the `DeliveryEnvelopeStorePort` side-channel). Like the SQL adapter, the memory subscription repo
needs the versioned-write collaborator injected (`InMemoryWebhookSubscriptionRequired`); it never
imports one. Hosts use it for memory-mode composition and tests:

```ts
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import { InMemoryDeliveryEnvelopeStore, InMemoryWebhookDeliveryRepo, InMemoryWebhookSubscriptionRepo } from "@jini-ai/integrations/webhooks/site/repo.memory";

const webhookSubscriptionRepo = new InMemoryWebhookSubscriptionRepo({ assertVersionedWrite });
const webhookDeliveryRepo = new InMemoryWebhookDeliveryRepo();
const envelopeStore = new InMemoryDeliveryEnvelopeStore();
```

Nothing under `site/` imports a host module or an optimistic-concurrency implementation; port types
come from `../ports.ts`/`../types.ts` and `AssertVersionedWritePort` from `../sql`.

### Site delivery binding (`site/delivery.ts`)

`processDueDeliveries({ deps })` from `@jini-ai/integrations/webhooks/site/delivery` takes the host's
wire header names as `deps.headers` (`WebhookHeaderVocabulary` — wire values, passed through
byte-identical), its ISO clock as `deps.clock`, and its positional outbound HTTP client as
`deps.httpClient` (structural `send(request)`; redirect policy fixed by host composition). The host
binds all three in its delivery-worker composition.

## Receiving signed events

Bind an inbox and verifier to the same trusted source. Pass the original request bytes and
headers to `receiveIncomingEvents` before parsing JSON. For Standard Webhooks use
`standardWebhookVerifier({ secret })`. It checks the signature and five-minute timestamp
window before decoding the payload. Other providers can supply an `IncomingVerifier`.

The inbox owns the transaction and a unique key scoped to the source and provider event ID.
Its `insertOnce` returns false on duplicate delivery. Store the verified fact and body digest.
Acknowledge delivery after the transaction commits, including duplicates.

For each due row, call `applyIncomingEvent`. Supply a transaction that rolls back on error,
an apply callback, and an acknowledgement in the same transaction. The failure callback
persists the incremented attempt count and next due time or retains a dead letter. The default
is eight attempts with delays starting at 30 seconds and capped at one hour. Use one worker or
claim rows atomically. For domain-specific outcomes use `runIncomingTransaction` and
`incomingRetry` as the payments worker does.
