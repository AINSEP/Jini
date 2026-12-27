# `@jini-ai/infra`

Hosts compose the event outbox (`@jini-ai/infra/events/outbox`) and subject erasure
(`@jini-ai/infra/subject-erasure`) over their own ports. Those entries load only the regular
`@jini-ai/core` dependency. The optional SQL entry uses the database kernel with a host-injected driver.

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

### Durable fenced outbox

Use `@jini-ai/infra/events/outbox/sql` with an existing SQLite or Postgres kernel. Compose
`createSqlFencedOutboxMigration({ table, executeDdl, sourceChecksum })` into the host's migration
history, passing the two helpers from `@jini-ai/db/migrate`. Append
`createSqlFencedOutboxUncertaintyMigration({ table, executeDdl, sourceChecksum })` after it and
apply both before creating the store. For an existing history choose the step IDs at integration
time with each migration's second argument. Keep the IDs, table name and ledger stable across boots.

```ts
import { randomUUID } from 'node:crypto';
import { withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { outboxRequestDigest } from '@jini-ai/infra/events/outbox';
import { createSqlFencedOutbox, withSqlFencedOutboxTransaction } from '@jini-ai/infra/events/outbox/sql';

const outbox = createSqlFencedOutbox<typeof event>({
  kernel, table, createId: randomUUID,
  runOwnedTransaction: work => withOwnedKernelTransaction({ kernel, work }),
});
await withSqlFencedOutboxTransaction({ kernel, work: async (transaction) => {
  await saveHostIntent({ kernel, event });
  const receipt = await outbox.enqueueWithReceipt({ intent: {
    scope, idempotencyKey, event, requestDigest: outboxRequestDigest({ request: { event } }),
  } }, { transaction });
  if (receipt.status === 'conflict') throw new Error('The idempotency key already names another request');
} });
```

Pass JSON-serializable events and canonical ISO times. The digest must cover the whole event and
any other request fields that define its effect. Run the worker outside the enqueue transaction.
It still checks authority before each attempt, and the dispatcher gets the stable idempotency key.

- `reconcileFencedOutbox` reads back uncertain rows without sending. Return a `kind` of `delivered` or
  `confirmed-no-effect` with an `evidenceId`, or return `unknown` to leave the row untouched.
  A missing receipt alone is not proof of no effect if the original attempt could still apply.
  For periodic scans call `reconcileFencedOutboxPage` and pass its `nextAfterId` as `afterId` on
  the next pass for that scope, even if the page resolved nothing. Omit it after the scan ends.
- A pre-dispatch lease can be completed as `pending` with a future `nextAttemptAt`. Use `cancel` or
  `cancelWhere` to stop pending work and move in-flight work to uncertainty. Read-back cannot
  requeue cancelled work.
  The worker's authority decision can return `{ kind: 'defer', nextAttemptAt }` for a halt without
  spending a send attempt. Boolean decisions still authorize or deny.
- Only set `idempotent: true` when the dispatcher sends the stable key to a destination that
  deduplicates it. Unknown outcomes then use existing retry policy until the cap and remain
  uncertain if they cannot be retried. The worker's `onTransition` observes accepted claims,
  dispatch markers and completions. It is best effort, not a transactional ledger.
  A retry's no-effect result does not clear the earliest unresolved send. Read-back sees its
  `unresolvedAttempt` and must establish an outcome for the original send before releasing it.

## Notifications

Browser code can import notification types and `notificationSeverities` from
`@jini-ai/infra/notifications/types`. Use `@jini-ai/infra/notifications` for the
SQLite store, migrations and delivery service.

### Notification migrations

Use `createNotificationMigrations({ executeDdl, sourceChecksum })` from
`@jini-ai/infra/notifications` for new inboxes and for ledgers ending in
`0004_retry_attempts`. For SQLite databases with the earlier unledgered inbox or the
notification history ending in `0004_legacy_deliveries`, pass `{ history: 'legacy' }`
as the second argument. Keep the host's original ledger table name and use the same
history setting on subsequent boots. The legacy option also accepts a partial ledger
with the original inbox checksum.

Run the legacy steps before starting notification workers. The migration copies missing
deliveries from `notifications_outbox` into the fenced outbox, preserving IDs, schedule,
status, leases and retry counts. It keeps the legacy rows and any newer state already in
the fenced table.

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

## Subject erasure

`createSubjectErasure({ participants, repo, withSubjectLane, clock })` coordinates an ordered list
of host-defined steps. The host authorizes `request` and `status`, resolves a canonical opaque
`SubjectRef` (`{ scope, id }`), and issues an opaque request ID that contains no subject data.
Treat `resume` and the repository scan as internal worker operations. A different scope or subject
cannot read or advance the same request. An intake replay keeps the original ordered step IDs and
versions; the same ID cannot be rebound to a different subject.

- **Intake and ledger.** Implement `ErasureRepo` with a host-owned table and migration
  (`@jini-ai/db/kernel` and `@jini-ai/db/migrate` are available). Commit the row, the processing
  block and any needed queued-job cancellation in one transaction. Use a unique request ID, match
  the full scoped locator for reads and writes, and compare the revision on checkpoint. Advance one
  revision and store the receipt in the same write when the last step is done. The event outbox is
  not this ledger.
- **Workers and replay.** Hold the injected lane for the scoped subject from the worker's read
  through its checkpoint. The lane must cover all workers, not just one coordinator instance.
  Do not hold a DB transaction open during participant I/O. Each call runs at most one step. A
  missing or changed next step reports `blocked`; restore its exact version or drain old requests
  before deploying a version change. A participant returns `pending` until it can verify completion.
  Reuse the supplied key or verify by read-back after a lost checkpoint. Port failures reject the
  call without claiming completion. Hosts should disclose only safe error codes or summaries.
- **Scheduling.** Scan unfinished requests at startup and use the existing `createSerialPump` from
  `@jini-ai/infra/events/outbox` for periodic scans. Its first callback waits for the interval,
  so run the startup scan explicitly. Use bounded pages across authorized scopes and advance
  the cursor even past pending or blocked requests, then wrap, so they cannot starve later requests.
- **Receipt and block.** A receipt attests only to the registered steps and contains only the request
  ID, completion time in epoch milliseconds, and completed step IDs. Keep the block effective
  through retries and against writes that could recreate data. Restore handling and retention
  remain host policy; a receipt does not attest to backup erasure.

### Store operations a host can wire

| Store | Existing entry points | Host responsibility |
|---|---|---|
| Identity | `KernelUserPurge.purgeUser` in `@jini-ai/user-management/identity/sql/kernel-user-purge` | Purges scoped identity rows and the principal vault, not attributed content. Order it after steps that still need identity or vault entries. The admin delete-user route does not authorize self-service. |
| Chat | Scoped `ChatStore.list` or `pageConversations` and `delete`, via `@jini-ai/chat/store/sqlite`, `/store/postgres` or `/store/pglite` | Bind the subject's owner scope, stop writes and active work first, and verify the required conversations are absent. |
| OAuth | `inspectSharedOAuthDisconnect` and `disconnectSharedOAuth` in `@jini-ai/integrations/api-connections/shared-oauth-disconnect`, and `createVaultOAuthTokenStore` in `@jini-ai/integrations/api-connections` | Resolve only subject-owned connections. Supply the issuing provider's revoke hook. Keep required revocation pending and its credential in the owning vault until confirmed. The low-level `revokeOAuthToken` in `packages/oauth/src/revocation.ts` is internal, not a public subject lookup or revocation entry. |
| Media | `trashMedia` in `@jini-ai/cms/media` and the reference-checked `purgeMedia` in `@jini-ai/cms/media/site/purge-media` | Prove ownership independently of uploader attribution. Respect live references. Purge journals and tombstones, while `runBlobGcUnlinkPass` removes bytes separately. Verify unlink separately if the registered step promises it. |
