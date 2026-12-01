# DR-001: Outbox retries are bounded and worker-owned

Status: existing reliability rationale retained. The opt-in contracts described below were retired by w2-120 (2026-12-01).

## Context

Immediately requeueing a permanently failing event lets the worker spin at its full batch rate forever. Incrementing an attempt counter is insufficient if no component uses it to stop retries. A crashed claimer also needs recovery, while a still-running timed-out delivery must not immediately acquire a second execution.

## Decision

The worker owns retry-versus-terminal policy and adapters persist the supplied outcome. Apply capped exponential backoff with equal jitter: half the exponential step plus a random fraction of the remaining half. Seal exhausted rows as failed, outside future claims. Use claim leases for recovery after a dead worker. An overrun records its failure promptly but defers eligibility through the lease window because the underlying handler cannot be cancelled. Cap each drain and keep background scheduling separate from request handling.

## Consequences and current limits

Jitter avoids zero-delay retry storms. Delivery is at least once; consumers must be idempotent. Adapters with claim tokens can fence late outcomes; adapters without tokens retain a late-write race. Lease recovery alone does not cancel an old handler or guarantee exactly once. Host adapters supply durable storage, scheduler, logger and randomness. The worker keeps its own policy rather than importing a feature-domain implementation across the dependency boundary.

## Defect prevented

A poison event spinning forever, a crashed worker leaving rows processing permanently, concurrent drains overlapping an uncancellable overrun, or storage adapters disagreeing about terminal state.

## Source and enforcement

The [worker JSDoc](../../src/events/outbox/worker.ts), [drainer JSDoc](../../src/events/outbox/drainer.ts) and [enqueue-only JSDoc](../../src/events/outbox/enqueue-only.ts) record the inherited fixes and their limitations. Historical identifiers remain outside the engine. This record concerns the outbox source entry; it does not broaden the older database shim guarantees.

## Historical: opt-in fenced delivery and independent pump (2026-10-25)

Retired after both repository trees confirmed no running consumers. See the
[w2-120 cut log](../../../../development/cut-log/w2-120.md) for the removed contracts and tests.
The legacy worker's retry, lease, timeout and optional claim-token protections remain active.

`FencedOutboxPort` and `processFencedOutbox` add a separate, explicitly selected contract without
changing the legacy port, statuses or retry semantics above. Host adapters atomically enforce
scope, row identity, claim token, state and expiry. Authorization precedes a durable begin-dispatch
marker; expiry is checked again after awaiting that marker. Expired leased rows never passed that
marker and return to pending; expired dispatching rows become uncertain, never automatically pending. Only a confirmed no-effect transport outcome may use the
existing bounded retry policy. Throws, invalid outcomes and timeouts require host reconciliation;
late success cannot automatically release uncertainty. Acknowledgement failure retains the durable
fence, since the storage operation may have committed before throwing. Unavailable storage cannot
guarantee an immediate literal uncertain write.

Enqueueing is a separate opt-in `FencedEnqueuePort<E, Tx>`, so `processFencedOutbox` and existing
`FencedOutboxPort` adapters are unaffected. Receipt uniqueness is `(scope, idempotencyKey)`; a replay
compares the request digest (sha-256 of canonical JSON, `outboxRequestDigest`) and a mismatch
conflicts without touching the original row. A supplied transaction is the caller's exact live
session, shared with its intent writes; enqueue never opens, commits or retries one, and closed
sessions are rejected. An earlier draft declared these types with no adapter or tests and was
removed; they return with `InMemoryFencedOutbox` as the reference adapter and
`fencedOutboxConformance` as the contract cases hosts run against their own adapters. A key enqueued
in an open transaction stays reserved: a concurrent writer must wait or be rejected, never insert a
second row, and a conformance case races two open transactions on one key. The reference adapter
rejects (it cannot block); if any joined write's commit throws, it rolls back every joined write.
Storage/schema owners stay with the host. This addition leaves CMS's
separate co-persistence decision in place.

`createSerialPump` reuses the drainer's private scheduling lifecycle with an inert construction,
positive fixed interval before every complete callback, and terminal shutdown awaiting that whole
callback. It ignores batch counts. The existing drainer retains its initial-zero/full-batch timing
and bounded-drain shutdown. Neither orchestration API creates a scheduler, transport or database.
