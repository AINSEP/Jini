# `@jini-ai/protocol`

The Jini wire contract: run, event, journal, registry, and error types shared by every other
package in the engine. Everything here is a plain TypeScript type/interface or a small `zod`
schema — there is no runtime behavior beyond a handful of pure helper functions
(`createApiError`, `isTerminalRunState`). It depends on `zod` and the dependency-free `@jini-ai/core` kernel for shared JSON types,
so every consumer — an HTTP route, a CLI renderer, an MCP tool, a
browser UI — can agree on the same `RunEvent`/`RunStatus`/`ApiError` shapes without pulling in
Node-only or product-specific code.

## Install

```sh
npm install @jini-ai/protocol
```

No peer dependencies. `zod` and `@jini-ai/core` are regular dependencies, installed automatically.

## What you get

- **Run lifecycle** — `RunState`/`RUN_STATES`, `TERMINAL_RUN_STATES`/`isTerminalRunState`,
  `RunStatus`, and `RunCancelRequest` for an explicit cancellation contract.
- **Run events** — `RunEvent<Name, Payload>` (the transport-neutral envelope, not tied to SSE),
  `RunProtocolEvent`, and the concrete lifecycle/agent payloads (`RunStartPayload`,
  `RunChunkPayload`, `RunEndPayload`, `RunAgentPayload`).
- **Errors** — `ApiError`/`ApiErrorResponse`, `GENERIC_ERROR_CODES`/
  `GenericErrorCode`/`ApiErrorCode` (open union — a pack's own codes type-check without a kernel
  edit), `createApiError`/`createApiErrorResponse`, and `RunErrorPayload`.
- **Durable event log port** — `EventLog`, `EventLogEntry`, `EventLogAppendInput`,
  `EventLogReplayResult` (the async, dedupe-aware, gap-detecting log interface that
  `@jini-ai/daemon`'s in-memory implementation and `@jini-ai/daemon/store/event-log/sqlite`'s durable adapter both
  implement).
- **Agent catalog vocabulary** — `AgentDefinition`, `ModelProvider`, `ModelCatalogOption`,
  `CredentialStatus`, `AgentDiagnostic`/`AgentDiagnosticReason`/`AgentDiagnosticSeverity`,
  `AgentFixIntent` — what a coding agent, its model list, and its unavailability diagnostics look
  like on the wire, shared between `@jini-ai/agent-runtime` and any UI that renders a model
  picker or an agent-health card.
- **Registry schemas** — `zod` schemas + inferred types for a package registry's manifest,
  entries, versions, trust/signature metadata, and publish/search/doctor/yank request-response
  shapes (`RegistryEntrySchema`, `RegistryManifestSchema`, `ResolvedRegistryEntrySchema`,
  `RegistryBackend`/`RegistryBackendFactory`, etc.).
- **Journal** — `JournalEntry`/`JournalProvenance` for provenance-tagged records.
- **Run-context encoding** — `RunContextPayload`, `encodeRunContextRef`/`decodeRunContextRef`: a
  shared, optional `{prompt, history}` encoding for `RunCreateRequest.contextRef`, so a host
  driving a chat-shaped agent doesn't have to invent its own encoding (`contextRef` itself stays
  an opaque string as far as the kernel is concerned — using this helper is never required).
- **Common response** — `OkResponse` (`{ ok: true }`).

## Usage

```ts
import {
  createApiError,
  isTerminalRunState,
  type RunStatus,
  type RunEvent,
  type RunChunkPayload,
  type EventLogEntry,
} from '@jini-ai/protocol';

function handleEvent(evt: RunEvent<'stdout', RunChunkPayload>) {
  if (isTerminalRunState({ state: status.state })) {
    // flush and close the transport
  }
}

const status: RunStatus = { id: 'run_123', state: 'running' } as RunStatus;

const err = createApiError({ code: 'NOT_FOUND', message: 'run not found' }, { details: { runId: 'run_123' } });

function toEntry(e: EventLogEntry): { cursor: string; event: string } {
  return { cursor: e.id, event: e.event };
}
```

## What's swappable

This package defines contracts only — nothing to inject. `EventLog` is the one interface meant
to be *implemented* by other packages (`@jini-ai/daemon`'s in-memory log, `@jini-ai/daemon/store/event-log/sqlite`'s
durable adapter, `RegistryBackend`/`RegistryBackendFactory` similarly for a registry storage
backend) rather than by protocol itself, which only carries the shapes.

## Runtime

Universal — no Node/browser-specific APIs.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0.

## Argument convention

All package helpers and port methods use required argument objects; optional settings
use a second object. See [API-CONVENTION.md](./API-CONVENTION.md) for helper and registry migrations.
Event log adapters now implement `append({ runId, event, data }, { dedupeKey? }?)`,
`replay({ runId, afterCursor })`, `listRunIds({})`, and `drop({ runId })`.
`EventLogAppendOptions` is exported from the root barrel. Replay results, cursor semantics,
and producer deduplication behavior are unchanged. Adapter implementations in other packages
must migrate before release; this package supplies contracts only.

## JSON type ownership

Protocol exports its own `JsonPrimitive` and `JsonValue` wire contracts for error details and
run-context history. Keeping these two declarations local preserves R3's foundational leaf:
a protocol consumer does not need a kernel package to resolve its declarations. Kernel/domain
utilities continue to use `@jini-ai/core/primitives`' structurally compatible JSON types.
Wire payloads and the existing Zod schemas are unchanged.

A2UI includes the local `jini.numericFormula` catalog extension. Its `expression` argument is a
bounded tree of finite numeric constants, `{ input: 'name' }` leaves, and
`{ op: 'add' | 'subtract' | 'multiply' | 'divide' | 'power' | 'round', left, right }` nodes. Other arguments are named
inputs, typically data bindings such as `amount: { path: '/amount' }`. Existing binding resolution
reads the current data model on every render. Invalid input, division by zero, overflow and excess
work become normal resolution failures. For `power`, the right operand is the exponent. For
`round`, it is the number of decimal places, from 0 to 20. Use `jini.formatCurrency` with
`{ value, currency: 'USD', locale: 'en-US' }` to display the result. Both extensions run only in the renderer.

`writeNumericBinding` validates local edits to existing numeric fields and applies ordinary
`updateDataModel` messages. Its optional `onChange` port lets a host append that same message to its
persisted transcript. Both React A2UI renderers expose this as `onDataModelChange` for numeric
`TextField` components. `snapshotSurface` returns a detached `createSurface` message for compacted
persistence, preserving component bindings, current data, surface properties and data-model send
policy. Replay snapshots in a fresh interpreter; pending actions are not restored.
