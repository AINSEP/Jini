

Server installs `@jini-ai/chat` for legacy SQLite import.
Hosts opt into the legacy path and supply the database driver as before.
# @jini-ai/server

Host composition requires the external host's SQLite opener for durable storage:

```ts
import Database from 'better-sqlite3';
import { runAnthropicToolTurn, runAzureToolTurn, runGoogleToolTurn, runOllamaToolTurn, runOpenAiToolTurn, validateBaseUrl } from '@jini-ai/agent-runtime';
import { createLocalNodeDaemon } from '@jini-ai/server';
const daemon = await createLocalNodeDaemon({
  dataDir, packs: [], open: (file, options) => new Database(file, options),
  toolTurns: { anthropic: runAnthropicToolTurn, openai: runOpenAiToolTurn, azure: runAzureToolTurn, google: runGoogleToolTurn, ollama: runOllamaToolTurn },
  baseUrlGuard: { validate: validateBaseUrl },
});
```

The preset ships no provider tool-turn or base-URL-guard implementation: `toolTurns` and
`baseUrlGuard` are required on `createLocalNodeDaemon`, and a `composeJiniKernel` that activates
`modelProxy` or `research` must supply `featureOptions.modelProxy` / `featureOptions.research`.

Configured memory, media, routines and web research start by default when the host grants their
capabilities. A host can set an individual feature to `false` in `features` to leave it off.

`composeJiniKernel` requires an explicit `security` choice: `{ mode: 'host' }` for host-owned
security, `jini-local` for local bearer/origin middleware, or `sidecar-strict` for mandatory
bearer validation before body parsing. Omitted and unknown modes fail before resources open.

For `composeJiniKernel`, use `storage: { kind: 'sqlite', dataDir, open }`; memory composition
uses `{ kind: 'memory' }` and needs no SQLite driver. All acquired event/journal/feature handles
belong to the kernel base, so independently disabling daemonDb/toolCatalog keeps health's
connection intact. Failed boot closes acquired handles; shutdown is idempotent.

`./storage` exports backend configuration resolution only, retaining the existing environment
names. It never selects or opens a driver.
`./store/projects/sqlite` retains project CRUD and legacy run/awaiting-input projections over a
borrowed handle. No content/chat file is moved or host migration ledger applied.

Install `@jini-ai/chat` only to use `@jini-ai/server/storage/legacy/sqlite` for legacy
SQLite storage. Neither the default server entry nor `./storage` requires Chat.

No permanent package imports the compatibility shim. SQLite is an optional peer supplied by the
host; the server has no driver hard dependency or autoload behavior.

## Design decisions

- [Boot failure closes every resource already acquired](docs/decisions/DR-001-partial-boot-rollback.md).

Built-in daemon routes import `@jini-ai/daemon/http`. Middleware order is preserved:
probe routes first; in sidecar-strict mode bearer auth precedes JSON parsing, then the origin
guard; in jini-local mode JSON parsing precedes bearer auth and the origin guard. API packs,
the after-API hook and status packs follow. Hosts compose read-only attenuation innermost
around the bare executor to intercept nested recovery dispatches.

Backend config and project CRUD/status remain owned by `@jini-ai/server/{storage,store/projects/sqlite}`. Hosts own connection acquisition and schema bootstrap.

## Composition contracts

Built-in and caller packs use `definePack({ name, deps, services }, { tools, http, dispose })`.
Contribution callbacks receive an object (`{ app, services }` for HTTP, `{ services }` for tools
and disposal). Kernel composition forwards these hooks through the current core lifecycle helpers.

`agentExecutor` accepts the optional settings from `createAgentExecutor`'s second argument;
the kernel supplies its lifecycle, journal and retry classifier. Event-log cleanup passes `{}` to
the daemon's close port in both failed boot and normal shutdown.

For Codex, the SQLite-backed server defaults to `codex-state` inside the host's `dataDir`.
Set `agentExecutor.codexSessionStoreDir` to override the entire store path or to supply a
store to a memory-backed kernel. The default binding passed to `bindAgentRuntime` already
uses that store. Without either a persistent data directory or an override, staged Codex
runs are scratch-only and cannot publish or accept resume references.

The package TypeScript configuration includes source tests and fixtures. Published files continue
to exclude test output. The packed memory-boot fixture is local to this package so compiling server
does not pull another package's test sources outside server's source root.

## Legacy owner store (read-only)

`@jini-ai/server/owner-store` reads an old owner store so a host can import its entries. Nothing writes,
migrates or syncs an owner store any more. `countLegacyOwnerStore` counts entries and grants without the
key; `readLegacyOwnerStore` decrypts entries and lists recorded destinations, opening the file with SQLite's
read-only mode. This entry is only the file wiring: the SQL reads live in `@jini-ai/db/owner-store`, and the
passphrase-backup decoder (`readLegacyOwnerBackup`), `OwnerStoreRecoveryError`, `ownerContext` and the legacy
keyring and authorization policy live in `@jini-ai/platform/secrets/legacy-owner`. The database path, key path
and SQLite opener remain host supplied. This entry requires the `@jini-ai/db` and `@jini-ai/platform` packages.

```ts
import { countLegacyOwnerStore, readLegacyOwnerStore } from '@jini-ai/server/owner-store';
// ports: LegacyOwnerStorePorts — the host binds openKernel, the @jini-ai/db/owner-store reads,
// createVaultRepo, ownerWorkspaceId and the platform legacy-owner vault/entry readers.
const { entries } = await countLegacyOwnerStore({ filePath, open, ports });
if (entries > 0) await readLegacyOwnerStore({ filePath, keyFilePath, open, ports }, { metaParsers });
```

**Migration (breaking):** `OwnerStoreBackupError`, `OwnerStoreRecoveryError`, `readLegacyOwnerBackup`, `ownerContext`,
`OWNER_WORKSPACE_ID` and `LegacyOwnerSnapshot` moved to `@jini-ai/platform/secrets/legacy-owner`; the shared
`LegacyOwnerStoreDestination`/`LegacyOwnerStoreSnapshot` contract lives in `@jini-ai/core/contracts/site/legacy-owner-store`.
The old entry type is gone: use `VaultArchiveEntry` from `@jini-ai/platform/secrets/credential-sets`.

## Wiring

`createJiniKernelBase` / `composeJiniKernel` take the agent-executor ports through
`agentExecutor.runtime` (spawn, processes, fileLock, writer, commandShell). Omitted, the preset builds it
from the required `osPorts` (`KernelOsPorts`: spawn, processes, fileLock, writer, a `commandShell`
builder the kernel calls with the resolved host env, and the `clock` that stamps sqlite event-log
entries — the host binds them with `@jini-ai/node-adapters`' builders (`nodeSpawnPort`,
`nodeCommandShell`) over `@jini-ai/platform`'s functions and `createSystemClock()`).
`createLocalNodeDaemon` takes the same `osPorts` and writes its discovery record with
`osPorts.writer`; the server imports no `@jini-ai/platform/fs`, `/process`, `/system` or
`@jini-ai/node-adapters` implementation. The server does not install `@jini-ai/node-adapters` for
you: add it to your own dependencies to build these ports.

## Wiring (shutdown)

`@jini-ai/server/shutdown` (`closeStoreOnShutdown`, `closeWithinBound`, `stopServingWithinGrace`) and
`@jini-ai/server/shutdown/boot-work` (`awaitBootWorkWithinBound`): the host injects its store (any
`{ storage: { kind }, close() }`), its daemon stop (`onShutdown`), and optionally `bootWork`/`stopServing`/`stopOnEnd`.
`@jini-ai/server/shutdown/idle-park` (`createIdlePark`): the host injects its run ledger probe, background-work probe,
watch count, graceful `stop` and the `exitCode` it carries; its HTTP adapter calls `admit()` per request and owns the refusal copy.

### Terminal queue retention

The local daemon preset accepts `queueRetention: { stores, days, scheduledDryRun }`.
Bind disposable outbox scopes, webhook deliveries, async operations, and notification stores
only after their migrations have run. Each binding exposes `purgeTerminal({ before, dryRun })`.
For a workspace-scoped webhook store, bind the workspace in the host adapter. Use
`createSqlFencedOutboxRetention` for a dedicated disposable outbox table and scope. Keep
commerce, audit and evidence tables out of these bindings.

The preset starts the retention runner once the listener is up and drains active cleanup
before disposing the stores. The default is 60 days and scheduled passes only measure.
After choosing a replay window, set `scheduledDryRun: false` to delete eligible rows.
Purged delivery rows no longer provide replay deduplication. Unread notifications and
unsettled deliveries remain available.
