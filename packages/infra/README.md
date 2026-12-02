# `@jini-ai/infra`

The event outbox owner, published as `@jini-ai/infra/events/outbox`. It needs only the regular
`@jini-ai/core` dependency.

The `@jini-ai/infra/db/core` and `@jini-ai/infra/db/sqlite` compatibility shims were removed (RT-2,
owner retire order of 2026-11-22). Import their names from the owner: `@jini-ai/db/core`
(`DbOpsPort`, `restorePointFilename`, `sanitizeForFilename`, the restore-point types) and
`@jini-ai/db/sqlite` (`openSqliteConnection`, `DEFAULT_PRAGMAS`, `SqliteDbOpsAdapter`); the SQLite
option types are in `@jini-ai/core/contracts/storage`. See `packages/db/README.md`.

## Design decisions

- [Worker-owned bounded outbox retries](docs/decisions/DR-001-bounded-outbox-retries.md).

## Kernel contracts

The outbox entry owns generic delivery, retries, enqueue-only views and drain scheduling. Its source
uses core `Clock` (`nowMs()`) and `Pick<Logger, 'error'>`; structured errors go in logging's second
argument. Reliability rationale stays in symbol JSDoc. The existing six-attempt policy,
claim leases, timeouts, envelope identity and host-owned storage remain unchanged.

```ts
import { createNodeOutboxScheduler, processOutbox } from '@jini-ai/infra/events/outbox';

await processOutbox({ outbox, bus, clock, logger, random: Math.random,
  scheduler: createNodeOutboxScheduler({}) });
```

The host's outbox and bus receive `{ event }` objects. Claims receive `{ batchSize, nowIso,
claimLeaseMs }`; storage remains host-owned. Start the drainer only after the delivering process
subscribes its real handlers. Importing the entry or creating a scheduler starts no background work.

## Domain-event adapters

- `@jini-ai/infra/events/memory-bus`: `InMemoryEventBus` and `InMemoryOutbox`, zero-infrastructure
  implementations of `EventBusPort` / `OutboxPort` from `@jini-ai/core/contracts/events` (development
  wiring and tests). The outbox claims with the default claim lease unless `claimLeaseMs` is passed.
- `@jini-ai/infra/events/domain-outbox`: translation between the domain `OutboxPort` and the worker
  port (`toJiniOutbox`, `toCmsOutbox`, `outboxWorkerArgs`), the enqueue-only view
  (`toEnqueueOnlyDomainOutbox`), `processDomainOutbox` and `computeDomainOutboxBackoffMs`.

## Wiring

The host injects its per-event retry table as `processDomainOutbox(..., { retryPolicyForEvent })` on
every drain (inline and background), and gives a non-delivering process `toEnqueueOnlyDomainOutbox`.
`processDomainOutbox` and `outboxWorkerArgs` take the host's `scheduler` and `logger` as required
fields beside `outbox`, `bus` and `clock`; this package builds neither a timer nor a console sink.
A host can pass `createNodeOutboxScheduler({})` (from `@jini-ai/infra/events/outbox`) and a logger
whose `error` writes its own lines.
