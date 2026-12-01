# `@jini-ai/sidecar`

Process ports, IPC-path validation, JSON state and local daemon discovery for hosts
that run a long-lived helper process. Hosts own application startup and message handling.

## Install

```sh
npm install @jini-ai/sidecar
```

No peer dependencies. Its dependencies are `@jini-ai/core` and `@jini-ai/platform` (installed automatically); everything
else it uses is a Node built-in.

## What you get

**IPC paths** — `normalizeIpcPath` and `isWindowsNamedPipePath` validate Windows
named pipes and absolute Unix domain socket paths.

**Port allocation** — `allocatePort({}, { host, label, port, reserved })`, which either honors a forced
port or finds a free dynamic one, returning `{ port, source: 'dynamic' | 'forced' }`.

**Local daemon registry** — a `dataDir`-scoped pointer file recording a running daemon's
URL/host/port/pid/start time, plus liveness checking: `resolveDaemonRegistryPath({ dataDir })`,
`writeDaemonRegistryRecord`, `readLiveDaemonRegistryRecord` (returns `null` when the recorded pid is
gone), `removeDaemonRegistryRecordIfCurrent`, `isProcessAlive`.

**JSON file helpers** — `readJsonFile`, `writeJsonFile`, `removeFile`, `removePointerIfCurrent`.

## Usage

```ts
import {
  allocatePort,
  resolveDaemonRegistryPath,
  readLiveDaemonRegistryRecord,
  writeDaemonRegistryRecord,
  type LocalDaemonRegistryRecord,
} from '@jini-ai/sidecar';

const { port } = await allocatePort({}, { host: '127.0.0.1', label: 'daemon' });

const registryPath = resolveDaemonRegistryPath({ dataDir: '/var/lib/example' });
const record: LocalDaemonRegistryRecord = {
  url: `http://127.0.0.1:${port}`,
  host: '127.0.0.1',
  port,
  pid: process.pid,
  startedAt: new Date().toISOString(),
};
await writeDaemonRegistryRecord({ registryPath, record });

// Any other process, later — `null` when nothing is actually running.
const live = await readLiveDaemonRegistryRecord({ registryPath });

```

## What's swappable

The generic supervisor receives process, clock, scheduler, registry and reporting ports.
Hosts supply application-specific paths and environment maps to the Node adapters.
Port probing and the daemon registry record retain their concrete validation and cleanup rules.

## Runtime

`jini.runtime: "node"` — uses `node:net`, `node:fs`, `node:os`, and `process`.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

## Argument convention and runtime subpaths

See [API.md](https://github.com/AINSEP/Jini/blob/main/packages/sidecar/API.md) for supervisor ports and the required/optional object convention. `./respawn-policy` and `./supervisor` are universal; `./supervisor/node` and the root entry use Node.

## Kernel contracts

Runtime JSON state writes delegate to `@jini-ai/platform/fs`'s async atomic writer.
`writeJsonFile({ filePath, payload })` keeps pretty JSON and its trailing newline. Existing
permissions survive replacement; new files keep the usual umask-filtered create mode.
The writer exclusively creates its sibling temp, syncs file bytes before rename, syncs the
parent directory afterward, and propagates failures (including a sync failure after replacement).

## Isolated supervisor Node defaults

`@jini-ai/sidecar/supervisor` exports only the generic process-port supervisor
and its types. `createNodeDaemonProcessAdapter`, `createSupervisorRegistry`,
`createNodeSupervisorScheduler` and the adapter types are exported exclusively
from `@jini-ai/sidecar/supervisor/node`. They are no longer re-exported from the
root or generic entry. Generic supervisor construction still requires the same
process, clock, scheduler and reporting ports and starts no work on import.

## Development typechecking

The package TypeScript configuration includes production source and `src/**/__tests__`.
`npx tsc -p tsconfig.json --noEmit`, run from this package directory, checks both without running tests.

## Wiring

`@jini-ai/sidecar/daemon-origin` resolves the agent daemon's origin (`JINI_AGENT_DAEMON_URL`, then
`JINI_AGENT_DAEMON_PORT`, else a self-allocated free loopback port). The host owns the one production
resolver, calls `ensure()` before it serves, and layers any delegated-connection URL override on top.

`startOwnParentWatchdog` (root entry) self-terminates a server whose parent dies without signalling it.
The host injects the live process ports plus `envNames` (its disable and dev-supervisor-pid variable
names) and a `report` port; Jini owns no env name and no log wording. `report` receives structured
`ParentWatchdogEvent`s (`disabled`, `parent-gone-at-boot`, `invalid-supervisor-pid`,
`supervisor-gone`, `parent-reparented`); the host formats each line and picks its severity.

`@jini-ai/sidecar/daemon-park-recovery` replays a request at most once, and only after an explicit
503 park refusal. The host injects its wire `headers` (`parked`/`pid` names), `ensureReady` (its
supervisor's readiness wait), `onParked` (its parking note) and `send`; Jini owns no header name.

`@jini-ai/sidecar/daemon-connection` holds the current and previous delegated daemon endpoint, each
as one `{ url, token }` record so a probe of an old run keeps the credential that belongs to its
endpoint. `createDaemonConnectionRegistry<Connection>()` returns an instance (no module state); the
host builds the one production instance in its composition, owns the inherited-IPC registration that
calls `set`, and layers any fallback credential lookup on top of `current()`.
