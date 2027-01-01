## 0.7.70

- Filter timing and observability reads by architecture and literal computer model prefix. Hosts can supply both filters to the observability page. Include launch details on crashes. Support strict oldest-first retention and recording every database query as opt-in settings. Carry trace parents over worker and child messages, including isolated SQLite reads. Explain comparison failures in plain language. Keep a separate local failure record in the default SQLite server preset and in installed Electron apps with full tracing off.

- Allow scheduled SQLite writes to read an active human approval for the schedule and database. A change to the SQL requires fresh approval.

## 0.7.65

- Provide a host helper that drains database operations, closes live connections for SQLite snapshot restore, and reopens them before admitting new work.

## 0.7.62

- A writable `openSqliteFileKernel` connection now runs at `synchronous = FULL`, so the last commits to a WAL database survive power loss.

## 0.7.58

- SQLite databases that Jini opens now run at `synchronous = FULL`, so the last commits survive a power cut or an OS crash (better-sqlite3 runs WAL at NORMAL). It costs about 0.3 ms per commit on a laptop SSD. The local daemon stores the level as an app setting, `GET`/`PUT /api/settings/sqlite-durability`, and `createSqliteDurabilityRegistrations` gives the agent the same switch.

## 0.7.51

- Let queries and transactions submitted before closing finish before destroying the Postgres connection pool.

- Use the taxonomy permission outcome for merge planning, await Postgres pool shutdown, and describe cancelled MCP requests in plain language.

- Share disk space checks between database backups, snapshots, and media writes. Recognize filesystem quota and SQLite storage exhaustion without exposing driver messages.

- `openNodeSqliteClient` now refuses a statement run with too few values, as `better-sqlite3` does, instead of writing SQL NULL. It throws `SqliteMissingParameterError` (a `RangeError`, code `NODE_SQLITE_MISSING_PARAMETER`), which names the missing parameter and never a value. Pass `null` where NULL is meant. Extra keys in the named object are now ignored, as `better-sqlite3` does, instead of throwing.

## 0.7.49

- The restore screen shows the restore point's time in the viewer's time zone and describes what it counts in plain words.

- Allow stopped database copies to preserve existing foreign-key violations and identify which verification check failed.

## 0.7.48

- Tag new pagination cursors for the list that issued them and reject cursors tagged for another list. Existing untagged cursors can still resume pagination during an upgrade.

- - `openAppTrace({ appName, dataDir, development })` opens a host's own SQLite trace file: on in
    development, off otherwise unless `enabled`, `metadata` capture outside development, database
    queries over 50 ms recorded one by one. It never throws.
  - Request spans carry `db.query_count` and `db.query_time_ms`.
  - `openDefaultLocalTrace` accepts `recordDbQueries`.
  - The SQLite kernel treats the disabled observability port as none, so it adds no timing work.

- `openNodeSqliteClient` (`@jini-ai/db/kernel/sqlite`) is a `node:sqlite` client with better-sqlite3 behaviour: column metadata, raw and plucked rows, `Buffer` blobs, `SQLITE_*` error codes, `serialize`, `function` and open options. `openNodeSqlite` now honours `readonly` and `fileMustExist` instead of ignoring them.

- Saving a publish key again for another host it serves now updates the saved key instead of adding a second one, and a shared key seen through a read-only view no longer reports a failure after it has saved. Importing a site whose title ends in a period or space works. Switching deployment tabs asks before dropping an unsaved Dockerfile draft. The database copy card names each left-out reason with its own row count and shows the time zone. A form delivery whose shared connection is no longer permitted now says authorization is required and is not retried.

- `sqliteKernel`, `openSqliteFileKernel`, `openMemorySqliteKernel` and the chat history store accept optional `observability` and `tables`: each statement, `BEGIN` and `COMMIT` is timed and labelled with its operation and table, never SQL text or values. A later call can turn timing on for a kernel that already exists; a second, different port for the same connection throws. Without the option nothing is wrapped.

- Record SQLite streaming queries when consumption ends, including early return and driver failure.

## 0.7.47

- `recoverIncompleteDataModuleMigrations` no longer restores a snapshot over the database. A whole-file restore erased everything written after an interrupted table change. Each unfinished journal entry is now settled from the migration ledger, and each returned entry has `action` (`kept`, `rolled-back` or `deferred`) and `reason`; log them. `deferred` means the database stayed locked: the open carries on and a later one settles the entry. Recovery is safe to run while another process is mid-change. Hosts: `restoreSnapshots` is deprecated, optional and never called, so the store is no longer closed by recovery. Remove any reopen that assumed it was. `restoreSqliteSnapshots` remains for a restore a person asks for. A failed journal write during a rollback is now reported beside the original DDL error and no longer replaces it.

- Add `StorageFullError` (507, `INSUFFICIENT_STORAGE`, free and needed MB) and `assertFreeDiskSpace` in `@jini-ai/platform/fs`. `DatabaseDiskSpaceError` now extends it; its name, code, status and message are unchanged. `StorageFullError` also takes an optional `cause`, and `freeBytes` may be omitted when unknown; the message then leaves it out.

## 0.7.44

- A transaction started on an open Node SQLite handle while another is active now runs as a savepoint instead of failing.

- Add a lazy builtin SQLite overload to `openSqliteConnection` while preserving host-injected handles.
- Publish an authored example for running a prepared database transfer.

## 0.7.6

### Changes

- Simplify recovery-journal schema column mapping and fix test hooks to return void.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, the extraction from the CMS host into Jini and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add an exclusive idle turn for single-connection kernels, typed mutation actors, and reusable database operation exports.
- Keep the original feature-connection error while closing both kernel logs, and refuse restore confirmation without a token.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Minor Changes

- 2364f89: Expose the driver-neutral plugin data-module engine through the Node entry `@jini-ai/db/data-modules`, preserving persisted names and host-supplied provenance.

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0

## 0.6.19

- Redact PostgreSQL idle-pool failure diagnostics without changing pool recovery.

### Patch Changes

- Preserve the clear missing-directory error, including its path, when SQLite backup space checks fail with ENOENT. Other filesystem errors propagate unchanged.

## 0.6.17

### Patch Changes

- Keep the newest five database backups and restore points.
- Check free space before database copies and report insufficient capacity with DatabaseDiskSpaceError.
- Accept a directory option in captureRestorePoint.

## 0.6.15

### Minor Changes

- BREAKING (`@jini-ai/server/owner-store`): the owner store is now a read-only legacy reader. Shared keys are project
  references in the host, so nothing writes, migrates, grants, syncs or revokes an owner store any more. Removed:
  `openOwnerStore`, `OwnerStoreService`, `exportOwnerStore`, `restoreOwnerStore`, `OwnerRevocationPendingError`,
  `OwnerUnreconciledError`, `OWNER_REVOCATION_AUTO_ATTEMPTS` and their types. Added: `countLegacyOwnerStore`
  (entry/grant counts, no key), `readLegacyOwnerStore` (decrypted entries plus recorded destinations, opened with
  SQLite's read-only mode and never migrated) and `readLegacyOwnerBackup` (authenticates and validates a v1 or v2
  backup exactly as restore did, without writing). `OwnerStoreRecoveryError`, `OwnerStoreBackupError`,
  `OWNER_WORKSPACE_ID` and `ownerContext` stay. `@jini-ai/db/owner-store` drops the unpublished
  `0001_owner_revocations` step (`ownerRevocationsDdl`, `ownerRevocationsMigration`); `0000_owner_store` stays.

  Migration: hosts that opened an owner store import its entries into their own store through the reader.

## 0.6.13

### Patch Changes

- 9138c3b: Leased SQLite transactions release their lease before the next queued kernel transaction takes its turn, so it no longer fails with `transaction_busy`. Checked clients quarantine only uncertain outcomes: a failed COMMIT followed by a successful ROLLBACK, or a stray ROLLBACK with nothing open, leaves the handle usable.
- aa8de3d: Add opt-in checked SQLite clients and leased transaction sessions, plus batch migration atomicity,
  ordered-prefix history checks, injected clocks and explicit legacy ledger mappings. Existing raw
  clients, transaction signatures and default per-step migration behavior are unchanged.
- 03dec0a: Preserve credential hint metadata across owner-store backup restores and reject database/key path aliases on Windows and macOS.
- 506196f: BREAKING (host import path): the owner-store composition moved from `@jini-ai/db/owner-store` to the new
  `@jini-ai/server/owner-store` entry, so `@jini-ai/db` no longer reaches `@jini-ai/platform` or its own
  sibling domains (guard L1 / SI-domain). Moved: `openOwnerStore`, `OwnerStoreRecoveryError`, `OwnerStoreService`,
  `OWNER_WORKSPACE_ID`, `ownerContext`, `exportOwnerStore`, `restoreOwnerStore`, `OwnerStoreBackupError` and the
  `OpenOwnerStore*` / `OwnerStoreDatabase` / `OwnerGrant` / `OwnerPutInput` / `OwnerSyncTarget` types. Behaviour is
  unchanged. `@jini-ai/db/owner-store` keeps `OWNER_STORE_LEDGER`, `ownerStoreMigrations`, `ownerStoreDdl` and
  `ownerStoreMigration`.

  Migration: import those names from `@jini-ai/server/owner-store` and add `@jini-ai/server` (same version as
  `@jini-ai/db`) to the host's dependencies; that entry uses the optional `@jini-ai/db`, `@jini-ai/platform`
  and `kysely` peers. `OwnerStoreService` additionally accepts an optional `repo`; existing kernel-only
  constructions still work.

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- db: new `@jini-ai/db/owner-store` entry — owner-only SQLite vault with grants, copy-to-site sync and passphrase-sealed backup (uses the optional `better-sqlite3` peer or an injected opener).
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

## 0.3.6 — 2026-10-22

- 2026-10-22: Security queue fixes, testing helper reads os.userInfo() only when PGUSER is unset, complexity refactors, coverage.

## 0.3.5 — 2026-10-16

- Store copy lets the host exclude retained restore tables from the catalog, emptiness check and copy (b0b13de4); copy only builds indexes for tables it created (d748cf67).

## 0.3.4 — 2026-10-13

- Vault SQL repo imports `@jini-ai/platform/secrets/credential-sets/contracts`; requires @jini-ai/platform >=0.5.6 (credential-sets/contracts); publish platform first.
- `@jini-ai/platform` is now an optional peer: only `./secrets-vault` loads it. Hosts using the vault list platform themselves.

## 0.3.3 — 2026-10-12

- Vault `findDefault` restates the default group in the normalized expressions and binds `is_default` as a dialect literal, so a host's partial default index is matched (SQLite and Postgres). Raw-column filters stay; results are unchanged.

## 0.3.1 — 2026-10-08

- Host clean-up release: code the first host moved into Jini, plus the Jini clean-up (see the commit log).

## 0.3.0 — 2026-10-05

### BREAKING

- `createRestorePoint` takes a required `kind` (the host passes `getCapabilities().restorePoint.kind`, the same source as `costClass`) and returns it as-is. It always returned `"file-snapshot"` before, so a Postgres host's logical dump was returned and persisted as a file snapshot. `backup_create_restore_point` passes it.
- `getTimeline` refuses a non-integer or non-positive `limit` instead of passing it to the query.

### Fixed

- `database_query_timeline` reads `limit` through core's `readToolLimit` (default 50, cap 200): `0` or a non-integer is a model-facing input error and an over-cap value is capped, instead of a redacted plain `Error`. Needs `@jini-ai/core` ^0.4.1.
- `database_transfer_run` hands the exchange's deadline to `TransferSurfacePorts.confirmation` (new optional third argument `{ expiresAtMs }`) when the exchange reports one through the new optional `SurfaceExchange.expiresAtMs()`, so a host's confirmation card can count down and close on time.
- SQLite JSON equality (`jsonScalarEquals`) checks `json_type` first, so `true`/`false` never equal `1`/`0`.
- Internal `@jini-ai/core` dependency is a caret range (`workspace:^`) instead of an exact pin.

## 0.2.0 — 2026-10-02

### BREAKING

- Driver-only storage entries and native runtime licenses remain explicit; extraction ledgers are archived outside distributable packages.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

- BREAKING: Import AgentToolDefinition, AgentToolSideEffect and AgentToolActorClassRule from core; db no longer declares or exports duplicate catalog types.
- Transfer descriptions derive from host naming and replaceable `defaultDbMessages`; the display catalog defaults to neutral `app` / `app_` names. Persisted naming is unchanged.

### Also shipped in 0.2.0 (published 2026-10-03; was listed under Unreleased)

#### BREAKING

- `DatabaseReadToolPorts.clock` now takes core `Clock.nowMs()`; restore-point timestamps use `nowIso({ clock })` at the existing sampling point.

#### Fixed

- Add a `default` condition to every JavaScript subpath, pointing to its existing ESM entry, so tsx CommonJS bootstraps can resolve the package without `ERR_PACKAGE_PATH_NOT_EXPORTED`.

- `databaseFile<DB>` accepts `StorageKernel<DB>` so hosts can pass typed kernels without casting or erasing their schema. Query and null behavior are unchanged.

- Align transfer handlers with core's second-argument `ToolExecutionOptions.emitSurface` and canonical `SurfaceEmitter`; preserve fail-closed confirmation behavior. Forward resolved catalog messages and adapt native SQLite snapshot fixtures with explicit raw-row result types.
- Move the canonical `defaultDbMessages` definition to a driver-free core module and export `DbMessages` through the existing tools entry. Extend optional host copy to the 16 remaining consumer-facing prose sites, including read-tool registration and copy preflight.
- Neutral runtime defaults now refer to the source; hosts can supply their exact prior wording. Tool IDs, permissions, refusal/cost gates, persisted naming, SQL bytes and schema vectors are unchanged.

## Unreleased — C2 generic additions

- Remove specification identifiers from timeline and restore-point errors and restore-point tool descriptions; limits, refusal behavior and error classes stay unchanged.
- Moved generic SQLite inspection and synchronous structural contracts into `./sqlite`.
- Moved unchanged tolerant JSON and row helpers into `./core`; kernel types remain unchanged.
