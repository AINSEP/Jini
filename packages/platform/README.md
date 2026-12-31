# `@jini-ai/platform`

Generic OS/platform primitives: process exec and lifecycle, filesystem containment, HTTP
readiness polling, toolchain discovery, and public URL and DNS guards.
This is the Node-only substrate a daemon host needs to spawn and supervise child processes, wait
for a port to come up, resolve a user's installed toolchains, manage terminal (PTY) sessions, and
validate outbound URLs — all without depending on `@jini-ai/daemon` or any product code. Ported mostly
verbatim from Open Design's own `packages/platform` plus several generic daemon-support files
that were split out of OD's monolithic daemon (see the archived provenance ledger for the full per-file trail).

## Install

```sh
npm install @jini-ai/platform
```

Interactive terminal sessions (`createTerminalService`)
need a `PtySpawn` implementation supplied by the caller — this package defines the `PtyProcess`/
`PtySpawn` port only, it does not depend on `node-pty` itself, so bring your own adapter (or use
`@jini-ai/daemon`'s, which wires a real `node-pty` behind the same port).

## What you get

- **Process lifecycle** — `spawnBackgroundProcess`, `spawnLoggedProcess`, `stopProcesses`,
  `waitForProcessExit`, `isProcessAlive`, `listProcessSnapshots`, process-stamp encode/match
  helpers (`createProcessStampArgs`, `readProcessStamp`, `matchesProcessStamp`).
- **Command construction** — `createCommandInvocation`
  (cross-platform `.bat`/`.cmd` shim quoting).
- **Shell execution** — `execFileBuffered`, `execCommandViaLoginShell` (re-enters the login shell
  so profile-only `PATH` entries are visible).
- **Filesystem** — `pathContains`, `atomicCopyFile`, `removePathBestEffort`, `readLogTail`.
- **HTTP readiness** — `waitForHttpOk`.
- **Response byte limits** — `ResponseLimitExceededError` from `@jini-ai/platform/fetch-with-timeout` carries `limitBytes` and extends `RangeError` for guarded response-text overflow.
- **Deadline signals** — `createDeadlineSignal({ waitMs }, { signal, startedAt, now, wait })` from `@jini-ai/platform/fetch-with-timeout` returns `{ signal, dispose }`. It subtracts elapsed milliseconds using the optional `now: () => number` clock (default `Date.now`) and combines the remaining budget with caller cancellation. The optional `wait({ ms, signal }): Promise<void>` timer port resolves after the delay and must release its timer and settle when its signal aborts; real timers are the default. Call idempotent `dispose()` in `finally` to cancel the pending wait and detach parent listeners without aborting the returned signal. Deadline expiry uses a `DOMException` named `TimeoutError`; parent abort preserves its reason.
- **Toolchain discovery** — `wellKnownUserToolchainBins` (npm/pnpm/bun/cargo/deno/go/pyenv,
  asdf/volta/mise/nvm/fnm shims).
- **Proxy-aware env** — `resolveSystemProxyEnv`, `mergeProxyAwareEnv` (macOS `scutil` / Windows
  registry discovery).
- **Sandboxed execution env** — `resolveSandboxRuntimeConfig(FromEnv)`, `ensureSandboxRuntimeDirs`,
  `applySandboxRuntimeEnv`, `isSandboxModeEnabled`.
- **Resource paths** — `resolveDaemonCliPath`, `resolveDaemonResourceRoot`, `resolveDataDir`,
  `resolveProcessResourcesPath` — daemon CLI/resource-root/data-dir resolution for a packaged app.
- **Terminal sessions** — `createTerminalService` (in-memory PTY session manager: spawn, write,
  resize, kill, `attach`/`detach` transport-neutral streaming via `TerminalSseSink`).
- **Public URL and DNS guards** — `assertSafePublicUrl`, `createValidatingLookup`,
  `AssetCacheError`, and `isPrivateAddress`. Hosts retain ownership of their outbound sockets.

## Usage

```ts
import { waitForHttpOk, pathContains, spawnBackgroundProcess } from '@jini-ai/platform';

await waitForHttpOk({ url: 'http://127.0.0.1:4317/api/daemon/status' }, { timeoutMs: 15000 });

if (!pathContains({ root: '/workspace/project', target: requestedPath })) {
  throw new Error('path escapes project root');
}

const proc = spawnBackgroundProcess({ command: 'node', args: ['server.js'] });

```

## Starting child processes that never outlive you

In an app's Node dev launcher, give each server its own group. Use the wrapper for
tools you cannot edit, including Vite, Electron and FFmpeg.

```js
import { launchChild, stopAll } from '@jini-ai/platform/process';

try {
  const server = launchChild({ command: process.execPath, args: ['server.mjs'], stdio: 'inherit' });
  const web = launchChild({ command: 'pnpm', args: ['exec', 'vite'], stdio: 'inherit' }, { wrapper: true });
  const result = await Promise.race([server.exited, web.exited]);
  if (result.error) throw result.error;
  process.exitCode = result.code ?? 1;
} finally {
  await stopAll({ graceMs: 2000 });
}
```

At the start of `server.mjs`, arm the inherited IPC channel. Its disconnection
detects even a parent killed with SIGKILL. Without the launch marker this is a no-op.

```js
import { watchParentAndExit } from '@jini-ai/platform/process';
watchParentAndExit();
```

`launchChild` returns immediately. Use `handle.child` for streams, `handle.pid` for
the direct child (the supervisor in wrapper mode), and `await handle.stop({ graceMs: 500 })`
to stop one group. For native CLI PID and spawn errors, `wrapper: 'sibling'` runs the
watchdog alongside the command. Keep descendants in the same POSIX group.

SIGINT, SIGTERM and SIGHUP start a group SIGTERM followed by SIGKILL after
two seconds by default. Synchronous exit forces cleanup immediately. Windows
uses `taskkill /T /F`. A kill-on-close Job Object remains a follow-up for
stronger Windows guarantees. Reserve `detached: 'user'` for independent apps
such as an editor. They get no registry, parent watch or group kill.

### Restarting a helper process

Use `createHelperProcessSupervisor` from `@jini-ai/platform/process` when a helper
should restart after an unexpected exit. Provide a `start` callback that returns a
`launchChild` handle or an equivalent handle with `exited` and `stop`. The supervisor
calls `start` each time, so the host can obtain fresh credentials before each launch.

Supply a monotonic `now` clock and a `scheduler.schedule({ delayMs, callback })`
that returns a cancellation function. The supervisor starts in `stopped`.
Call `await supervisor.restart()` to start it, replace the current child, or reset
the retry budget after failure. `onLost` reports an unexpected exit or a failed
start. `onRestarted` receives the child after every successful start, including
the first one. A failure inside either callback, or a rejected `restart` or
`stop`, goes to the optional `logger` port with the original error. Without that
port it goes to the console, which names the error's class and code only.

Automatic restarts default to three attempts per rolling 60-second window, with a
250 ms delay that doubles up to 30 seconds. Configure these using `restartLimit`,
`windowMs` and `initialDelayMs`. Read `supervisor.state.status` for `running`,
`restarting`, `failed` or `stopped`. The failed state includes recovery guidance.
Await `supervisor.stop()` to cancel pending retries and stop the owned child.

### Bundling a host

Keep the supervisor as a separate Node entry point when bundling the host into one file.
Use `import.meta.resolve('@jini-ai/platform/process/supervisor')` to locate the installed
script without running it, then pass the absolute path to the launcher.

```js
import { fileURLToPath } from 'node:url';
import { launchChild } from '@jini-ai/platform/process';

const supervisorPath = fileURLToPath(import.meta.resolve('@jini-ai/platform/process/supervisor'));
launchChild({ command: 'tool', args: [] }, { wrapper: 'sibling', supervisorPath });
```

A daemon host can pass `processSupervisor: { supervisorPath }` in the optional
`createAgentExecutor` arguments. For a deployment without the installed package, bundle the
supervisor separately with its dependencies and copy the output as `supervisor.js`
next to the host bundle in a directory configured for ESM. An output named
`supervisor.mjs` also works with an explicit `supervisorPath`.

If the sibling guard fails before it reports readiness, the process emits a
`SupervisorStartupError` warning with code `SUPERVISOR_STARTUP_FAILED` and the
script path. The CLI keeps running. Hosts that intentionally deploy without a
guard can pass `wrapper: 'none'` or, at the daemon level,
`processSupervisor: { wrapper: 'none' }`. Explicit stop and normal shutdown
still clean up the group. Abrupt host death has no sibling guard in that mode.

## What's swappable

`PtySpawn`/`PtyProcess` are ports: `createTerminalService` takes a `loadSpawnPty: () => Promise<PtySpawn>` factory
rather than importing `node-pty` directly, so a caller supplies a real adapter or a fake for
tests. `TerminalSseSink` (`{ send, end }`) decouples terminal streaming from any specific
transport (Express, SSE, WebSocket) — everything else (process spawning, command construction,
the public URL guard chain) is fixed, concrete implementation.

## Runtime

Node-only.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0.
# Additional subpaths

The package also exposes `./http/guarded`, `./mail`, `./mail/smtp`,
`./fs/guarded-reader`, `./fs/durable-json`, and `./secrets`. New APIs take a required
object followed by an optional object. Application identity and policy values belong to the caller.

`@jini-ai/platform/secrets/root-key` (Node) exports the pure provisioning table
`planSiteKeyEnsure`, the payload-preserving `decideLocalSiteKeyEnsure`, and the
`verdictOfCheck`, `verdictOf`, and `matchesFingerprint` helpers. Callers supply the runtime
mode and resolved material checks; source selection, reads and writes belong to the host.

`@jini-ai/platform/system` (universal) exports `createSystemClock()` (wall `Clock`) and `createRandomUuidGenerator()` (cryptographic `IdGenerator`); Jini packages take these ports as required arguments and hosts pass these adapters.

Email sender preparation and registry entry points have been retired; active form notifications use the host-bound mail path.

`@jini-ai/platform/web` loads the included `parse5`, `hast-util-from-parse5`,
`hast-util-to-mdast`, `mdast-util-to-markdown`, and `mdast-util-gfm-table`
libraries. Hosts do not install these parsers separately.

`@jini-ai/platform/mail/email-template` (pure email-template renders: `{{field}}` fill-ins, preview and send) loads only `parse5@7.3.0`.

`@jini-ai/platform/mail/email-template-operations` (create/edit/rename/list/get/preview/send-render over a host `EmailTemplateStore` port) loads `parse5@7.3.0` through `./mail/email-template`.

The isolation metadata shares only the address classifiers (including their literal
endpoint policy), timeout wrapper and egress refusal class across domains. These
leaves retain one owner so HTTP and web adapters use the same security decisions.

```ts
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch } from "@jini-ai/platform/http/guarded";

const client = createHttpClient({
  ...createNodeGuardedHttpPorts({}),
  userAgent: "MyApplication/1.0",
  policy: {
    allowedSchemes: ["https"], denyPrivateAddresses: true, devHostAllowlist: [],
    maxRedirects: 3, connectTimeoutMs: 5000,
    maxResponseBytes: 1_000_000, maxDecompressedBytes: 1_000_000,
  },
});
const response = await guardedFetch(
  { client, url: "https://provider.example/metadata", timeoutMs: 5000 },
  { redirect: "error" },
);
```

`guardedFetch` returns a native Response, refuses truncated bodies, and defaults to redirect
refusal. SDKs with positional fetch callbacks can adapt them at the host boundary. The HTTP
transport pins the vetted IP while preserving authority and TLS SNI; every followed GET redirect
is checked again. The `rateLimit` policy field is reserved metadata and does not implement pacing.

Mail sends put message, idempotency key, workspace, and source context in argument one, with
lane/purpose/timeout in argument two. `wrapMailerWithPurposeGate` requires an inner mailer,
runtime mode, and a readiness port. Unknown or absent lanes require a durable path in production.
The SMTP subpath accepts a transport and clock; its nodemailer factory accepts the host's module
as a structural port. Core loads no mail vendor and adds no mail dependency.

The guarded reader requires root, deny rules, all read/traversal limits, and a filesystem port.
Its existing options object also accepts `descriptorRead: { exactMode?: number, rejectGrowth?: boolean }`.
When present (including `{}`), reads open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, verify
regular-file status and size with `fstatSync`, and read that same descriptor. `exactMode` compares
exact permission bits including setuid/setgid/sticky (`mode & 0o7777`); `rejectGrowth: true` rejects bytes beyond its initial size.
The filesystem's optional `fstatSync` and `constants` capabilities become required for this policy;
unsupported flags fail closed. No-follow protects the final path component; ancestor-directory
replacement races remain outside this guarantee. Omitting the policy retains existing reads.

`@jini-ai/platform/fetch-with-timeout` also exports `TextReadOptions`,
`readFetchResponseText({ response }, { maxResponseBytes?, strictUtf8? })`, and
`fetchTextWithTimeout({ url, timeoutMs, init? }, { fetch?, maxResponseBytes?, strictUtf8? })`.
Text defaults to unlimited bytes and replacement UTF-8 decoding. Caps must be nonnegative safe
integers; exactly the cap is accepted, overflow throws `ResponseLimitExceededError` (a `RangeError`
with `limitBytes`), invalid caps throw plain `RangeError`, and strict UTF-8 throws on
malformed/truncated input. Streamed bytes are counted before decoding, independent of Content-Length;
failed guarded consumption cancels and releases the reader without masking the original error.
Incoming chunk allocation is controlled by the upstream stream. The text-fetch helper maps timeout
errors during both headers and body consumption to `FetchTimeoutError`, returns `{ response, text }`,
and leaves the response metadata available with its body consumed. The
`fetchWithTimeout({ url, timeoutMs, fetch? }, { init })` now accepts transport injection and still returns
the original unconsumed response. Neither function retries.

For retained-byte metadata and optional truncation, use the single-object overload:

```ts
const { text, byteLength, truncated } = await readFetchResponseText({
  response,
  maxResponseBytes: 1024,
  result: "details",
  onLimit: "truncate",
  signal,
});
```

This overload requires a nonnegative safe-integer cap. `onLimit` defaults to `"reject"`;
`strictUtf8` defaults to `false`. `byteLength` counts retained source bytes before decoding,
and `truncated` becomes true only after observing bytes beyond the cap. An exact-sized body
(including an empty body at a zero cap) requires EOF to establish completeness. Truncation
cancels consumption and flushes the decoder; cutting a UTF-8 character produces replacement
text by default or throws with `strictUtf8: true`. A signal interrupts pending reads and
preserves its abort reason. Details-mode cancellation failures are observed without waiting
for cancellation to settle, and every acquired reader's lock is released. Existing string
overloads, defaults, and text-fetch behavior remain unchanged.

The durable JSON factory requires file path, filesystem/time/sleep/liveness/random/reporting ports,
and host notices. It preserves atomic replacement and corrupt-file states; parent-directory
persistence and the inherited simultaneous stale-lock-break race remain filesystem/locking limits.

See [API.md](./API.md) for the source/export mapping and host wiring,
and [the secrets guide](./src/secrets/README.md) for ciphertext-compatible object signatures.

## Integrated extraction APIs

All exports declare a Node runtime. The root exposes `filesystem`, `guardedHttp`, `mail`,
`smtp`, `secrets`, and `credentialSets` namespaces; the dedicated subpaths
remain available. `./fs` now also exports guarded readers and durable JSON helpers. Legacy root
functions keep their existing signatures for consumers already using them.

New factories/functions/methods accept a required object and, where needed, a second optional
object. No-input operations take `{}`: `createNodeGuardedHttpPorts({})`,
`createNodeGuardedReaderFilesystem({})`, `createNodeDurableJsonPorts({})`,
`new FetchHttpTransportAdapter({})`, `new InMemoryTrashRepo({})`,
`keyring.activeKey({})`,
`mailer.capabilities({})`, `clock.nowMs({})`, `clock.nowIso({})`, `random.token({})`,
and `file.read({})`. SMTP ports receive `sendMail({ mail })`; `NodemailerPort` exposes the
vendor-shaped `NativeSmtpTransport` so the factory adapts the payload once. Policy errors use
`new AnalyticsPiiRejectedError({ message }, { cause })` and
`new TrashAdapterMissingError({ message }, { cause })`.

| Subpath | API and required host ports/policy |
| --- | --- |
| `./secrets/legacy-owner` | `readLegacyOwnerBackup({ envelope, passphrase })` decodes a legacy `jini-owner-store` v1/v2 passphrase backup read-only; `openLegacyOwnerVault({ repo, keyFilePath }, { metaParsers })` is the legacy keyring + authorize policy (owner workspace, no principal, copyable kind; never generates a key) over a host-supplied `VaultRepoPort`; `readLegacyOwnerEntry({ vault, row })` is one decrypt whose every failure is the fixed `OwnerStoreRecoveryError`. Entries are `VaultArchiveEntry`. The SQL reads are `@jini-ai/db/owner-store`; the file wiring is `@jini-ai/server/owner-store`. |
| `./secrets/legacy-codecs` | Historical vault AAD builders (`build*Aad`), `legacyVaultAad({ record, legacy, formerCustomOwnerKey })` (decodes only known legacy lineages, fails closed), `legacyTargetProvider` and `normalizeLegacyVaultPayload({ record, legacy, plaintext, policy })` for recovering pre-vault rows. The host injects its own vault owner key and a `LegacyVaultPolicy` (publish catalog + token field). |
| `@jini-ai/analytics` (separate package) | `ingestHit({ input, deps }, { hooks, hash })`, `normalizeIngestContext({ input, dailySalt }, { hash })`, `deriveDailySalt({ rootKeySeed, workspaceId, utcDate, saltContext })`. The host supplies sink/config, host resolution, HKDF context, and privacy bounds. `LocalBufferSink({}, { initialHits })` is process-local. |
| `@jini-ai/cms/trash` (separate package) | `createTrashService({ repo, adapters, transaction, idGen, entityPolicy }, { retentionDays, ...optional })`, `createTrashSweep({ repo, adapters, transaction, entityPolicy })`, and `startTrashSweeper({ sweep, clock, scheduler, leaseOwner }, optional)`. The host owns authorization, transactions, retention, scheduling, and adapters; follow-up hooks are in argument two. |
| `./fs` | `writeFileAtomic({ filePath, content, fs, tempName })`, `writeJsonFileAtomic({ filePath, data, fs, tempName })`, `upsertEnvLine({ source, key, value })`, `readEnvLine({ source, key })`, `resolvePathWithin({ root, segment })`. Atomic writes preserve existing modes and require filesystem/temp-name ports. |

The extraction mappings, caller counts, remaining ownership needs, and serial verification
commands are recorded in [the integration handoff](./integration-platform-report.md).

## Design decisions

- [Unknown mail purposes take the restrictive delivery lane](docs/decisions/DR-001-purpose-scoped-mail.md).
- [Outbound HTTP inherits guards from one injected client](docs/decisions/DR-002-guarded-egress.md).

## Shared kernel and filesystem/network primitives

HTTP request/response/redirect/client contracts and `Clock`, `UUID`, `ISODateTime`, and JSON
contracts come from `@jini-ai/core/primitives`. Guarded construction uses `GuardedClock`, which
adds `timeoutSignal({ timeoutMs })` to `nowMs()`. SMTP acceptance time uses `nowIso({ clock })`.
Mail adapter kits use that same core `HttpClientPort`; guarded requests omit `signal` when
neither caller cancellation nor a total deadline supplies one.
Socket idle budgets and optional total deadlines retain their existing behavior.

`@jini-ai/platform/net` publishes `isPrivateAddress({ address })`, `expandIpv6({ address })`,
`isLoopbackApiHost({ hostname })`, `isBlockedExternalApiHostname({ hostname })`, and
`isLoopbackHostname({ hostname })`. Resolved-peer SSRF classification fails closed and blocks
loopback, including compatible/mapped IPv6. Provider hostname policy deliberately allows loopback
and requires DNS/connection-time checks separately. The daemon hostname predicate retains its
narrower policy. The IP classifier no longer lives in asset-cache.ts.

`@jini-ai/platform/fs` publishes `writeFileAtomic` / `writeJsonFileAtomic` and their `Async`
counterparts. Synchronous calls take `{ filePath, content, fs }` (JSON uses `data`),
where `fs` comes from `createNodeAtomicFilesystem({})`. Async calls take `{ filePath, content }` and accept a native `fs/promises` seam in the optional object. Both preserve existing
permissions, default new files to 0600, create a sibling exclusively, flush file bytes before rename,
flush the directory after rename, and clean owned temps on failure. The optional object
accepts `tempName`; omitting it uses
`${process.pid}.${randomUUID()}`. Options include `mode`, `defaultMode`, `refuseSymlink`,
`verifyOwnerOnly`, and `platform`; async calls also support `createParent`, and async JSON supports
`trailingNewline` for runtime-state files. Secret stores pass `{ mode: 0o600, verifyOwnerOnly: true }`;
POSIX permission verification fails closed. Directory fsync failures surface after replacement.

`@jini-ai/platform/fs/file-lock` publishes `withFileLock({ lockPath, run }, options)` and
`withFileLockSync(...)`. Defaults are 15 seconds to wait, 10 seconds stale, and 10ms polling;
options accept `timeoutMs`, `staleMs`, `pollMs`, and the kernel `clock`, plus filesystem/liveness/
sleep seams. Run receives an ownership handle with `assertHeld({})`. Age or dead local-owner
liveness permits stealing only after inode/device, contents and mtime remain unchanged. Unknown or
foreign-owner pids do not authorize death-based stealing. `staleMs: Infinity` disables age stealing,
except for a zero-byte lock file (its creator was killed before writing the owner), which is reclaimed
after 60 seconds.
The documented final check-to-unlink race remains; use a stale budget longer than the operation.
Durable JSON passes its existing 5s/30s/10ms values, legacy token/temp format, and timeout copy.

`defaultPlatformMessages` is exported from the root, guarded HTTP, and secrets entries. Hosts can
supply a replacement `PlatformMessages` object to `EgressRefusedError`, `EnvOrFileKeyring`, or the
lock/atomic-writer options. Explicit `callerSafeMessage` still takes precedence for an egress refusal.
Credential records retain the required `workspaceId` field: it binds existing repository rows and
AES-GCM AAD. Renaming that persisted field requires a host adapter migration as well as a type edit.
Analytics is available from the standalone `@jini-ai/analytics` package; soft-delete and purge
services are available from `@jini-ai/cms/trash`. Their platform subpaths and root namespaces
have been removed.

## Wiring


- `@jini-ai/platform/fs`: `resolveDirectoryTarget({ dirArg })` resolves a directory argument to the one real
  target path (lexical, existing symlink, dangling symlink); `moveDirectoryUnderLeases({ from, to, ports })`
  runs the creation-lock, source/target claim, relocate, release-both sequence. The host supplies the idleness
  check, claims/release, destination preparation, the verified relocation and the refusal copy as `ports`.

- `@jini-ai/platform/image/png-encode` (node): `renderSolidColorPng({ width, height, color })` returns a real,
  decodable 8-bit truecolor PNG `Buffer` of one solid color (dependency-free, `node:zlib` only). Hosts use it for
  deterministic typed-image fixtures; it validates dimensions and channels and throws with the exact field named.

### SMS delivery

Use `createSmsDelivery({ isSuppressed, send })` with the host's suppression
store and the provider plugin's `send` adapter. Pass the trusted workspace
identifier, recipient in international format, message text, and the caller's
stable idempotency key. The policy checks suppression against the same number
it passes to the plugin. The plugin maps provider responses and uses the
idempotency key when its transport supports one. Treat `unknown` as an ambiguous
acceptance that needs reconciliation before a retry.

### Confined native programs

Use `runProgram` from `@jini-ai/platform/process` to run an absolute executable with literal arguments and an empty PATH. It bounds stdout and runtime, retains the last 8 KiB of stderr on failure after launch, and signals the whole process group on POSIX.

Keep the original promise from `runProgram(request)`. If it rejects, read `execution.stderr` from that promise after awaiting it. The rejection reason is preserved by identity, even for a frozen object or primitive abort reason. If validation or pre-launch cancellation prevents the run, `execution.stderr` is undefined. `ProgramFailure.stderr` remains available on unexpected exits.


Use `openNativeProgramProvider` to check a host-configured executable before
using it. Supply the version probe's literal arguments, deadline, stdout byte
budget, and an `accepts(version)` predicate. The provider binds subsequent
invocations to the checked launch configuration and applies a stderr byte
budget to both buffered and streamed runs. Use `output` and `stderrOutput`
for streaming, and read a failed run's diagnostic tail from its promise.
Call `dispose()` to cancel active runs and await cleanup.


Use `createConfinement` and `runConfined` from `@jini-ai/platform/sandbox` to apply OS isolation and sample memory and files under writable directories. Create job directories under the configured work root and pass their paths in the launch scope. The host controls the executable, installer, staging directories, and sandbox options. Resource watches sample usage and do not enforce hard quotas.

- macOS uses `/usr/bin/sandbox-exec`. Use `programs` for additional absolute executable paths on macOS. The profile permits each resolved file individually. Linux retains its single-executable policy. The `@jini-ai/platform/sandbox/macos` entry also exposes the Seatbelt profile builder.
- Linux x86-64 uses Bubblewrap and a lockdown helper. Compile the source file located at `lockdownSource` from `@jini-ai/platform/sandbox/linux` on the deployment target, for example with `cc -std=c11 -O2 -Wall -Wextra -Werror -fstack-protector-strong -fPIE -pie -Wl,-z,relro,-z,now,-z,noexecstack "$source" -o "$helper"`. Pass the absolute path of the resulting trusted executable as the `helper` option. The helper requires a compatible glibc loader and Linux 5.12+ with user namespaces and seccomp user notification. The readiness probe exercises the actual sandbox and fails closed if the host cannot provide it.

### Automatic retention for disposable data

Use `createNonCriticalRetentionPolicies` with `createRetentionRunner` and enable scheduled
sweeps for these policies. They default to 60 days and read the current setting before each
sweep. The only supported stores are:

| Store | Eligible data |
| --- | --- |
| `logs` | Rotated diagnostic logs |
| `traces` | Local diagnostic trace rows that contain only masked diagnostic metadata |
| `temporaryFiles` | Expired application-generated scratch files |
| `caches` | Regenerable application cache entries |
| `crashDumps` | Local application crash dumps |

Supply each available store's own measurement and age-based cleanup. Skip active files and
entries that are in use. Automatic cleanup must never receive any store for posts, user files,
chat history, keys, approvals, typed content or uploaded content. The helper scans no directories.

Register `nonCriticalRetentionDefinitions` at boot in `nonCriticalRetentionNamespace`. Use
the same workspace values for the Storage screen's `automaticCleanup` port and the runner's
`readSettings` callback. Pass `NON_CRITICAL_RETENTION_MAX_DAYS` to the screen and validate age
changes at the settings write boundary with `validateNonCriticalRetentionDays`. Set `enabled`
to false to disable deletion. The existing `settings_set_value` tool can write either key.
Add `nonCriticalRetentionConfirmation` to its confirmation rules and wire its human card
port so an AI cannot change the cleanup policy without consent.
