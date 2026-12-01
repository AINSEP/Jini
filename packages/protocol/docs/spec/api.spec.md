Spec ID: SPEC-JINI-PROTOCOL-API
Version: 2.0.0
Last Edited: 2026-10-03T04:10:53Z
Hash: sha256:1e65d0e76076a84d8e118a812e54f80923154f3a03fbdc6124d9ae19ab0a0f74
spec_mode: reverse_spec


# Protocol API contract

## Purpose and entry points

`@jini-ai/protocol` exports `.`, `./mcp-ui` and `./a2ui`: wire types, pure helpers, and adapter interfaces. It requires Zod at runtime; it requires no host services for its helpers. Only manifest-declared entry points are supported.

Signatures below describe current source. Plain helper functions take a required object and a second object defaulting to `{}`; Zod methods retain their own signatures. `JsonValue` is exported; its primitive alias stays private to this dependency-free package.

## Helpers and constants

```ts
isTerminalRunState({ state }: { state: RunState }, _optional: Record<string, never> = {}): boolean;
createApiError({ code, message }: Pick<ApiError, 'code' | 'message'>, optionalArgs: Omit<ApiError, 'code' | 'message'> = {}): ApiError;
createApiErrorResponse({ error }: { error: ApiError }, _optional: Record<string, never> = {}): ApiErrorResponse;
```

`RunState` is `queued | starting | running | succeeded | failed | cancelled`; `isTerminalRunState` recognizes the last three. `RUN_PROTOCOL_VERSION` is `1`. `GENERIC_ERROR_CODES` is the error-code tuple in [errors.spec.md](errors.spec.md).


## Host-supplied ports

The package defines these interfaces; consumers supply implementations. Optional methods must be checked before use. An interface's optional argument does not itself install runtime defaults.

```ts
interface EventLog {
  append<Payload>(required: EventLogAppendInput<Payload>, optional?: EventLogAppendOptions): Promise<EventLogEntry<Payload>>;
  replay(required: { runId: string; afterCursor: string | null }): Promise<EventLogReplayResult>;
  listRunIds(required: {}): Promise<readonly string[]>;
  drop(required: { runId: string }): Promise<void>;
}
```

`EventLogAppendInput` is `{runId,event,data}`; options carry `dedupeKey?`. Entries are readonly `{id,event,data,recordedAt}`. Replay returns `ok` with readonly entries and optional `truncated:true`, `unknown-run`, `invalid-cursor` with requestedCursor, or `replay-gap` with requestedCursor/oldestAvailableCursor. See [state.spec.md](state.spec.md).

## Wire-type inventory

| Exports | Consumer contract |
|---|---|
| JSON values | `JsonValue` is a recursive wire type owned by protocol; its primitive alias is private |
| `BoundedJsonConstraints` | maxDepth/maxObjectKeys/maxArrayLength/maxStringLength/maxSerializedBytes numeric policy; declarations only |
| `OkResponse`, `IdResponse`, `EntityResponse`, `EntityListResponse`, `Nullable` | `{ok:true}`, `{id:string}`, keyed entity/list records, `T \| null` |
| `RunState`, `RunStatus`, `RunCancelRequest` | State tuple member; status has id/state and optional label/detail/startedAt/updatedAt/endedAt; cancellation is runId/reason? |
| `RunEvent`, `RunProtocolEvent` | Envelope `{runId,eventId,opaqueCursor,protocolVersion:1,ts,kind,payload,durability}`; kind is start/agent/stdout/stderr/error/end |
| `RunStartPayload`, `RunChunkPayload`, `RunEndPayload` | `{runId,contextRef,agentId?,idempotencyKey?}`, `{chunk}`, `{code:number\|null,signal?,status?,resumable?,sessionRef?}`; end status uses `canceled`, whereas RunState uses `cancelled` |
| `RunAgentPayload` | Tagged variants: status, text_delta, thinking_start, thinking_delta, tool_use, tool_input_delta, tool_result, usage, raw, a2ui, mcp-ui, slow_running |
| `JournalEntry` | host/stdin or agent/stdout/stderr; entry has content/provenance/trust (`trusted \| untrusted`) |
| `CredentialStatus`, `ModelProvider`, `ModelCatalogOption` | configured/available/unconfigured; provider id/label plus optional hint/credentialsRequired/docsUrl; model id/label/providerId plus hint/default/caps? |
| `AgentDefinition` | id/name/available, optional version/models/reasoningOptions/diagnostics/installUrl/docsUrl/supportsCustomModel |
| `AgentFixIntent` | openDocs/openInstall/rescan/setEnv(envKey)/clearEnv(envKey)/launchOAuth(agentId) |
| `AgentDiagnosticReason`, `AgentDiagnosticSeverity`, `AgentDiagnostic` | Reason: not-on-path/not-executable/shim-broken/configured-bin-invalid/auth-missing/auth-unknown; severity error/warning/info; reason/severity/message and optional detail/searchedDirs/fixActions |
| Error types | `GenericErrorCode`, `ApiErrorCode`, `ApiError`, `ApiErrorResponse`, `ApiValidationIssue`, `ApiValidationErrorDetails`, `LegacyErrorResponse`, `CompatibleErrorResponse`, `RunErrorPayload`; [errors.spec.md](errors.spec.md) |

Event payloads with `unknown` fields (tool input, media, a2ui message, mcp-ui resource) require host-side structural validation. The package implements no renderer or delivery transport.

## Minimal wiring

```ts
import { createApiError, createApiErrorResponse, type EventLog } from '@jini-ai/protocol';
const contextRef = 'host-owned-context';
const failure = createApiErrorResponse({ error: createApiError(
  { code: 'BAD_REQUEST', message: 'Invalid input' }, { retryable: false }) });
async function record(log: EventLog) { // log is provided by a storage adapter
  return log.append({ runId: 'run-1', event: 'start', data: { contextRef } }, { dedupeKey: 'start-1' });
}
```

## Evidence

Source: `src/index.ts` and each re-exported source module. Static test evidence: `src/__tests__/index.test.ts`, `event-log-contract.test.ts`. Tests were read, not executed. This contract covers the source surface rather than verified distribution artifacts.

## Current manifest boundary

The current `package.json` exposes `.`, `./mcp-ui` and `./a2ui`. Internal source exports do not create additional supported import paths. The contracts above describe source, not generated output.
