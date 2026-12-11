# GOV-ADR-001: Observability keeps one method per signal (no single `track({ type })`)

- **Status:** ACCEPTED (owner decision, 2026-12-11)
- **Enforcement:** DEFAULT
- **Scope:** `packages/core/src/contracts/observability.ts`, every `ObservabilityPort` adapter (`packages/provider-plugins/src/observability-*`, `packages/diagnostics/src/observability/**`), and host wiring.

## Decision

`ObservabilityPort` keeps its separate, named methods: `trackRequest`, `trackDbQuery`, `trackOutboundCall`, `trackAgentRun`, `trackOperation`, `reportError` and `metric`. Jini does **not** replace them with one `observability.track({ type: 'request' | 'db_query' | … })` call. It also does **not** add a `track({ type })` front door on top of them.

## Why: the downsides of a single `track({ type })`

1. **The result differs per type.** A request ends with `{ statusCode, routePattern }`, a DB query with `{ operation, table }`, an agent run with `{ status, usage }`. With one entry point the type definitions must select the result from `type`, through conditional types or overloads. That compiles, but a mistake produces an unreadable compiler error instead of "wrong argument to `trackDbQuery`".
2. **It breaks every adapter and host.** OpenTelemetry, Sentry, the fan-out, the recording test adapter, the no-op adapter and every host's wiring would need rewriting, for no new capability.
3. **Adapters lose "I don't do this".** Today a host or adapter can leave out a signal it does not want, such as DB tracking. With one method, every adapter must accept every type and silently ignore some, so "unsupported" becomes invisible.
4. **No pick-and-choose.** The owner wants minimal imports: take only the signals you use, such as request tracking without DB tracking. Separate methods, and the per-signal hooks in `@jini-ai/diagnostics/observability`, allow that. A single dispatcher bundles every signal's handling behind one entry point.
5. **App code rarely calls these anyway.** Jini's server already tracks requests, DB queries and outbound calls automatically. App code mostly wraps its own features in `trackOperation`. The "too many function names" cost therefore lands on very few call sites.

## What a single `track()` would have bought (considered, rejected)

- One name to remember. New signal kinds without new method names.
- A one-to-one mapping onto a single-table trace store, such as a SQLite trace plugin's `type` column. The SQLite plugin can still do that internally, mapping each method to a row type. The public API does not need to change for it.

## Revisit if

A new signal kind lands and its shape matches an existing method closely enough that a union genuinely simplifies adapters. Also revisit if three or more adapters end up implementing the same dispatch by hand.
