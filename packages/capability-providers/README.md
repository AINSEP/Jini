# `@jini-ai/capability-providers`

## Integration update (2026-10-01)

The existing exports and entry runtimes cover all reported subpaths: `.`, `./visitor-auth`,
`./unsafe-reference`, and the `./adapters/ws` entry. (`./adapters/stripe` moved to the
`payments-stripe` provider plugin in `@jini-ai/provider-plugins` on 2026-10-25.)
The non-DB APIs use required/optional argument objects; the remaining DB conversion belongs to the
active DB lane and remains deferred across the port and both implementations together.

Provider tokens use core's `token({ id })` factory and retain their existing IDs.
Neutrality guards inspect every production source extension and
reject application references in comments as well as imports.
Verification is not run (owner directive); see INTEGRATION-REPORT.md.


The 2026-10-01 breaking argument conversion is documented in [API-CONVERSION.md](./API-CONVERSION.md). Required values use the first object; optional settings use the second. Pre-existing dirty APIs remain deferred and are explicitly listed there.


Five swappable "capability" ports an application-shaped host tends to need — authentication, blob
storage, payments, a document store, and realtime pub/sub — expressed as narrow TypeScript
interfaces plus typed `@jini-ai/core` DI tokens. The root entry point is **interfaces and tokens
only**: no concrete implementation, no vendor SDK, nothing to install beyond the two workspace
dependencies. Concrete adapters live behind explicit `./adapters/*` subpaths so that importing a
port never drags in a vendor client or a native binary.

Be honest with yourself about maturity before adopting: this is deliberate port-design exploration,
built without a current in-repo consumer. The interfaces are small and stable-shaped, but they have
not been pressure-tested by a real product yet. See the archived provenance ledger for the full
scope note.

## Install

```sh
npm install @jini-ai/capability-providers

# only if you import ./adapters/ws
npm install ws

```

`ws` and `better-sqlite3` are **optional peer dependencies**. Nothing on the root barrel references
either one, in code or in the emitted `.d.ts`, so installing this package for its ports costs you
nothing extra. `@jini-ai/core` is a regular dependency. Dependency declarations are unchanged by this retirement.

## What you get

**The five ports** (root entry point):
- `AuthProvider` with `AuthCredentials`, `AuthUser`, `AuthSession`
- `StorageProvider` with `StorageObjectMeta`, `StoragePutOptions`
- `PaymentsProvider` with `ChargeInput`, `Charge`, `ChargeStatus`
- `DbProvider` with `DbRecord`, `DbQuery`
- `RealtimeProvider` with `RealtimeHandler`, `RealtimeUnsubscribe`

**The DI tokens** (root entry point) — `AuthProviderToken`, `StorageProviderToken`,
`PaymentsProviderToken`, `DbProviderToken`, `RealtimeProviderToken`. Bind whichever implementation
you want at composition time; a pack declaring one of these in its `deps` gets it typed.

**Real adapters** (each behind its own subpath):
- `./adapters/ws` — `WebSocketRealtimeProvider`, `createWebSocketRealtimeProvider`, and the
  `RealtimeWebSocketLike` / `RealtimeWebSocketServerLike` seams for injecting a fake server in tests.

**`./unsafe-reference` — read this before importing it.** Five in-memory stubs
(`createInMemoryAuthProvider`, `createInMemoryStorageProvider`, `createInMemoryPaymentsProvider`,
`createInMemoryDbProvider`, `createInMemoryRealtimeProvider`) whose only purpose is proving each port
is genuinely implementable and unit-testable. They are **not production adapters and are not meant to
become them**: the auth stub stores passwords in plaintext and issues predictable incrementing
`user-N`/`session-N` ids; the payments stub deterministically succeeds every charge; none of them has
a tenant/ACL dimension, a quota, or a size bound. Do not wire them into anything touching real
credentials, payments, or user data — not behind a feature flag, not "just for now", not in a demo
that might get deployed. They live at a separate import path precisely so they cannot arrive by
accident alongside the ports.

## Usage

Bind host implementations to the five tokens. The remaining `./adapters/ws` factory accepts an
injected WebSocket server. The unused JWT, BlobStorage and SQLite adapters were retired in
[w2-042](../../development/cut-log/w2-042.md); existing storage and sign-in paths are unaffected.

## Entry points

| subpath | what's behind it | extra dep it pulls in |
|---|---|---|
| `.` | The five port interfaces, their data types, and the five DI tokens. No implementations. | none |
| `./unsafe-reference` | Non-production in-memory stubs. See the warning above. | none |
| `./adapters/ws` | `WebSocketRealtimeProvider` + `createWebSocketRealtimeProvider`. | `ws` |

## What's swappable

Everything, by design — that is the package's whole reason to exist. Each of the five interfaces is a
port you can implement against any vendor (Supabase, Auth0, S3, Postgres, Pusher) and bind through
the matching token with no change at the consumer. The remaining `WebSocketRealtimeProvider` accepts an injected server object so tests need no real socket.

## Runtime

The root and `./unsafe-reference` are universal. `./adapters/ws` is Node-only.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions (note that it
predates the adapters/ports split described above; trust the exports map and this file for the
current layout). Apache-2.0, inherited from Open Design — see the repo `NOTICE`.
