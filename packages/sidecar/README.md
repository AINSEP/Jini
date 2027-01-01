# `@jini-ai/sidecar`

Process-runtime plumbing for an application that runs a long-lived helper process ("sidecar") next
to a shell or CLI. It answers the boring-but-load-bearing questions such a setup keeps asking: where
does this app's runtime directory live, where is the app-scoped IPC endpoint, which TCP
port can I bind, and how does an
unrelated process later find the daemon that is already running. Nothing here starts an HTTP server
or knows what your sidecar actually does — it is the filesystem/IPC/port layer underneath that.

## Install

```sh
npm install @jini-ai/sidecar
```

No peer dependencies. Its dependencies are `@jini-ai/core` and `@jini-ai/platform` (installed automatically); everything
else it uses is a Node built-in.

## What you get

**Path resolution** — a namespace/project-scoped layout resolved from a caller-supplied
`SidecarContractDescriptor` (its env-var names, defaults, and normalizers) rather than from
hardcoded product constants: `resolveNamespace`, `resolveNamespaceRoot`, `resolveRuntimeRoot`,
`resolveRuntimeNamespaceRoot`, `resolveSourceRuntimeRoot`, `resolveProjectRoot`,
`resolveProjectTmpRoot`, `resolveSidecarBase`, `resolveAppRuntimeDir`, `resolveAppRuntimePath`,
`resolveLogsDir`, `resolveLogFilePath`, `resolveManifestPath`, `resolvePointerPath`.

**IPC paths** — `resolveAppIpcPath` computes the app-scoped socket or named-pipe path.

**Port allocation** — `allocatePort({}, { host, label, port, reserved })`, which either honors a forced
port or finds a free dynamic one, returning `{ port, source: 'dynamic' | 'forced' }`.

**Local daemon registry** — a `dataDir`-scoped pointer file recording a running daemon's
URL/host/port/pid/start time, plus liveness checking: `resolveDaemonRegistryPath({ dataDir })`,
`writeDaemonRegistryRecord`, `readLiveDaemonRegistryRecord` (returns `null` when the recorded pid is
gone), `removeDaemonRegistryRecordIfCurrent`, `isProcessAlive`.

**JSON file helpers** — `readJsonFile`, `writeJsonFile`, `removeFile`.

## Usage

Install `@jini-ai/platform` alongside the sidecar package to use its atomic JSON writer.

```ts
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import {
  allocatePort,
  resolveDaemonRegistryPath,
  readLiveDaemonRegistryRecord,
  writeDaemonRegistryRecord,
  type LocalDaemonRegistryRecord,
} from '@jini-ai/sidecar';

const { port } = await allocatePort({}, { host: '127.0.0.1', label: 'daemon' });

const registryPath = resolveDaemonRegistryPath({ dataDir: process.cwd() });
const record: LocalDaemonRegistryRecord = {
  url: `http://127.0.0.1:${port}`,
  host: '127.0.0.1',
  port,
  pid: process.pid,
  startedAt: new Date().toISOString(),
};
await writeDaemonRegistryRecord({ registryPath, record, writer: { writeJson: writeJsonFileAtomicAsync } });

// Any other process, later — `null` when nothing is actually running.
const live = await readLiveDaemonRegistryRecord({ registryPath });

```

The path resolvers each additionally take a `contract: SidecarContractDescriptor` describing your
app's env-var names and defaults — see `src/types.ts` for its shape before wiring those up.

## What's swappable

`SidecarContractDescriptor` is the seam, and it is why this package carries no product strings: your
app supplies its own env-var names, path defaults, and `normalizeStamp`/`normalizeApp`/
`normalizeNamespace` functions, and path resolvers read them from there. Hosts inject the
atomic JSON writer. Port probing and the registry record's field set and race-safe removal
remain concrete behavior.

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

## Graceful shutdown when the parent exits

Use the child-side watcher with the daemon's existing shutdown function.

```ts
import { watchParentDeath } from '@jini-ai/sidecar';

const disposeParentWatch = watchParentDeath({
  // Pass process.stdin only if the launcher gave this child a dedicated lifetime pipe.
  stdin: process.stdin,
  onParentDeath: () => {
    void shutdown().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
  },
});
```

The watcher reads the current parent PID by default. Pass the direct parent's original PID
as `parentPid` if the launcher supplies it, so a reparent that happened before initialization
is detectable. On macOS, Linux and Windows it checks every `intervalMs` milliseconds (default
3000). A changed PPID or an `ESRCH` from a signal-zero probe confirms loss of the parent.
On Windows the PPID can remain unchanged after exit. Permission errors are inconclusive.
PID reuse can hide a death from a PID-only probe, so a dedicated stdin pipe provides an
independent signal.

Keep the parent's write end open for its lifetime. Closing it intentionally also triggers
shutdown. The watcher resumes the supplied stream to receive EOF, so omit `stdin` for
interactive input, inherited input or a pipe used for application data. The callback runs
at most once and can run during setup if the parent is already gone or the stream has ended.
Call `disposeParentWatch()` during ordinary shutdown to cancel the timer and detach from
the pipe. The polling timer alone allows an idle process to exit.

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
