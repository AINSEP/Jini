# Changelog

## 0.7.65

- `@jini-ai/core/primitives` exports `exponentialBackoffMs`, used by the retry delays in these packages. Delays are unchanged.

## 0.7.47

- Add `checkOutboxDue` and an optional `nextDueAt` store read, so a host can run one timer for several outbox queues. Polling is unchanged.

## 0.7.6

### Changes

- Restore real timers after outbox scheduler tests.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add processed-event guards and outbox trace-parent propagation with host-supplied delivery policy.
- Record listed failure codes and report each failed delivery once; use the database package in place of retired database shims.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/db@0.7.0

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.15

### Patch Changes

- Add an opt-in `FencedOutboxPort` and `processFencedOutbox`: a durable begin-dispatch fence, bounded authorization and fence calls, expired never-dispatched leases returned to pending, expired dispatches held as `uncertain` for host reconciliation, and retries only on a confirmed no-effect result. Add an opt-in `FencedEnqueuePort` (`enqueueWithReceipt({ intent }, { transaction })`: inserted/existing/request-digest-mismatch receipts under `(scope, idempotencyKey)`, joining a caller-owned transaction), `outboxRequestDigest`, an `InMemoryFencedOutbox` reference adapter and `fencedOutboxConformance` cases for host adapters. Add an independent fixed-interval serial pump sharing the existing drainer lifecycle. Existing outbox APIs, defaults and immediate/full-batch drainer scheduling remain unchanged.

## 0.5.4 — 2026-10-22

- 2026-10-22: Outbox: optional per-event retry-policy resolver.

## 0.5.3 — 2026-10-14

- The `@jini-ai/db` optional peer is published as `^0.3.4` instead of a `workspace:` range (3fcc85e2).
- `./db/core` now resolves to `dist/db/driver`, which binds the `@jini-ai/db/core` helpers by identity and re-exports the same names and types; the neutral `src/db/core` declares only `RestorePointNamingPort` (64eafe35). No change for importers.

## 0.5.2 — 2026-10-13

- `@jini-ai/db` is now an optional peer: only `./db/core` and `./db/sqlite` re-export it; `./events/outbox` needs `@jini-ai/core` only. Hosts using the db entries list `@jini-ai/db` themselves.

## 0.5.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.5.0).

## 0.5.0 — 2026-10-02

### BREAKING

- Legacy compatibility ports converge into core; the deprecated facade stays publishable for one release.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Adopt shared kernel contracts and preserve the module rationale in neutral documentation.
- BREAKING: replace package-local clock contracts with core Clock.nowMs().

- Add an events barrel for generic leased outbox delivery, bounded draining and enqueue-only
  views, with host-owned storage. The `./events/outbox` manifest merge is pending.
- Add integration contracts for the deprecated database shim and event subpath, and retain
  the outbox's reliability rationale separately from storage implementation details.
