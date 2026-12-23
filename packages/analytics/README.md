# `@jini-ai/analytics`

Standalone visitor analytics for marketing applications. Apache-2.0; ESM; no CMS dependency.
The Node entry exports ingestion/normalization, event-prop validation, daily salts, hash ports,
storage contracts and a process-local buffer sink. Core owns its shared ID/time/JSON contracts.

Hosts supply configuration, storage, workspace scope, privacy bounds, host resolution and the
HKDF salt context. `ingestHit({ input, deps }, { hooks, hash })` normalizes before accepting a
record; `normalizeIngestContext({ input, dailySalt }, { hash })` uses coarse request signals and the injected hash adapter.
`deriveDailySalt({ rootKeySeed, workspaceId, utcDate, saltContext })` keeps the host's explicit
salt/info prefix so the derivation bytes do not change during migration. Never persist a daily
salt beside analytics data. `LocalBufferSink` is process-local and advertises no durability.

`@jini-ai/analytics/product` is the browser-safe product event/identity port. Its guards reuse the
same platform-neutral privacy validator as visitor ingestion. For consent backed by mutable async
settings, pass `withProductAnalyticsGuards({ inner, consent }, { consentRevision: ({ userId }) => revision })`.
The revision callback must synchronously read the current settings revision and change on every
consent update (including revoke/regrant), before outstanding consent reads can settle. The guard
checks it immediately before capture or identify. A denial or failed consent read also invalidates
pending approvals for that user. Without a revision callback an async (promised) consent answer is
always dropped (fail closed: an in-flight approval could not see a revoke), and the wrapper warns once
on the console; synchronous consent needs no revision. Global telemetry settings may use a single
global revision.

For events that must not identify anyone, such as onboarding steps, wrap the provider with
`createAnonymousProductAnalytics({ inner, enabled: () => settings.analyticsOn })`. It needs no user
or device id, files every event under one shared subject, drops `identify`, and sends nothing while
`enabled` answers false. The host sets that switch's default. The provider still sees the sender's
network address.

This capability is independent of CMS content: any marketing, website or other application may
supply the ports. The move from the former platform analytics entry preserves behavior and tests.

Hosts migrating a positional sink/hook ABI can convert it at their boundary: package sinks accept
`{ hit }` / `{ hits }`, `list({}, { limit })`, and hooks receive `{ hit }`. Pass hooks as the second
`ingestHit` argument. The memory sink copies initial hits and returned arrays, defaults recent
reads to 50 rows and caps them at 500; it never promises restart durability.

## Wiring

`@jini-ai/analytics/product` `projectDeclaredProductEvent({ event, installationId, catalog })` needs the host's
event catalog (built once with `freezeProductEventCatalog({ catalog })`) and its installation id; event-specific
rewrites (for example route-to-screen projection) stay in the host before it calls the projector.
