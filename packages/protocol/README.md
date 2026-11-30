# `@jini-ai/protocol`

The Jini wire contract: run, event, journal, registry, and error types shared by every other
package in the engine. Everything here is a plain TypeScript type/interface or a small `zod`
schema — there is no runtime behavior beyond a handful of pure helper functions
(`createApiError`, `isTerminalRunState`). It depends on `zod` and the dependency-free
`@jini-ai/core` kernel for shared run, event, error, storage and registry contracts,
so every consumer — an HTTP route, a CLI renderer, an MCP tool, a
browser UI — can agree on the same `RunEvent`/`RunStatus`/`ApiError` shapes without pulling in
Node-only or product-specific code.

## Install

```sh
npm install @jini-ai/protocol
```

No peer dependencies. `zod` and `@jini-ai/core` are regular dependencies, installed automatically.

The run lifecycle, run-event vocabulary and API error helpers are owned by
`@jini-ai/core/contracts/run`, `@jini-ai/core/contracts/run-events` and
`@jini-ai/core/contracts/api-errors`. Protocol re-exports every existing name with the same
signatures and values. Runtimes that need only these contracts can import core directly without
loading the registry validators. Event-log and journal types are owned by
`@jini-ai/core/contracts/event-log` and `@jini-ai/core/contracts/journal`. Registry types and
backend ports are owned by `@jini-ai/core/contracts/registry`; their Zod validators stay here.
All existing protocol exports remain available. The core registry types describe validated
outputs, including defaults, explicit `undefined` in optional fields and extension fields.

## What you get

- **Run lifecycle** — `RunState`/`RUN_STATES`, `TERMINAL_RUN_STATES`/`isTerminalRunState`,
  `RunStatus`, and `RunCancelRequest` for an explicit cancellation contract.
- **Run events** — `RunEvent<Name, Payload>` (the transport-neutral envelope, not tied to SSE),
  `RunProtocolEvent`, and the concrete lifecycle/agent payloads (`RunStartPayload`,
  `RunChunkPayload`, `RunEndPayload`, `RunAgentPayload`).
- **Errors** — `ApiError`/`ApiErrorResponse`/`ApiValidationIssue`, `GENERIC_ERROR_CODES`/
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
- **Registry schemas** — `zod` schemas + compatible core types for a package registry's manifest,
  entries, versions, trust/signature metadata, and publish/search/doctor/yank request-response
  shapes (`RegistryEntrySchema`, `RegistryManifestSchema`, `ResolvedRegistryEntrySchema`,
  `RegistryBackend`/`RegistryBackendFactory`, etc.).
- **Journal** — `JournalEntry`/`JournalProvenance` for provenance-tagged records.
- **Run-context encoding** — `RunContextPayload`, `encodeRunContextRef`/`decodeRunContextRef`: a
  shared, optional `{prompt, history}` encoding for `RunCreateRequest.contextRef`, so a host
  driving a chat-shaped agent doesn't have to invent its own encoding (`contextRef` itself stays
  an opaque string as far as the kernel is concerned — using this helper is never required).
- **Common shapes** — `BoundedJsonConstraints`, `OkResponse`, `IdResponse`,
  `EntityResponse`/`EntityListResponse`, `Nullable`.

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
