# @jini-ai/commerce

## 0.7.70

- Share signed event ingestion, transactional application and retry handling with payments. Add a Standard Webhooks verifier.

- Evaluate test subscription access against verified payments and timed plan entitlements.

- Use four decimal places for CLF and UYW amounts.

- Share incoming event recording and retry helpers through the core Node entry. Preserve the integrations webhook API and keep commerce independent of its adapters.

## 0.7.65

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

## 0.7.49

- The external checkout script now includes the helper that reads a refused request, so it shows the shop's own message and offers a new order when a saved order is unavailable.

- Read legacy and nested API refusals consistently and preserve incident references from either format.

## 0.7.48

- New entry `@jini-ai/commerce/host` with the catalog migration. `migrateCommerceCatalog` creates the catalog tables; the step keeps the id and ledger checksum databases already recorded, so they neither rerun nor refuse it.

- `@jini-ai/commerce/host` adds `createCommerceModule(host)`: the store as one mounted module, with its checkout runtime, payment webhook route, settlement worker, public catalog reader and `close()`. A store that was never enabled runs no store migration. `express` is needed by this entry as an optional peer.

- The commerce host module now mounts the shop with `registerStorefront(router, web)`: the order API, the return and cancel pages, the checkout script and the product pages. If a host's buyer page renderer fails, the buyer still sees their order on a plain page. The host passes `mountJsonRoute` (from `@jini-ai/http-kit`) and `productServing` (the page functions of `@jini-ai/cms/public-http/routes/site`) in `web`.

- `@jini-ai/commerce/host` carries the settlement worker a host module runs: one owner per database (a PostgreSQL session lock, or an owner lock file), passes traced and failures reported with the stage that was running. `commerceSettlementLockKey` returns the lock key, which is unchanged. The host binds the locks and table checks as `database` (`CommerceDatabasePort`), usually from `@jini-ai/db`. A process that finds the lock file held stands by and says so once, instead of reporting a failure.

- The commerce host module now registers its agent tools (`toolRegistrations({ authorize, askHuman })`) and reports the orders an operator must look at (`runtime.status().needsAttention`). `commerceToolContribution` declares their risk and approval metadata, and `describeResolutionApproval` builds the card a person approves before a payment outcome is recorded.

- `listQuarantine` pages: pass the last row returned as `after` with a `limit`. The host attention reader now pages past other sites' quarantine rows. A host with its own `LedgerTx` adapter must honour `after`, ordering by `createdAt` then `id`.

- Advertise the configured payment webhook prefix, with an optional public prefix for reverse proxies.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Surface actionable validation refusals without internal details.

- Document `kysely` as an opt-in peer for the catalog repository and SQL ledger entries.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- 7dd0dbb: `@jini-ai/commerce/tools` takes its tool-permission helpers from `@jini-ai/core` and no longer declares `@jini-ai/cms` as an optional peer.
- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [39cf677]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [1cf0306]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/ui@0.7.0
  - @jini-ai/db@0.7.0
  - @jini-ai/agentic@0.7.0

## 0.6.17

### Patch Changes

- Handle npm 12 pack JSON through the shared parser in packaging tests.

## 0.6.19

- Compose one-time orders with the payment kernel through a reserved-before-dispatch association,
  scoped price references and evidence-verified, idempotent paid projection. Hosts must migrate
  the two new catalog tables before opting in; the payments ledger schema is unchanged.
- Add the browser checkout client, cancel URL, validated intent line, ignored-webhook response,
  rejection replay, site/mode credential adapter and plugin-host lease guard. Retire commerce's
  second provider attachment path; LiPay remains test-only and refuses live mode.
- Integrate the `payments-stripe` provider artifact for hosted Checkout, retrieval and signed
  webhooks. Retain Open SaaS MIT attribution in both distributions. Lost responses remain unknown
  without redispatch and settle through operator resolution or late evidence.
- Add 16 cross-package E2E cases (P34–P35) for payment/fulfillment, redelivery, scope/mode fences,
  lease retirement, lost responses, bind crashes and concurrent checkout. Execution and coverage
  measurement are pending; no tests, builds or typechecks ran in this dispatch.

## 0.6.13

### Patch Changes

- 0728914: Engine guard clean-up (`pnpm guard` 106 -> 0): layer, subpath-isolation and module-state findings fixed by moving
  shared contracts to their owners instead of reaching across domains. Additive public API: `@jini-ai/core/filesystem`
  (guarded-reader contracts), `useFetchQueryScope` from `@jini-ai/ui` fetch-query (per-provider query scope),
  `@jini-ai/chat/react` re-exports of the accepted-input, run-state and agent-plugin chat-state helpers. The Claude
  filesystem probe cache in `@jini-ai/agent-runtime` is instance-owned. No behaviour change intended; host-facing
  breaks are listed in `owner-store-to-server` and `guard-host-ports`.
- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.1.2 — 2026-10-22

- 2026-10-22: Payments kernel: ledger and worker fixes, reconcile lost capture/void attempts, provider-plugin registration; BREAKING: legacy LiPay import (migration 0005) dropped.

## 0.1.1 — 2026-10-13

- Accept UI ^0.5.0 for the chart contract extraction.

## 0.1.0 — 2026-10-08

- First release: commerce domain moved from the first host into Jini (10d0ca36).
