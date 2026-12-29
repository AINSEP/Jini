/**
 * @file The one place the host's `ToolExecutor` decorator stack is composed.
 *
 * The order of these three wrappers is load-bearing in two different directions, and it was
 * previously spelled out only as an expression inside `agent-daemon-server.ts` — a module that boots
 * Express, opens a database, and spawns agents, so nothing could exercise the composition without
 * booting all of it. A security property that no test can reach is a security property that drifts:
 * the read-only gateway's bypass (see `read-only-tool-constraint.ts`) lived precisely in the gap
 * between "the route check is tested" and "the composition is not". This function closes that gap by
 * being the composition, callable on its own.
 *
 * Innermost to outermost:
 *
 * 1. `withReadOnlyToolConstraint` — wraps the BARE executor, so every dispatch by every layer above
 *    it, including a tool id no caller ever named, has to pass the read-only gate to reach a handler.
 *    Anything further out would be bypassed by whatever sits beneath it.
 * 2. `withRedactedToolFailures` (2026-09-16) — blanks secret-shaped values out of every `failed`
 *    result and mints its `ERR-…` id, per the owner's "hide secrets only" ruling (see that file's own
 *    header). Sits ABOVE the read-only gate so a read-only refusal (`status: 'denied'`, set by layer
 *    1, never `'failed'`) is never touched by it, and BELOW `withToolAttemptAudit` so the audit sees
 *    the finished `errorId` and can store it (`packages/daemon/src/core/tool-audit.ts`). It sits INSIDE
 *    `withToolFailureRecovery` (layer 4) rather than outside it: recovery's own read-only-remedy
 *    refusal message is set on the OUTER result, after this layer has already run, so that message is
 *    never redacted either — only the original/remedy/retry calls recovery makes THROUGH `inner` pass
 *    through this layer, each redacted on its own.
 * 2b. `withToolCallObservability` — between redaction and audit, installed UNCONDITIONALLY. It
 *    records each failed or timed-out attempt once through the required `reporter`, under the id
 *    redaction already minted (or, for a timeout, one it mints and stamps), so the model's words,
 *    the audit row and the host record carry one id. With tracing off it still records: the
 *    observation switch gates spans and metrics only, never the incident.
 * 3. `withToolAttemptAudit` — appends `requested` BEFORE delegating, which is the only ordering that
 *    records an unknown tool id or a throwing authorization (see that file's own doc). Sitting above
 *    the constraint gate means a read-only refusal is itself audited as a denial. Skipped entirely
 *    when the caller supplies no `toolAttemptAudit` — see {@link AssistantToolExecutorDeps}'s own doc.
 * 4. `withToolFailureRecovery` — outermost, so the remedy call and the retry it can make each land as
 *    their own audited attempt row. It also stays OUTSIDE the per-attempt observation decorator, so
 *    each attempt is its own operation and its own record, and the outer result is the final
 *    attempt's, carrying that attempt's id. The opposite order would collapse all three into the one outer
 *    "completed" row the audit records for the call the transport actually made, losing the remedy
 *    tool's own attempt from the trail entirely.
 *
 * Composed the SAME way for both of the host's tool-dispatch surfaces: the agent daemon's delegated-tool
 * route and BYOK's `byok-tool-surface.ts` (as of 2026-09-06 — previously BYOK hand-assembled its own
 * second copy of this stack that never wrapped `withReadOnlyToolConstraint`, so a decorator known to
 * apply to "every read-only gateway" in fact applied to only one of the two; see that file's own
 * `executor` construction for the call site).
 *
 * Architectural role: `src/assistant` composition-layer adapter. Takes its collaborators as
 * arguments and constructs no policy, sink, or registry of its own.
 */
import { createToolExecutor } from '../tool-executor.js';
import { type CreateToolExecutorOptions, type ToolExecutor, type ToolExecutionResult, type PrepareToolGuidance, type ToolOutputValidation } from '../tool-executor-types.js';
import type { ToolRegistry } from "@jini-ai/core";
import { isNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ToolAttemptAuditSink } from "../core/tool-audit.js";
import type { SurfaceExchangeStore } from "../surface-exchanges.js";
import { withReadOnlyToolConstraint } from "../core/read-only-tools.js";
import { withToolAttemptAudit } from "../core/tool-audit.js";
import { withToolFailureRecovery, type ToolFailureRecoveryDeps } from "./recovery.js";
import { withRedactedToolFailures, redactFailedResult, type RedactedToolFailuresDeps } from "./redaction.js";
import { recordedToolIncident } from "../core/tool-incident.js";
import { readToolErrorId } from "../core/tool-error-id.js";
import { withSurfaceExchangeLifetime } from './surface-lifetime.js';
import { settleReportedNestedFailure, toolCallLabel, withToolCallObservability, type IsRegisteredTool } from "./observability.js";

export interface AssistantToolExecutorDeps extends Omit<ToolFailureRecoveryDeps, "registry"> {
  readonly registry: ToolRegistry;
  readonly prepareGuidance?: PrepareToolGuidance;
  /** Host-bound output validator and mode; omitted leaves every output unchecked. */
  readonly outputValidation?: ToolOutputValidation;
  /** The person's "delete without asking" setting; see `CreateToolExecutorOptions`. */
  readonly deletesWithoutAsking?: CreateToolExecutorOptions['deletesWithoutAsking'];
  readonly surfaceExchanges: SurfaceExchangeStore;
  readonly newExecutionId: () => string;
  /** Optional sink is a real supported configuration; never require a dummy observer. */
  readonly toolAttemptAudit?: { readonly sink: ToolAttemptAuditSink; readonly workspaceId: string; readonly now: () => string; readonly newAttemptId: () => string; readonly onSinkError?: (error: unknown) => void };
  readonly toolFailures: RedactedToolFailuresDeps;
  /** The host's one reporter; every tool incident (decorated or nested) is recorded through it. */
  readonly reporter: Pick<ErrorReporter, "record">;
  readonly observability?: ObservabilityPort;
  readonly observabilityEnabled?: () => boolean;
}

/** The audit wrapper's options: only an error sink the caller actually supplied. */
function auditOptions(audit: NonNullable<AssistantToolExecutorDeps['toolAttemptAudit']>): { onSinkError?: (error: unknown) => void } {
  return audit.onSinkError ? { onSinkError: audit.onSinkError } : {};
}

/** A nested failure: redacted and minted here, then recorded once, because a nested call goes to the
 * bare executor and never passes the observation decorator that records every other failure. */
function redactAndReportNested({ result, toolId, runId, deps, isRegisteredTool }: { result: ToolExecutionResult; toolId: string; runId: string; deps: AssistantToolExecutorDeps; isRegisteredTool: IsRegisteredTool }): ToolExecutionResult {
  if (result.status !== 'failed' || result.errorKind !== 'internal' || recordedToolIncident({ result }) !== undefined) return result;
  const redacted = redactFailedResult({ result, toolId, deps: deps.toolFailures });
  return settleReportedNestedFailure({ reporter: deps.reporter, result: redacted, attributes: { "tool.id": toolCallLabel({ toolId }, { isRegisteredTool }), "agent.run.id": runId } });
}

/** One registry and innermost read-only gate protect original, remedy and retry alike.
 * Redaction precedes observation; recovery is outermost so each actual attempt is audited.
 * @complexity O(1) composition; each decorator owns its runtime cost.
 */
export function createAssistantToolExecutor(deps: AssistantToolExecutorDeps, _optional = {}): ToolExecutor {
  const isRegisteredTool: IsRegisteredTool = ({ toolId }) => deps.registry.has({ toolId });
  const guarded = withReadOnlyToolConstraint({ inner: createToolExecutor({ registry: deps.registry }, {
    ...(deps.prepareGuidance ? { prepareGuidance: deps.prepareGuidance } : {}),
    ...(deps.outputValidation ? { outputValidation: deps.outputValidation } : {}),
    ...(deps.deletesWithoutAsking ? { deletesWithoutAsking: deps.deletesWithoutAsking } : {}),
    settleNestedFailure: ({ result, toolId, runId }) => redactAndReportNested({ result, toolId, runId, deps, isRegisteredTool }),
  }),
    registry: deps.registry, idGenerator: { newId: deps.newExecutionId }, messages: deps.readOnlyMessages }, {});
  const redacted = withRedactedToolFailures({ inner: guarded, ...deps.toolFailures }, {});
  // Installed whether or not telemetry is on: recording must not depend on tracing. The singleton
  // no-op port only means "no spans", so it is passed as no observability at all.
  const spans = deps.observability && !isNoopObservabilityPort(deps.observability) ? deps.observability : undefined;
  const observed = withToolCallObservability({ inner: redacted, reporter: deps.reporter, ...(spans ? { observability: spans } : {}) }, {
    isRegisteredTool,
    ...(deps.observabilityEnabled ? { observabilityEnabled: deps.observabilityEnabled } : {}),
  });
  const audited = deps.toolAttemptAudit
    ? withToolAttemptAudit({ inner: observed, ...deps.toolAttemptAudit, readErrorId: readToolErrorId }, auditOptions(deps.toolAttemptAudit))
    : observed;
  return withSurfaceExchangeLifetime({ inner: withToolFailureRecovery({ ...deps, inner: audited }, {}) });
}
