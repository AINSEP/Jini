## Unreleased

- **Action needed** for hosts that match checkout message text. Use status and code. Typed validation and not-found refusals keep caller-safe text without an incident. Invalid `unitAmount` uses fixed field copy. Review `CommerceUnavailableError` messages before deployment because buyers see them with the code and any available error reference.

# @jini-ai/commerce

## Unreleased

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
