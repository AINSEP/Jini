# @jini-ai/sandbox

## 0.7.65

- The tool-script sandbox installs only the one QuickJS build it runs (`quickjs-emscripten-core` and the synchronous release variant) instead of all four. Limits and behaviour are unchanged.

## 0.7.58

- Refresh the archive dependency used by the optional remote sandbox adapter. Hosts using the adapter should refresh their lockfile to resolve both `e2b` 2.68.0 or later in the 2.x line and its `tar` dependency at 8.2.0 or later in the 8.x line.

- Add `createQueuedWorkerCapacity`, an opt-in capacity that makes extra worker calls wait in first-in order (bounded by `maxQueued`, cancellable with an `AbortSignal`) instead of failing. The per-call runner accepts a `capacity` and a per-call `signal`. `createWorkerCapacity` is unchanged.

## 0.7.6

### Changes

- Version aligned with the 0.7.6 release.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add an isolated per-call Node worker runner for Tier-2 execution.
- Adopt named argument objects and smaller worker lifecycle helpers.

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

## 0.6.12

## 0.6.11

## 0.6.10

## 0.4.3 — 2026-10-22

- 2026-10-22: Security queue fixes for the e2b provider, coverage.

## 0.4.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.0).

## 0.4.0 — 2026-10-02

### BREAKING

- Published sandbox helpers use required/optional argument objects and injected host policies; process migration documents are archived.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Fix E2B command adapter overload compatibility by declaring the implementation's port result union; runtime behavior and overload contracts are unchanged.
- **BREAKING:** Error constructors, E2B helpers, sandbox sessions/providers and worker event ports now take required and optional argument objects. E2B output callbacks receive `{ data }`; Node and SDK arguments are translated inside adapters. See `API.md` for migration.
- Declare the universal core and Node adapter runtimes, preserving core isolation from optional SDKs.

- Add a generic node-worker harness with caller-owned entries, payload/result codecs, schedulers and resource budgets.
