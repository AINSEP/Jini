# `@jini-ai/db`

Database ports, connection helpers, ownership, Kysely kernels and migrations in one package.
This package absorbs the database code from `@jini-ai/infra`. Infra 0.4.0 keeps its old two
subpaths as deprecated re-export shims for one release; import db directly in new code.

| Subpath | What it holds | Needs at load |
| --- | --- | --- |
| `./core` | `DbOpsPort`, restore-point types and naming, `PGLITE_SOCKET_FILE`, `PG_PARSERS` | Nothing |
| `./sqlite` | Structural SQLite client/opener types, `openSqliteConnection`, `DEFAULT_PRAGMAS`, `SqliteDbOpsAdapter` and restore types | Nothing |
| `./pglite` | Owner process, owner lock, private socket paths, low-memory settings, `PgliteSocketServer`, `PgliteClass` | Nothing |
| `./postgres` | Structural pool/module types and `pgTypesFor` | Nothing |
| `./kernel` | `StorageKernel`, `buildKernel`, `TurnLock`, dialect helpers, schema introspection and type generation, `StorageOps`, errors, `postgresLockKey` | `kysely` |
| `./kernel/sqlite` | `sqliteKernel`, file/memory kernels, connection lookup/close, `sqliteOps`, synchronous ledger/column/text reads and quick checks | `kysely` |
| `./kernel/pglite` | `openPgliteKernel`, `PgKernel`, `PgliteDialect`, `pgliteOps`, served-data copy and restore types | `kysely` |
| `./kernel/postgres` | `openPostgresKernel`, `openPgliteSocketKernel`, `postgresOps` | `kysely` |
| `./migrate` | `runMigrations`, `assertValidSteps`, `hasLedger`, `sourceChecksum`, step/error types | `kysely` |
| `./transfer` | Snapshot sources, completeness, DDL, transactional psql COPY and the ORM-neutral schema catalog (`CatalogIntrospection` injected by the host) | Nothing |
| `./kernel/store-copy` | Scope-selected Postgres store copy over borrowed kernels | `kysely` |
| `./tools` | DB catalogs, portable read/restore-point/transfer handlers and injected ports | `@jini-ai/core` |

There is no `.` export. Each part loads only its own files and its explicitly shared dependencies.
The connection subpaths load no optional peer. Kernels need Kysely at load time, but all drivers
are injected when a connection is opened. Transfer and database tools have their own isolated subpaths.

`@jini-ai/db/kernel/sqlite` also exports synchronous operations for callers that must stay
inside a synchronous admission lock:

- `readSqliteMigrationLedger({ open, path, table })` opens an existing file read-only, returns
  validated `{ id, checksum }` rows ordered by `applied_at, id`, and always closes the handle.
- `sqliteHasColumn({ client, table, column })` probes a borrowed handle with bound names.
- `readSqliteTextColumn({ client, table, column })` quotes both identifiers and returns every
  text value, including duplicates and empty strings, with no ordering promise. Missing columns
  and non-text values refuse. The host filters empty references and owns closing the handle.
- `quickCheckSqlite({ open, path })` checks an existing file read-only and closes it.
  `quickCheckSqlite({ client }, { maxErrors: 1 })` checks a borrowed handle without closing it.
  Only one exact `ok` result succeeds; open/read failures throw redacted errors for the host's
  existing refusal policy to translate. `maxErrors`, when set, must be a positive 32-bit integer.

The structural `SqliteReadClient`, `SqliteReadonlyOpener`, `SqliteMigrationLedgerEntry`, and
`SqliteQuickCheckSource` types are exported from that same entry. No driver is imported.
`openSqliteConnection` at `@jini-ai/db/sqlite` applies the caller's pragma list in its supplied
order and closes the newly opened handle on any pragma failure before rethrowing that failure.

Each JavaScript subpath declares `types`, `import` and `default` export conditions.
The `default` condition points to the same ESM file as `import`, so loaders such as
the tsx CommonJS bootstrap can resolve the subpaths without an active `import` condition.

## Import and driver isolation

`@jini-ai/db/secrets-vault` provides the standalone vault's schema and SQL repository. Run its
`secretsVaultMigrations` with `runMigrations` from `@jini-ai/db/migrate` and a dedicated
host-selected ledger table before opening the repository. The initial step creates the table on
SQLite or Postgres and upgrades an existing standalone SQLite table with the legacy inline
provider allowlist. A legacy table with inbound foreign keys requires a host migration to preserve
its references. If a host view blocks the SQLite table rename, drop the dependent view before
retrying the migration and recreate it afterward. New or changed provider IDs follow
`VAULT_PROVIDER_ID_PATTERN`. They start with a
lowercase ASCII letter and contain up to 64 lowercase ASCII letters, digits, underscores, or
hyphens. Trailing and consecutive hyphens are rejected. Existing legacy IDs remain readable and
can be retained when updating a row.

`@jini-ai/db/settings` is the Kysely adapter (`SqlSettingsRepo`) for the settings repository port declared in
`@jini-ai/core/settings`. It takes the kernel and five host-owned table names; it owns no schema, no default table name and no
migration. Value writes are unconditional last-write-wins upserts and every revision append serializes on the
one install-wide `setting_revisions` lock.

`@jini-ai/db/gated-mutations` is the Kysely adapter (`SqlTokenStore`) for the confirmation-token store port declared in
`@jini-ai/core/gated-mutations`. It takes the kernel and one host-owned table name; redemption is single-use under a
per-token lock, and the plan binding is checked by the core service, not the store.

`@jini-ai/db/verified-origin` is the Kysely adapter (`SqlOriginSettingRepo`) for the verified-origin port declared in
`@jini-ai/core/contracts/server/verified-origin`, plus `registerConfiguredOrigin`, the insert-or-correct writer for an
operator-declared origin (origin columns only, under a per-workspace lock). It takes the kernel and one host-owned table name.

`@jini-ai/db/events` holds the Kysely adapters for the event ports declared in `@jini-ai/core/contracts/events`:
`SqlChangeSetRepo` (change sets, with the optional outbox event written in the same transaction), `SqlOutboxAdapter`
(claim as a lease under one install-wide lock) and `outboxEventValues`, the one definition of the stored outbox row.
They take the kernel and the host-owned table names; the outbox adapter also requires `claimLeaseMs`.

`kysely` is an optional peer (`^0.29.6`), imported as a value or type only under `src/kernel/`,
`src/migrate/`, `src/settings/`, `src/gated-mutations/`, `src/events/`, `src/verified-origin/` and `src/secrets-vault/`. `better-sqlite3`, `pg` and `@electric-sql/pglite` are also optional peers.
Production code never imports a driver at runtime. PGlite type imports are confined to
`src/pglite/` and `src/kernel/pglite/`; SQLite and Postgres use structural types.

`src/core` is closed under relative imports and imports no optional peers, including type-only
imports. `pnpm guard`'s R12 checks it. `import-isolation.test.ts` parses every production TypeScript
file and checks the remaining boundaries, including re-exports and dynamic imports, with forbidden
fixture strings as positive controls. `loads-without-driver.test.ts` copies the built package into
two isolated installs: one with Kysely and core, and one with core but no database peers. It checks actual behavior and
resolved module directories for each subpath, and proves kernel entries fail without Kysely.

The consumer opens with its own driver copy. This also avoids loading two SQLite libraries in one
process, which would share POSIX file locks.

```ts
import Database from 'better-sqlite3';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { openSqliteConnection, SqliteDbOpsAdapter } from '@jini-ai/db/sqlite';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import { openPostgresKernel } from '@jini-ai/db/kernel/postgres';
import { runMigrations } from '@jini-ai/db/migrate';

const connection = openSqliteConnection({
  filePath: 'app.db',
  open: (filePath, options) => new Database(filePath, options),
});
const local = sqliteKernel<MyDb>({ source: connection });
const embedded = openPgliteKernel<MyDb>({ PGlite }, { dataDir: './pgdata' });
const server = openPostgresKernel<MyDb>({ pg, connectionString: process.env.DATABASE_URL! });
await runMigrations(local, steps, { ledgerTable: 'app_migrations', appName: 'My app' });
const restore = new SqliteDbOpsAdapter({
  connection,
  filePath: 'app.db',
  readWatermark: () => readApplicationWatermark(local),
});
```

`MyDb`, `steps` and `readApplicationWatermark` above are supplied by the host. `openSqliteConnection`
now requires `open`; its returned type preserves the injected handle's additional methods. The
recovery hook runs before opening. A supplied `pragmas` array replaces the defaults. The defaults
are `journal_mode = WAL`, `foreign_keys = ON`, and `busy_timeout = 5000`. WAL is the observable
change from better-sqlite3's file-backed defaults.

`openNodeSqliteClient` refuses a statement run without one of its named or positional parameters,
as `better-sqlite3` does: it throws `SqliteMissingParameterError` (a `RangeError`), which names the
parameter and never a value. `node:sqlite` on its own would bind SQL `NULL`, and `openNodeSqlite`
(the plain handle) still does. Extra keys in the named object are ignored, as in `better-sqlite3`.

## Host wiring and names

A host composition root imports connections from `./sqlite`, owner lifecycle from
`./pglite`, kernel bindings from `./kernel/<backend>`, shared constants from `./core`, and migrations
from `./migrate`. It supplies its own DB interface, schemas, ordered migration steps, ledger name,
application name, owner lock filename, run directory name, driver modules and watermark reader.

- `runMigrations(kernel, steps, { ledgerTable, appName })`: the ledger name is required.
- `startPgliteOwner({ dataDir, PGlite, lockFileName, runDirName })`: both filesystem names belong to
  the consumer. The socket uses a private short Unix path rather than TCP.
- `pgliteOps({ kernel, PGlite, ledgerTable, ownerLockFileName }, { pgliteOwner })` and
  `postgresOps({ kernel, ledgerTable })`: compaction verifies the host's ledger.

`DbOpsPort` is the restore-point contract with an injected watermark reader. `StorageOps` is the
kernel copy/compaction contract. They remain distinct because their operations and inputs differ.

Owner-lock release handles are idempotent and bound to the acquired inode. Stale-lock reapers use
an empty `<lockFileName>.reaping-<inode>` directory to serialize removal of that inode. A process
interrupted during this short removal window can leave the guard behind; acquisition then fails
closed. After confirming that no owner or starter is running for the data directory, the operator
may remove that empty guard and retry. Ordinary owner crashes leave the pid lock, which is still
automatically taken over once its process is dead.

## Tests

```sh
pnpm --filter @jini-ai/db build
cd packages/db
npx tsc -p tsconfig.json --noEmit
npx vitest run
pnpm test:postgres
```

The default suite excludes `**/*.postgres.test.ts`. `test:postgres` runs the copied
real-Postgres suites (transactions/advisory locks, idle-pool reconnection, storage ops and transfer
ownership/rollback) plus the transfer child-before-parent and multi-source cases. They
fail, never skip, when Postgres is unavailable. They require `psql` and a server accepting database
creation. `PGHOST` defaults to `/tmp`, `PGUSER` to `os.userInfo().username`, and `PGPORT` and
`PGPASSWORD` follow libpq. Fixtures under `src/testing/` are neither built nor exported.
PGlite socket integration tests require permission to bind Unix sockets.

## Types across a linked install

The dev copy of Kysely is exactly `0.29.6`. Match that in linked consumers: Kysely classes carry
`#private` fields, so different versions are incompatible nominal types. SQLite and Postgres types
are structural. `PgliteClass` is `typeof PGlite`, so the peer and dev copies remain exactly `0.5.8`.

## License

Apache-2.0. `src/pglite/socket-server.ts` is derived from `@electric-sql/pglite-socket` 0.2.11
(Apache-2.0): see `LICENSE.pglite-socket` and `NOTICE.md`.

## Synchronous SQLite compatibility and inspection

`./sqlite` additionally exports structural `SqliteSyncClient`, `SqliteSyncStatement`,
`SqliteSyncTransaction`, `SqliteSyncOpener` and the old `SqliteDb` alias. These are separate from
the kernel's minimal `SqliteClient`; no driver type import or broader kernel requirements were added.
`inspectSqliteDatabase`/`verifySqliteIntegrity` receive borrowed handles and preserve the existing
file/table/integrity reports. Neither opens a connection. `./core` exports the generic `DbRow`,
`JsonObject`, `parseJsonOrUndef`, `row`, and `rows` helpers, without driver/Kysely dependencies.


## Transfer and assistant tools (j03)

`@jini-ai/db/transfer` imports without Kysely, a driver, or core. Supply an opener to
`openSqliteSnapshotSource({ bytes, open })`. A consumer owns its table layouts, order,
exclusion reasons and all four required `TransferNaming` fields (`defaultSchema`, `markerTable`,
`unvalidatedTable`, `schemaPrefix`). `planTransfer({ sources })` raises
`IncompleteTransferPlanError` for every source table lacking a copied layout or a nonblank
exclusion reason. No source table names or application schema names are library defaults.

`runCopy({ sources, target, naming, schema, marker, replaceExisting })` creates and loads every
table before adding indexes and validating CHECK/FK constraints. Caller order is retained,
including child-before-parent loads. Multiple physical snapshots share one destination
transaction. Copies retain the existing marker protocol; a consumer must supply its existing
marker name to keep re-copy ownership protection. A precomputed count may be supplied on each
source; its coverage is checked before SQL and its values are checked inside the transaction.
The psql adapter keeps credentials out of argv and clears inherited PG variables.

`@jini-ai/db/kernel/store-copy` uses Kysely and borrowed kernels. Supply
`{ source, target, scope: { schemas, ledgers } }`; ledgers are compared, never copied. No second
connection/kernel is opened by this entry.

`@jini-ai/db/tools` uses the regular `@jini-ai/core` dependency. Catalog types (`AgentToolDefinition`,
`AgentToolActorClassRule`, `AgentToolSideEffect`) are imported directly from core. It exports
DB tool catalogs plus `createDatabaseReadTools(ports)` and `createDatabaseTransferTools(ports)`.
The host injects authorization, input readers, introspection, repositories, clocks, catalogs,
snapshot capture, plan/destination storage, and surface protocol/builders. The host migration
plan/execute handlers and their gateway, lock and confirmation policy remain host composition.
The restore-guidance descriptor remains declared without a handler. Hosts retain their own
independent risk checks and error adapters around the returned registrations.

`DatabaseReadToolPorts.clock` uses `Clock` from `@jini-ai/core/primitives` and exposes
`nowMs()`. Restore-point timestamps use the canonical `nowIso({ clock })` helper.
`databaseFile<DB>({ kernel }: { kernel: StorageKernel<DB> }, _optional = {})` accepts a typed kernel without erasing
its database schema; SQLite file lookup and null results are unchanged.

Interactive transfer handlers follow core's two-object invocation contract:
`registration.handler(context, { emitSurface })`. Supply the emitter in the second argument
for destination forms and replacement confirmation; omitted channels still fail closed.
`TransferSurfacePorts.open` receives core's canonical `SurfaceEmitter`.

Transfer planning snapshots content and chat separately; they are not a cross-database atomic
snapshot. The exact captured bytes are held in a principal/workspace-bound, single-use plan
until expiration. No migration, driver installation, live cutover, or publishing occurs here.

Transfer descriptions use `defaultDbMessages`, replaceable as a whole through
`createDatabaseTransferTools(ports, { messages })`. The factory describes the actual
`ports.naming.defaultSchema` and `schemaPrefix`; persisted naming and schema/exclusion policy
remain required host inputs. `getDatabaseTransferAgentToolCatalog({}, { naming, messages })`
builds the same four definitions for catalog inspection; its display-only default is `app` /
`app_`.


## Wiring

### Site wording profile (`@jini-ai/db/tools`)

`SITE_DATABASE_MESSAGES` and `SITE_TRANSFER_MESSAGES` are a ready-made "this site" wording
profile for a host that serves one site. They change prose only: tool ids, permissions, side
effects and input schemas are identical to the neutral catalog. The profile carries no
specification ids; a host that cites its own documents spreads the profile and overrides those
fields. The host injects:

- `messages: SITE_DATABASE_MESSAGES` (or its spread override) into
  `getDatabaseAgentToolCatalog({}, { messages })`, `createDatabaseReadTools(ports, { messages })`
  and any other `DbMessages` consumer when it wants the site wording;
- `messages: SITE_TRANSFER_MESSAGES` plus its own persisted `TransferNaming` into
  `getDatabaseTransferAgentToolCatalog({}, { naming, messages })`,
  `createDatabaseTransferTools(ports, { messages })`, `countSourceRows` and `runCopy`;
- its own `applicationName` into `createPsqlPostgresTarget({ connectionString }, { applicationName })`
  (the default is `database-transfer`);
- one `new DatabaseTransferPlanStore()` per process as `plans`, so a planId minted by the plan
  tool is redeemable by the run tool.

Product names, schema names, marker tables and table-exclusion policy stay host inputs.

### Recovery agent-tool catalog (`@jini-ai/db/recovery/agent-tools`)

`createRecoveryAgentToolCatalog({ backupWorkflowGuidance, restorePointIdSource })` returns the seven
recovery tool definitions. Ids, permissions, side effects, the actor-class rule on
`backup_execute_restore` and every input schema are fixed by the engine. The host injects:

- `backupWorkflowGuidance`: the sentences inside `backup_get_capabilities` that name its own
  repository-backup tools and its portable export path / admin screen;
- `restorePointIdSource`: the read tool(s) that return a restore point id, named in the
  `restorePointId` field description of `backup_plan_restore` and `backup_execute_restore`.

Bind it once at the host's recovery registration site and reuse that one array everywhere.

### Recovery registration binding (`@jini-ai/db/recovery/tool-registrations`)

`bindRecoveryTools(required, optional = {})` reuses the recovery registration engine with
host-injected authorization, restore hooks, gateway functions, the shared operation lock,
confirmation transport, metadata, catalog, permissions and dialog copy. The host supplies no
server-framework object to the engine. Its returned builder and contributor retain their
existing calling conventions.

`RecoveryToolBindingDeps<TGatewayDeps>` is the structural dependency slice for that binding;
the host supplies its gateway dependency type without importing a composition-root deps bag
into the domain. `RecoveryToolDeps` remains the smaller contract for the lower-level handlers.

## Design decisions

- [Operational history is a bounded read surface](docs/decisions/DR-001-bounded-operational-timeline.md).
- [Unavailable restore mechanisms have no attestation override](docs/decisions/DR-002-restore-point-precondition.md).
- [Storage copying takes its schemas from the host](docs/decisions/DR-003-host-owned-schema-copy.md).

### Optional checked SQLite transactions and migration policies

`@jini-ai/db/sqlite` adds the following object-input APIs:

```ts
declare function createCheckedSqliteClient(
  required: { database: IntegerSource }, optional?: {}
): CheckedSqliteClient;
declare function withSqliteTransaction<T>(
  required: { client: CheckedSqliteClient; kernel: StorageKernel<unknown>; work: Work<T> },
  optional?: { rollbackOnFailedOutcome?: boolean }
): Promise<T>;
```

The host's `database` must support `statement.safeIntegers(true)`. The factory memoizes one
borrowed wrapper per handle; `sqliteKernel({ source: client })` supplies its matching kernel. Safe bigint
cells and write metadata become numbers; overflow throws `SqliteClientError` with code
`unsafe_integer`. Blobs and floats retain their values. Iteration decodes one row at a time.
The wrapper's `close()` does nothing. Mixing raw and checked kernel ownership is refused.
Connection-only imports still load no runtime Kysely dependency; sessions use the supplied kernel.

`work({ session })` receives `TransactionSession` with `query({ statement }, {})`,
`execute({ statement }, {})` and `transaction({ work }, {})`. Statements are Kysely
`RawBuilder`s. Nested work joins; only the root return value decides whether the optional
failed-Outcome policy rolls back. Omission or `false` commits resolved values, including
`{ ok: false }`; `true` rolls that result back and returns the identical object after successful
cleanup. Thrown errors roll back. Retained sessions, overlapping helpers and entry into existing
transactions are refused. Uncertain outcomes (a COMMIT that may have applied, or a transaction a
failed ROLLBACK left open) quarantine the shared wrapper; queued and future SQL fails. A failed
COMMIT followed by a successful ROLLBACK, or a stray ROLLBACK with nothing open, is not quarantined. Native control errors remain causes of typed `commit_failed` /
`rollback_failed` errors; combined failures use `AggregateError`. Other codes are `quarantined`,
`session_expired` and `transaction_busy`. The host retains responsibility for the native handle.
The exported error constructor is `new SqliteClientError({ code }, { cause })`; its second object
is optional.

`@jini-ai/db/migrate` exposes `runMigrations(kernel, steps, options)`, where
`options.ledgerTable` is required. It accepts these optional `MigrationOptions` fields:

```ts
interface MigrationExtensions {
  atomicity?: "step" | "batch";
  historyCheck?: "known" | "ordered-prefix";
  clock?: Clock; // @jini-ai/core/primitives, nowMs()
  legacyLedger?: LegacyLedgerMapping;
}
interface LegacyLedgerMapping {
  columns: { version: string; name: string; checksum: string; appliedAt: string };
  identities: Readonly<Record<string, { version: number; name: string }>>;
  timestamps?: "database-default" | "iso";
}
```

Batch mode requires a kernel-owned transaction and transactional DDL, refuses pending `prepare`
hooks, backs up outside the transaction and verifies history again under the ledger lock.
Ordered-prefix checks reject holes before pending work and repeat under that lock. ISO clocks
are sampled once per inserted row. Legacy mappings require complete, unique positive-safe-integer
versions ascending in step order and unique nonempty names; identifiers are quoted and history is read by numeric version.
Existing rows are never rewritten. Mapped timestamps use the database default unless `iso` is
explicit; supplying a clock with database-default timestamps is refused. The default runner
retains its standard ledger, known-ID checks and per-step commits.

### Host database prose

`defaultDbMessages` and `DbMessages` are exported from `@jini-ai/db/tools`.
The neutral defaults say “the source”; hosts may pass their existing wording explicitly.
`getDatabaseAgentToolCatalog({}, { messages })`, `createDatabaseReadTools(ports, { messages })`
and `createRestorePoint(required, { messages })` render catalog/cost/refusal copy.
`createDatabaseTransferTools(ports, { messages })` also forwards copy-preflight errors and
transfer refusal, unchecked-link and saved-destination messages. Existing transfer-only
message replacements remain supported; unspecified runtime fields retain neutral defaults.
`countSourceRows(required, { messages })` and `runCopy(required, { messages })` accept the
missing-source-table/column formatter subset. Messages never select a schema or rewrite SQL.
Persisted `TransferNaming` remains required with no fallback; its display-only catalog
examples still default to `app` / `app_`. Keep each host's existing wire names explicit.

`@jini-ai/db/owner-store` exports the independent owner schema and pinned migration history, plus its
read-only row queries (`countOwnerStoreRows`, `listOwnerEntryRows`, `listOwnerDestinations`). Decryption lives
in `@jini-ai/platform/secrets/legacy-owner`; the file wiring (`countLegacyOwnerStore`, `readLegacyOwnerStore`)
lives in `@jini-ai/server/owner-store`.

**Migration (breaking, next release):** replace
`import { openOwnerStore, OwnerStoreService, exportOwnerStore, restoreOwnerStore, OwnerStoreBackupError, OwnerStoreRecoveryError } from '@jini-ai/db/owner-store'`
with the same names from `'@jini-ai/server/owner-store'`, and add `@jini-ai/server` (same version as
`@jini-ai/db`) to the host's dependencies. `OWNER_STORE_LEDGER`, `ownerStoreMigrations`, `ownerStoreDdl`
and `ownerStoreMigration` stay here.

## Wiring (transfer: SQLite online backup)

`captureSqliteBackupBytes` (`@jini-ai/db/transfer`): the host passes its open, structural SQLite handle
(`backupTo`) and its own `tempDirPrefix` for the short-lived backup directory.

- `@jini-ai/db/pglite`: `copyPgliteSourceTo({ sourceDataDir, targetDataDir, ports })` owns the served-versus-stopped
  copy and owner-lock lifecycle of a PGlite data dir. The host supplies `runningOwner`, `copyServed`,
  `acquireOwnerLock` (mapping a refused lock to its own error), `openStopped` and `copyStopped`.

### Host-mounted SQLite reads

Use `createSqliteReadQuery` from `@jini-ai/db/sql-query` with a database file
and explicit grants such as `readable: [{ table: "entries", columns: ["id", "title"] }]`.
An empty grant list makes no tables readable. `list()` reports the effective
projection. Mount `createSqliteReadQueryTools` from `@jini-ai/db/tools/sql-query`
only for runs entitled to that projection and add
`SQLITE_READ_QUERY_CHAT_INSTRUCTIONS` to their chat instructions.

Queries run on a separate read-only SQLite connection. The SQLite authorizer
enforces access to declared columns on ordinary main-database tables. Stored
views, generated columns, virtual tables, schema tables and attachment are
excluded. Use CTE names distinct from stored view names. The SQL surface
supports a fixed set of built-in functions for scalar operations and aggregates.
Results contain column labels and row arrays, preserving duplicate labels.
Strings use the shared secret redactor, optionally with host-supplied
`exactSecrets`. Binary values are withheld and integers outside JavaScript's
safe range are returned as strings.

The defaults are 2 seconds, 100 rows and 128 KiB of UTF-8 JSON per result. Hosts
can override `timeoutMs`, `maxRows` and `maxBytes`. A result reports whether the
row or byte cap cut it short. The execution deadline starts when the isolated
process is ready. The host terminates that process when either the execution
deadline or the separate ten-second startup limit expires. The feature requires a runtime with
`node:sqlite`'s `DatabaseSync.setAuthorizer` (Node 24.10 or newer in the 24.x
line). Electron also needs the RunAsNode fuse and an unpacked child entry if
using ASAR packaging.

### Approved SQLite writes and restores

Mount `createSqliteWriteCommands` from `@jini-ai/db/sql-write` with a separate
`writable` table and column list, the host connection's `foreignKeys` setting,
and a private `snapshotDirectory`. Pass the readable projection separately for
columns referenced by predicates, expressions and triggers. Writable columns do
not implicitly grant reads. `UPDATE` checks each assigned column. `INSERT` and
`DELETE` require all columns of the target table because SQLite authorizes them
at table granularity. An empty writable list grants no changes.

Keep credentials, permissions, approvals, audit and migration records, and agent
settings out of the writable list. Supply `protectedTables` for host-specific
names in these classes. The library also reserves known control-table names,
recognized sensitive names, the `sqlite_` namespace, and its own `sql_query_`
namespace. Tables with generated columns or default `REPLACE` constraints are
excluded. Explicit `REPLACE` strategies and inserts that would update
`sqlite_sequence` are refused. SQLite's authorizer checks indirect writes too.

Bind `approval` to the existing `createApprovalProposalStore<SqliteChangeCard>`
and expose replies only through the authenticated owner dialog. Render the full
`sql`, effect counts, redacted samples, restoration guidance and expiry on the
write card. SQL can contain user-supplied literals, so keep the card payload in
the owner dialog. Tool receipts contain counts and the recovery snapshot ID.
Mount `createSqliteWriteTools` from `@jini-ai/db/tools/sql-write` on authorized
owner runs and add `SQLITE_WRITE_CHAT_INSTRUCTIONS` to their instructions.

The preview runs inside a transaction that rolls back before the card appears.
Counts include trigger and cascade operations. Approval expires after two
minutes by default and applies to one invocation. Execution takes a
`BEGIN IMMEDIATE` lock, verifies the database fingerprint, saves a verified
SQLite backup, reruns the SQL, and compares the exact effect before commit.
Plan for a fresh preview if the data or effect changed.

The isolated process defaults to five seconds, 100 changed rows including
indirect changes, and 128 MiB of database pages for fingerprinting. The host
can change `timeoutMs`, `maxRows`, `maxDatabaseBytes` and `approvalTimeoutMs`.
The connection waits at most 150 ms for SQLite locks. The runtime must also
provide `DatabaseSync.serialize` and the SQLite backup API. Snapshot retention
defaults to five copies and 512 MiB across copies, configurable through
`snapshotKeepCount` and `snapshotKeepBytes`.

Restore asks separately and warns that changes after the chosen snapshot will
be lost. To enable it, supply `withDatabaseQuiesced`. The hook must drain
operations, close all host connections to the file, prevent concurrent opens
and writers for the duration of the callback, and reopen in a `finally` block.
Use `createDatabaseQuiescence({ connections })` from `@jini-ai/db/sql-write`
with a `close()` and `reopen()` callback for every host connection or pool to
that file. Bind its `withDatabaseQuiesced` to the commands and run each unit
of host work through `runWithDatabase`, including code that opens a connection
lazily. Read the current handle inside the callback and await all its database
work before returning. Connections that closed are reopened after a failed
restore. If a close or reopen fails, repair the connections and create a new
coordinator before resuming host work.

Restore confirms the live database and selected snapshot still match what was
reviewed, takes a fresh backup of the live database, and uses the SQLite backup
API to apply the selected snapshot.
