# `@jini-ai/sidecar`

Process-runtime plumbing for an application that runs a long-lived helper process ("sidecar") next
to a shell or CLI. It answers the boring-but-load-bearing questions such a setup keeps asking: where
does this app's runtime directory live, what IPC socket path is safe on this platform, which TCP
port can I bind, how does the child validate the stamp its parent launched it with, and how does an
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

**IPC paths** — `normalizeIpcPath` and `isWindowsNamedPipePath` (Windows named pipes vs. Unix
domain sockets), plus `resolveAppIpcPath` for the app-scoped socket path.

**JSON IPC** — `createJsonIpcServer({ socketPath, handler }, { maxFrameBytes, idleTimeoutMs })` and
`requestJsonIpc({ socketPath, payload }, { timeoutMs })`: a newline-delimited JSON request/response
channel over a local socket, with a per-frame byte cap and an idle-connection timeout.

Pass `errors: { reporter, observability?, methodOf?, refusalCode: 'HANDLER_ERROR' }` (and optionally
`logger`) to `createJsonIpcServer` to report handler failures through your host's `ErrorReporter`: one
`ipc.handle` operation runs around the handler and success serialization, a failure becomes one
incident whose `ERR-` ID is both in the peer's words and in `requestId`, and a deliberate refusal
keeps `code: 'HANDLER_ERROR'` and adds its own code as `reason` (no ID). `requestJsonIpc` rejections
carry `reason` beside `code`. Without `errors`, the legacy reply (the connection trace ID as
`requestId`) and its one console write are unchanged.

**Port allocation** — `allocatePort({}, { host, label, port, reserved })`, which either honors a forced
port or finds a free dynamic one, returning `{ port, source: 'dynamic' | 'forced' }`.

**Launch and bootstrap** — `createSidecarLaunchEnv` (parent side: build the child's environment) and
`bootstrapSidecarRuntime({ stampInput, env, app, contract }, options)` (child side: validate the stamp against the expected
app via the injected contract and return a `SidecarRuntimeContext`). A stamp mismatch throws rather
than starting a sidecar that belongs to a different app.

**Local daemon registry** — a `dataDir`-scoped pointer file recording a running daemon's
URL/host/port/pid/start time, plus liveness checking: `resolveDaemonRegistryPath({ dataDir })`,
`writeDaemonRegistryRecord`, `readLiveDaemonRegistryRecord` (returns `null` when the recorded pid is
gone), `removeDaemonRegistryRecordIfCurrent`, `isProcessAlive`.

**JSON file helpers** — `readJsonFile`, `writeJsonFile`, `removeFile`, `removePointerIfCurrent`.

## Usage

```ts
import {
  allocatePort,
  createJsonIpcServer,
  requestJsonIpc,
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

const ipc = await createJsonIpcServer({
  socketPath: '/tmp/example/daemon.sock',
  handler: async ({ message }) => ({ echo: message }),
});
const reply = await requestJsonIpc<{ echo: unknown }>({ socketPath: '/tmp/example/daemon.sock', payload: { ping: true } });
await ipc.close();
```

The path resolvers each additionally take a `contract: SidecarContractDescriptor` describing your
app's env-var names and defaults — see `src/types.ts` for its shape before wiring those up.

## What's swappable

`SidecarContractDescriptor` is the seam, and it is why this package carries no product strings: your
app supplies its own env-var names, path defaults, and `normalizeStamp`/`normalizeApp`/
`normalizeNamespace` functions, and every path resolver plus `bootstrapSidecarRuntime` reads them
from there. `createJsonIpcServer` takes the message handler and its two safety bounds. Everything
else (socket framing, port probing, the registry record's field set and its pid-guarded removal) is
fixed concrete behavior with no injection point.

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
`npm run typecheck` also checks the development proof scripts through `scripts/tsconfig.json`.

## L1 package-contract evidence

[scripts/L1-PROOF.md](scripts/L1-PROOF.md) describes the targeted cloud red/green checks and the
portable installed-consumer gate. The gate probes copied package artifacts through their public
exports and records lifecycle fingerprints; packaged host/UI acceptance remains a separate check.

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
