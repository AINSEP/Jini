import { readAssistantApprovalCopy, type AssistantApprovalCopy } from '@jini-ai/core';
import { CORE_ERROR_SENTENCES, interpolateSentence } from '@jini-ai/core/errors/sentences';
import { RecordVersionConflictError, VERSION_CONFLICT_CODE } from '@jini-ai/core/optimistic-concurrency';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { formatIncidentCopy } from '@jini-ai/core/errors/reporter';
import { handlerErrorKind, permissionRefusalMessage, settledPermissionRefusal } from '../tool-permission-refusal.js';
import { isToolIncidentId, recordedToolIncident, ReportedToolError } from '../core/tool-incident.js';
import { APPROVAL_TIMEOUT_MESSAGE } from '../tool-executor-approval.js';
import type { DelegatedResultCorrelation } from '../delegated-result-correlation.js';
import type { CreateDelegatedToolBridgeOptions } from '../delegated-tool-bridge.js';
import { toolOperationDenied } from './tool-operation-denied.js';
import { nonEmptyString } from '@jini-ai/core/contracts/agents/proxy-provider-kit';
import { isNonArrayRecord } from '@jini-ai/core/records';
import type { Logger } from '@jini-ai/core/primitives';
/**
 * @module delegated-tools
 *
 * `POST /api/delegated-tool-calls` — the daemon-side half of gap 3's MCP-callback continuation
 * transport spike (see `070311a07^:packages/daemon/source-map.md`'s "run/chat orchestration gap 3, part 1"
 * addition and this package's own dated section in `archived provenance ledger`). The swarm-consensus Final
 * Recommendation asked for exactly this round trip: "inject the already-shipped MCP host into
 * one MCP-capable CLI's launch config, prove a tool round-trip through the existing
 * `delegated-tool-bridge.ts`." This route is that round trip's daemon-side half — an MCP server
 * subprocess spawned alongside a `claude` run (`packages/mcp/src/bin/serve.ts`, injected via
 * `packages/daemon/src/agent-executor.ts`'s optional `mcpJsonInjection` config) calls back into
 * the daemon over loopback HTTP (`packages/mcp/src/server/daemon-client.ts`) with
 * `{runId, toolUseId, toolId, input}`; this route decodes that request and calls the
 * already-shipped, already-tested `createDelegatedToolBridge`
 * (`packages/daemon/src/delegated-tool-bridge.ts`), which is the ONLY execution path from here:
 * every injected byte still routes through `ToolExecutor`'s deny-by-default gate — no parallel
 * authorization mechanism is introduced by this route.
 *
 * `resolvePrincipal` is host-owned and has no default (mirrors gap 3's own resolved
 * human-in-the-loop answer — an explicit host-supplied allowlist/policy, never an invented
 * mechanism): whatever `Principal` a host resolves for a given delegated-tool-call request is
 * exactly what flows into `ToolExecutor.execute`'s own `ToolPolicy.authorize`/
 * `ExecutionDelegate` gates. This route does not itself decide who is allowed to do what — it
 * only decides *which run* a request may act against (an unknown or not-yet-started `runId` is
 * rejected with `404` before the bridge is ever invoked, same precedent as `runs.ts`'s
 * `runCancelRoute`).
 */
import { randomUUID } from 'node:crypto';
import { createApiError, readDelegatedOperationReceipt, type DelegatedOperationReceipt, type RunCancelRequest } from '@jini-ai/protocol';
import { batchOutcomeFor, CommandInvocationError, ToolInputError, type InvocationKey, type Principal, type ToolRegistry } from '@jini-ai/core';
import { createDelegatedToolBridge, type RunLifecycle, type ToolExecutionResult, type ToolExecutor } from '../index.js';
import type { DaemonRouteHost } from './route-host.js';
import { INACTIVITY_WATCHDOG_CANCEL_REASON } from '../run-lifecycle-timers.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';
import {
  withHostReporter,
  ClientFacingError,
  defineJsonRoute,
  markOwnedRouteAnswer,
  err,
  ok,
  validationError,
  type ReportRouteInternalError,
  type Result,
  type RouteInputContext,
} from '@jini-ai/core/contracts/server';
import { authorizeRunBearer, type RunScopedCallerResolver } from '../run-credentials.js';
import * as readOnlyTools from '../core/read-only-tools.js';
import { SCOPED_TOOL_MISS } from './tool-catalog.js';
import { resolveToolTarget, unknownToolDetails, unknownToolMessage } from '../core/tool-target.js';
import { withValidationGuidance } from './validation-guidance.js';
import type { ToolFamilyPort } from '../core/tool-family.js';
import type { DelegatedToolErrorDisclosureResult } from '../tool-recovery/redaction.js';
import { TOOL_ERROR_ID_PATTERN } from '../core/tool-error-id.js';

export interface DelegatedToolExecuteRequest {
  readonly assistantApproval?: AssistantApprovalCopy;
  readonly runId: string;
  readonly toolUseId: string;
  readonly operationId?: string;
  /** Caller supplied an idempotency key, without requiring a registered host-operation receipt. */
  readonly allowPlainOperationResult?: true;
  readonly toolId: string;
  /** Continue discovery on a family id using the previous response's nextCursor. */
  readonly familyCursor?: number;
  readonly input?: unknown;
  /**
   * When `true`, the call is refused unless `toolId`'s registration declares itself read-only
   * (`@jini-ai/core`'s `isReadOnlyTool`). Set by a caller that has already promised ITS own caller
   * that the surface only reads — `@jini-ai/mcp`'s `execute_readonly_delegated_tool`, whose
   * `readOnlyHint: true` annotation is exactly such a promise.
   *
   * The constraint is enforced HERE rather than in the calling process because only this side can
   * resolve a tool id against the live `ToolRegistry`. A caller-side check would be a claim; this
   * is the fact.
   *
   * Omitted means unconstrained, which is what every existing caller sends — the original
   * `execute_delegated_tool` path is untouched by this field's existence.
   */
  readonly requireReadOnly?: boolean;
}

export interface DelegatedToolExecuteResponse {
  /** Present for a host operation; this is its outcome, not the callback's settlement status. */
  readonly operation?: DelegatedOperationReceipt;
  readonly result: Omit<ToolExecutionResult, 'status'> & {
    readonly status: ToolExecutionResult['status'] | 'partial_failure' | 'error';
    readonly outcome?: 'completed' | 'partial_failure' | 'error';
    readonly isError?: true;
  };
}

/**
 * Diagnostic detail for an internal-error response the public API deliberately does not
 * disclose (SEC-005), matching `runs.ts`'s `RunInternalErrorContext` precedent: a thrown
 * `ToolExecutor`/registry failure can embed tool-handler internals no HTTP caller should see.
 */
export interface DelegatedToolsInternalErrorContext {
  readonly source: 'delegated-tool-execute' | 'resolve-principal';
  /** Optional host-loaded recovery facts; the host describer must redact these as usual. */
  readonly recoveryMessage?: string;
  readonly runId: string;
  readonly toolId: string;
  readonly error: unknown;
  /**
   * The settled status when the failure is a `ToolExecutionResult` this route will not show as-is
   * (`timed-out`, `cancelled`, or a `failed` the host did not mark model-safe); absent when `error`
   * is a thrown exception. Lets a host word a timeout differently from a crash without parsing
   * `error`, which for a settled result is only `result.error ?? result.status`.
   */
  readonly status?: 'timed-out' | 'cancelled' | 'failed';
  /**
   * The id this daemon's own tool stack stamped on the settled result (`readToolErrorId`), which it
   * already recorded under. Set only from the in-process result, never from the request; absent for a throw.
   */
  readonly errorId?: string;
}

export interface DelegatedToolsHttpDeps {
  /** Authenticated per-call identity for an in-process native command mount. */
  readonly commandInvocation?: Omit<InvocationKey, 'tool'>;
  /** The same negotiated digest store supplied to the run lifecycle and agent executor. */
  readonly delegatedResultCorrelation?: DelegatedResultCorrelation;
  readonly resolveRunScope?: CreateDelegatedToolBridgeOptions['resolveRunScope'];
  /** One bounded read after an interrupted call, for hosts whose jobs live in another process.
   * Must authorize with the supplied principal, never execute a write/retry, and impose its own
   * deadline. A throw is contained; absent facts remain unknown. No calls on the success path.
   */
  readonly recoverInterruptedTool?: (required: { principal: Principal; runId: string; toolId: string; result: ToolExecutionResult }) => Promise<string | undefined>;
  /**
   * Redacts {@link recoverInterruptedTool}'s facts for a call that Stop (or the end of the run) cancelled.
   * That is not a fault, so the answer does not go through {@link describeInternalError}, which records one.
   * Omitted, the describer's words are used when there is a describer; otherwise the facts stay off the wire.
   */
  readonly redactRecoveryMessage?: (required: { text: string }) => string;
  readonly lifecycle: RunLifecycle;
  readonly toolExecutor: ToolExecutor;
  /** Host-owned: resolves the `Principal` a given delegated-tool-call request executes as. Mandatory — see module doc; there is no safe default identity this package could assume on a host's behalf. */
  readonly resolvePrincipal: (requiredArgs: { readonly request: DelegatedToolExecuteRequest }) => Principal | Promise<Principal>;
  /** Required for direct handlers; {@link delegatedToolRoutes} binds the host's reporter. */
  readonly reportInternalError: ReportRouteInternalError;
  /**
   * The same `ToolRegistry` `deps.toolExecutor` was built over, supplied so a
   * {@link DelegatedToolExecuteRequest.requireReadOnly} call can be checked against the descriptor
   * that will actually run. Descriptors only — this route never gains a way to reach a handler.
   *
   * Optional so that mounting this route stays a non-breaking one-liner for every host that
   * predates the constraint. A host that omits it does not get a WEAKER gate: a `requireReadOnly`
   * call it cannot verify is refused outright (the configured refusal message), never
   * waived. Unconstrained calls behave identically with or without it.
   */
  readonly toolRegistry?: Pick<ToolRegistry, 'list'>;
  /** A run-scoped registry must not return suggestions on a miss. */
  readonly scopedRegistry?: boolean;
  /**
   * Host opt-in: names the groups of tools the host's ids belong to (an id that is a prefix of many tools, not
   * a tool). When the request names an id the registry does not hold and this port knows it as a group, the
   * `404 UNKNOWN_TOOL` says so and carries `details.family`: the members and selector this route's own registry
   * holds. Nothing is executed or rerouted here: the caller picks one member and sends an ordinary request for it,
   * so every host gate keyed on the tool id still sees the concrete id. Omitted (the default), no id is a group.
   * Needs `toolRegistry`; without one the route decides nothing about the target.
   */
  readonly toolFamilies?: ToolFamilyPort;
  /**
   * Host opt-in: returns `true` for a `failed` result whose `error` text the HOST has already made
   * safe to show the model — secret values blanked, an error id minted — so this route answers it
   * with `422 TOOL_EXECUTION_FAILED` carrying that text, not the SEC-005-redacted 500. The model then
   * sees why the tool failed (e.g. "no frontend is bound…") instead of an opaque INTERNAL_ERROR.
   *
   * Only consulted for `status: 'failed'` with a non-empty `error`; every other outcome, and every
   * failure it returns `false` for, keeps the existing mapping. Omitted (the default), nothing
   * changes — a host that has no redaction layer must not wire this, because this route does no
   * redaction of its own on this path.
   */
  readonly isModelSafeToolFailure?: ({ result }: { result: ToolExecutionResult }) => boolean;
  /**
   * Host opt-in: the model-safe text to send in place of the default {@link DELEGATED_TOOL_FAULT_MESSAGE} for every
   * failure this route would otherwise answer with the SEC-005-redacted `500 INTERNAL_ERROR` — a
   * thrown executor infrastructure failure, a throwing `resolvePrincipal`, `timed-out`,
   * `cancelled`, and a `failed` result `isModelSafeToolFailure` did not vouch for. Without it, those
   * reach the model as a bare "INTERNAL_ERROR" it can neither act on nor report.
   *
   * The describer owns the incident: it returns the id it recorded under (or the trusted stamped
   * `context.errorId` it reused) with the words, and the response is `500 INTERNAL_ERROR` with
   * `requestId` = that id and `message` = those words. Returning `undefined` (or a result without an
   * id and words) keeps the generic fallback, and so does a describer that throws — a broken describer
   * can never turn a 500 into a leak or a crash. The host owns redaction here exactly as for
   * `isModelSafeToolFailure`: this route sends the returned text verbatim.
   */
  readonly describeInternalError?: (context: DelegatedToolsInternalErrorContext) => DelegatedToolErrorDisclosureResult | undefined;
  /** Host-scoped logger for the one fixed warning when `describeInternalError` throws. Omitted, the breach is silent: there is no console fallback. */
  readonly logger?: Pick<Logger, 'warn'>;
}

/** Route preflight shares the same registration decision as nested dispatch. */
function checkReadOnlyConstraint(
  deps: DelegatedToolsHttpDeps,
  input: DelegatedToolExecuteRequest,
): ReturnType<typeof createApiError> | null {
  if (input.requireReadOnly !== true) return null;
  const refusal = readOnlyTools.checkReadOnlyTool({
    toolId: input.toolId, registry: deps.toolRegistry, messages: readOnlyTools.defaultDaemonMessages.readOnly,
  });
  if (refusal === null) return null;
  return createApiError({ code: 'TOOL_OPERATION_DENIED', message: refusal });
}

/**
 * The one answer to a tool id the route's registry does not hold, on both gateways: `404 UNKNOWN_TOOL`
 * with the closest names for unscoped registries only. A route mounted without a
 * `toolRegistry` has nothing to decide with: the unconstrained gateway leaves the decision to the
 * executor (as before), and the read-only gateway refuses as unverifiable in the check after this one.
 */
function checkToolTarget(
  deps: DelegatedToolsHttpDeps,
  input: DelegatedToolExecuteRequest,
): ReturnType<typeof createApiError> | null {
  if (deps.toolRegistry === undefined) return familyContinuationRefusal(input.familyCursor);
  const registry = deps.toolRegistry;
  // Do not consult a global family resolver for a scoped id, even to build recovery advice.
  if (deps.scopedRegistry) {
    const continuationRefusal = familyContinuationRefusal(input.familyCursor);
    if (continuationRefusal !== null) return continuationRefusal;
    return registry.list({}).some(tool => tool.id === input.toolId)
      ? null : createApiError({ code: 'UNKNOWN_TOOL', message: SCOPED_TOOL_MISS });
  }
  const target = resolveToolTarget({ toolId: input.toolId, input: input.input, registry }, { familyCursor: input.familyCursor ?? 0, ...(deps.toolFamilies === undefined ? {} : { families: deps.toolFamilies }) });
  if (target.kind === 'tool') return familyContinuationRefusal(input.familyCursor);
  const details = unknownToolDetails({ target });
  return createApiError({ code: 'UNKNOWN_TOOL', message: unknownToolMessage({ target }, { familyCursor: input.familyCursor ?? 0 }) }, details === undefined ? {} : { details });
}

function familyContinuationRefusal(cursor: number | undefined): ReturnType<typeof createApiError> | null {
  // A continuation must remain a discovery request when registry contents change.
  return cursor === undefined ? null : validationError({ message: 'familyCursor requires a visible tool group id' });
}

/** The gates that read descriptors only, in their one order: the target decision, then the read-only constraint. */
function checkToolGates(
  deps: DelegatedToolsHttpDeps,
  input: DelegatedToolExecuteRequest,
): ReturnType<typeof createApiError> | null {
  return checkToolTarget(deps, input) ?? checkReadOnlyConstraint(deps, input);
}

/** Plain words for a server fault behind a tool call: the model reads them, so they say what to do next. */
const DELEGATED_TOOL_FAULT_MESSAGE = 'The tool could not run because of a server fault. Do not retry the same call; tell the user to copy the request ID and report this problem.';

/** The fixed words logged when the describer throws: never its error, which may carry what it exists to hide. */
const DESCRIBER_BREACH_WARNING = '[@jini-ai/daemon] describeInternalError threw; the delegated route answered with its fallback words.';

/** Read by the model: the call did not finish on purpose, but it may already have changed something. */
const STOPPED_RUN_MESSAGE = 'The run was stopped before this tool call finished. Check the current state before repeating it.';

/** One fixed warning through the host's logger. No console fallback: a global sink would bypass the host's scoped logger. */
function warnDescriberBreach(deps: DelegatedToolsHttpDeps): void {
  try {
    deps.logger?.warn({ message: DESCRIBER_BREACH_WARNING });
  } catch {
    // A broken logger must not change the answer the caller gets.
  }
}

function isDisclosure(value: unknown): value is DelegatedToolErrorDisclosureResult {
  const disclosure = { value };
  return isNonArrayRecord(disclosure) && typeof disclosure.value['errorId'] === 'string' && disclosure.value['errorId'].length > 0 && typeof disclosure.value['message'] === 'string' && disclosure.value['message'].length > 0;
}

/**
 * The host's {@link DelegatedToolsHttpDeps.describeInternalError} text for `context` (its id and words), or `undefined`
 * when there is no describer, it declines (`undefined`, `''` words or no id), or it throws.
 *
 * @complexity O(1) plus the describer's own cost.
 */
function describeSafely(deps: DelegatedToolsHttpDeps, context: DelegatedToolsInternalErrorContext): DelegatedToolErrorDisclosureResult | undefined {
  if (deps.describeInternalError === undefined) return undefined;
  try {
    const described = deps.describeInternalError(context);
    return isDisclosure(described) ? described : undefined;
  } catch {
    warnDescriberBreach(deps);
    return undefined;
  }
}

/** The stamped id when it is well formed. Trusted, and reused without writing, because this route sets it
 * only from the result its own in-process executor returned, which recorded under it; never from the request. */
function trustedStampedId(context: DelegatedToolsInternalErrorContext): string | undefined {
  return context.errorId !== undefined && TOOL_ERROR_ID_PATTERN.test(context.errorId) ? context.errorId : undefined;
}

/**
 * Logs the real failure through the incident owner and returns plain words with the request ID (SEC-005:
 * never the raw exception). One incident, one id: the describer's id and words; else the trusted stamped
 * id with the generic words (no second write); else the host's `reportInternalError`, called once.
 *
 * Which failure `reportInternalError` reports: everything in its context except the minted `correlationId`,
 * and since that field no longer exists (the incident id is the reporter's own), that is the whole context.
 */
function reportInternalError({ deps, report }: { readonly deps: DelegatedToolsHttpDeps; readonly report: DelegatedToolsInternalErrorContext }, _optional: Record<string, never> = {}): ReturnType<typeof createApiError> {
  // The executor owns this receipt. Give the describer the reference so it can reuse the original incident.
  const context = report.error instanceof ReportedToolError ? { ...report, errorId: report.error.errorId } : report;
  const described = describeSafely(deps, context);
  if (described !== undefined) return recorded(createApiError({ code: 'INTERNAL_ERROR', message: described.message }, { requestId: described.errorId }));
  const stamped = trustedStampedId(context);
  // The same words and id shape the reporter-mode `reportInternalError` gives, without its second write.
  if (stamped !== undefined) return recorded(createApiError({ code: 'INTERNAL_ERROR', message: `${DELEGATED_TOOL_FAULT_MESSAGE} (error ${stamped})` }, { requestId: stamped }));
  // Exceptions can echo credentials: the default line prints class and code only; the host sink gets the original.
  return deps.reportInternalError<DelegatedToolsInternalErrorContext>({ report, logSource: report.source, message: DELEGATED_TOOL_FAULT_MESSAGE });
}

/** Marks an answer whose fault already has its incident, so the route adapter does not record a second one. */
function recorded(answer: ReturnType<typeof createApiError>): ReturnType<typeof createApiError> {
  return markOwnedRouteAnswer({ answer, outcome: 'incident' });
}

/** The in-process stamped id of a settled result, spread-ready so an unstamped result adds no field. */
function stampedIdOf(result: ToolExecutionResult): { readonly errorId?: string } {
  const errorId = recordedToolIncident({ result });
  return errorId === undefined ? {} : { errorId };
}

function parseDelegatedToolExecute(input: RouteInputContext): Result<DelegatedToolExecuteRequest> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });

  const runId = nonEmptyString({ value: bodyRecord.value.runId });
  if (runId === null) {
    return err({ error: validationError({ message: 'runId must be a non-empty string' }, { issues: [{ path: 'runId', message: 'required non-empty string' }] }) });
  }
  const toolUseId = nonEmptyString({ value: bodyRecord.value.toolUseId });
  if (toolUseId === null) {
    return err({ error: validationError({ message: 'toolUseId must be a non-empty string' }, { issues: [{ path: 'toolUseId', message: 'required non-empty string' }] }) });
  }
  const toolId = nonEmptyString({ value: bodyRecord.value.toolId });
  if (toolId === null) {
    return err({ error: validationError({ message: 'toolId must be a non-empty string' }, { issues: [{ path: 'toolId', message: 'required non-empty string' }] }) });
  }
  const rawOperationId = bodyRecord.value.operationId;
  const operationId = nonEmptyString({ value: rawOperationId });
  if (rawOperationId !== undefined && operationId === null) {
    return err({ error: validationError({ message: 'operationId must be a non-empty string when supplied' }) });
  }
  const familyCursor = bodyRecord.value.familyCursor;
  // Only offsets emitted by the family pager are valid continuation inputs.
  if (familyCursor !== undefined && !isFamilyCursor(familyCursor)) {
    return err({ error: validationError({ message: 'familyCursor must be a positive safe integer' }) });
  }
  const flags = delegatedExecuteFlags({ body: bodyRecord.value, operationId });
  const continuation = familyCursor === undefined ? {} : { familyCursor };
  return ok({ value: { runId, toolUseId, toolId, input: bodyRecord.value.input, ...flags, ...continuation,
    ...delegatedApprovalCopy(bodyRecord.value.assistantApproval),
  } });
}

function delegatedApprovalCopy(value: unknown) {
  const assistantApproval = readAssistantApprovalCopy({ value });
  return assistantApproval ? { assistantApproval } : {};
}

function isFamilyCursor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function delegatedExecuteFlags(
  { body, operationId }: { body: Record<string, unknown>; operationId: string | null },
): Pick<DelegatedToolExecuteRequest, 'requireReadOnly' | 'operationId' | 'allowPlainOperationResult'> {
  // Spread-in rather than always-present so an unconstrained body parses to exactly the object it
  // parsed to before this field existed — the existing gateway's request shape is byte-identical,
  // which is what the "additive only" constraint means at the wire.
  //
  // Only a literal `true` arms the constraint. Anything else (absent, `false`, a truthy string) is
  // "unconstrained", never a parse error: this field can only ever TIGHTEN a call, so a malformed
  // value that fell through to the normal gateway is the same outcome as not sending it at all.
  const requireReadOnly = body['requireReadOnly'] === true ? { requireReadOnly: true as const } : {};
  return { ...requireReadOnly, ...(operationId === null ? {} : { operationId, ...(body.allowPlainOperationResult === true ? { allowPlainOperationResult: true } : {}) }) };
}

function codedPaymentFailure({ errorCode, error }: ToolExecutionResult) {
  // The native executor supplies these public payment refusal codes and their exact text.
  return errorCode && error ? { errorCode, error } : undefined;
}

function delegatedDenial(result: ToolExecutionResult & { status: 'denied' | 'confirmation-denied' }) {
  const payment = codedPaymentFailure(result);
  return payment ? err({ error: createApiError({ code: payment.errorCode, message: payment.error }) })
    : toolOperationDenied({ status: result.status });
}

/**
 * Maps a settled `ToolExecutionResult` to the wire `Result` — the same status mapping
 * `db-ops.ts`'s `toolResultToApiResult` establishes for this identical `ToolExecutionResult`
 * union: `completed` → `200 {result}`; a batch with failed items carries
 * `partial_failure` or `error` plus its per-item output and isError. Other states map as follows:
 * `denied`/`confirmation-denied` → `403 TOOL_OPERATION_DENIED`, `timed-out`/`cancelled` → a
 * SEC-005-redacted `500 INTERNAL_ERROR` (the real status/error goes to the injected `reportInternalError`, never the
 * wire — unless the host supplies `deps.describeInternalError`, whose text then replaces the generic
 * message on every redacted 500 below). A `cancelled` result caused by Stop, or by a run that ended
 * as cancelled or succeeded, never reaches this function: see {@link stoppedRunResult}.
 *
 * `failed` is mapped by `result.errorKind`. A typed permission refusal is `403 FORBIDDEN` and
 * carries the required permission when available. `'validation'` means the CALLER's
 * input was the problem — a wrong/missing/malformed field name, a `themeId` that doesn't exist, a
 * path escaping its theme — so it is reported as a real `400 BAD_REQUEST` carrying the handler's own
 * actionable message (the same one a model reads to retry correctly), not redacted. Everything else
 * (`'internal'`, or no `errorKind` at all — e.g. an older `ToolExecutor` build) stays the SEC-005
 * redacted 500 path, because a handler that threw for a reason OTHER than "your input was bad" can
 * embed exactly the kind of internal detail that path exists to keep off the wire — unless the host
 * vouches for this exact result via `deps.isModelSafeToolFailure` (it has already redacted the text
 * itself), in which case it is a `422 TOOL_EXECUTION_FAILED` carrying the host's text verbatim.
 */
function toolExecutionResultToApiResult(
  deps: DelegatedToolsHttpDeps,
  { runId, toolId, result, recoveryMessage }: { readonly runId: string; readonly toolId: string; readonly result: ToolExecutionResult; readonly recoveryMessage?: string },
): Result<DelegatedToolExecuteResponse> {
  switch (result.status) {
    case 'completed': {
      const outcome = batchOutcomeFor({ output: result.output });
      return ok({ value: { result: outcome === undefined || outcome === 'completed' ? result
        : { ...result, status: outcome, outcome, isError: true } } });
    }
    case 'denied':
    case 'confirmation-denied':
      return delegatedDenial({ ...result, status: result.status });
    case 'timed-out':
    case 'cancelled':
      return err({ error: reportInternalError({ deps, report: { source: 'delegated-tool-execute', error: result.status, runId, toolId, ...(recoveryMessage ? { recoveryMessage } : {}), status: result.status, ...stampedIdOf(result) } }) });
    case 'failed':
      return err({ error: failedResultToApiError(deps, { runId, toolId, result }) });
    // Every status is handled; adding one must add its mapping above.
    default: return result.status satisfies never;
  }
}

/** Whether the whole run was stopped, not only this one call: a stop was requested, or the run ended as
 * cancelled or succeeded. Right after Stop the run is usually not terminal yet, so a pending cancel
 * request counts too. The inactivity watchdog ends a hung run through the same request, so its reason
 * does not count, even if the run's driver then closes the run as cancelled: a hung run keeps the record
 * of which tool hung. Only a run the watchdog closed as succeeded (the answer was already in) is exempt. */
async function isRunStopped({ lifecycle, runId }: { readonly lifecycle: RunLifecycle; readonly runId: string }): Promise<boolean> {
  const run = await lifecycle.get({ runId });
  if (run === undefined) return false;
  const requests: RunCancelRequest[] = [];
  // A request made before this subscription is replayed at once, so subscribing and leaving reads it.
  lifecycle.onCancelRequested({ runId, listener: (request) => { requests.push(request); } })();
  if (requests.some((request) => request.reason === INACTIVITY_WATCHDOG_CANCEL_REASON)) return run.state === 'succeeded';
  return requests.length > 0 || run.state === 'cancelled' || run.state === 'succeeded';
}

/** Recovery facts are host data: only words that passed the host's redaction may reach the wire. */
function redactedRecoveryFacts(deps: DelegatedToolsHttpDeps, context: DelegatedToolsInternalErrorContext & { readonly recoveryMessage: string }): string | undefined {
  if (deps.redactRecoveryMessage !== undefined) return deps.redactRecoveryMessage({ text: context.recoveryMessage });
  return describeSafely(deps, context)?.message;
}

/**
 * A cancellation caused by Stop, or by the run ending as cancelled or succeeded, is expected and not a
 * server fault: no incident, and a `409` that the tool server passes on as a plain refusal. Every other
 * result, including a cancellation while the run goes on or in a run that failed, returns `undefined`
 * and keeps its usual mapping.
 */
async function stoppedRunResult(
  deps: DelegatedToolsHttpDeps,
  { runId, toolId, result, recoveryMessage }: { readonly runId: string; readonly toolId: string; readonly result: ToolExecutionResult; readonly recoveryMessage: string | undefined },
): Promise<Result<DelegatedToolExecuteResponse> | undefined> {
  if (result.status !== 'cancelled' || !(await isRunStopped({ lifecycle: deps.lifecycle, runId }))) return undefined;
  const facts = recoveryMessage
    ? redactedRecoveryFacts(deps, { source: 'delegated-tool-execute', error: result.status, runId, toolId, recoveryMessage, status: result.status, ...stampedIdOf(result) })
    : undefined;
  return err({ error: createApiError({ code: 'CONFLICT', message: facts ? `${STOPPED_RUN_MESSAGE} ${facts}` : STOPPED_RUN_MESSAGE }) });
}

/** Existing domain adapters put their reviewed conflict code first in a ToolInputError. */
function delegatedVersionConflict(message: string, ids: { recordIds?: string[] }) {
  const match = /^(?:VERSION_CONFLICT|CONCURRENT_EDIT):\s*(.*)$/su.exec(message);
  if (!match) return undefined;
  return versionConflictReply(match[1]?.trim(), ids);
}

function versionConflictReply(whatChanged?: string, ids: { recordIds?: string[] } = {}) {
  const copy = CORE_ERROR_SENTENCES.codes[VERSION_CONFLICT_CODE]!;
  const message = whatChanged || interpolateSentence({ text: copy.message });
  const action = interpolateSentence({ text: copy.action });
  return createApiError({ code: 'CONFLICT', message }, { details: { kind: 'conflict', message, action, ...ids } });
}

function delegatedValidationError({ callerMessage, inputRecovery, recordIds }: { callerMessage: string | undefined } & Pick<ToolExecutionResult, 'inputRecovery' | 'recordIds'>) {
  const message = callerMessage ?? 'invalid tool input';
  const safeIds = ToolInputError.validateRecordIds(recordIds);
  const ids = safeIds ? { recordIds: [...safeIds] } : {};
  if (inputRecovery !== undefined) return createApiError({ code: 'BAD_REQUEST', message }, { details: { ...inputRecovery, ...ids } });
  return delegatedVersionConflict(message, ids)
    ?? createApiError({ code: 'BAD_REQUEST', message }, safeIds ? { details: ids } : {});
}

/** The `failed` arm of {@link toolExecutionResultToApiResult} — see its doc for the outcome mappings. */
function failedResultToApiError(
  deps: DelegatedToolsHttpDeps,
  { runId, toolId, result }: { readonly runId: string; readonly toolId: string; readonly result: ToolExecutionResult },
): ReturnType<typeof createApiError> {
  // Authorization refusals carry actionable permission text and require no incident or input advice.
  if (result.errorKind === 'forbidden') {
    return createApiError({ code: 'FORBIDDEN', message: settledPermissionRefusal(result).error });
  }
  if (result.errorKind === 'validation') return delegatedValidationError({ ...result, callerMessage: result.error });
  if (result.error && deps.isModelSafeToolFailure?.({ result }) === true) {
    const errorId = recordedToolIncident({ result });
    return createApiError({ code: 'TOOL_EXECUTION_FAILED', message: result.error }, errorId === undefined ? {} : { requestId: errorId });
  }
  return reportInternalError({ deps, report: { source: 'delegated-tool-execute', error: result.error ?? result.status, runId, toolId, status: 'failed', ...stampedIdOf(result) } });
}

/** Reuse the settlement owner's incident and expose only the fixed approval message. */
function approvalTimeoutResult(
  deps: DelegatedToolsHttpDeps,
  { runId, toolId, result }: { runId: string; toolId: string; result: ToolExecutionResult },
): Result<DelegatedToolExecuteResponse> {
  const id = recordedToolIncident({ result }) ?? deps.reportInternalError({
    report: { source: 'delegated-tool-execute', error: new Error(APPROVAL_TIMEOUT_MESSAGE), runId, toolId, status: 'timed-out' },
    logSource: 'Wait for tool approval', message: APPROVAL_TIMEOUT_MESSAGE,
  }, { incidentReference: true }).requestId;
  const reference = id && isToolIncidentId({ value: id }) ? id : undefined;
  const message = formatIncidentCopy({ message: APPROVAL_TIMEOUT_MESSAGE, reference });
  return err({ error: createApiError({ code: 'TOOL_APPROVAL_TIMEOUT', message }, reference ? { requestId: reference } : {}) });
}

/** Read host-owned recovery facts once after interruption. The host supplies the deadline and
 * permission-checked read; a failed read never replaces or retries the original operation.
 * @complexity One optional bounded read; no extra work on successful executions.
 */
async function toolExecutionResultWithRecovery(deps: DelegatedToolsHttpDeps, required: {
  principal: Principal; runId: string; toolId: string; result: ToolExecutionResult; operationId?: string | undefined; allowPlainOperationResult?: true | undefined;
}): Promise<Result<DelegatedToolExecuteResponse>> {
  const { principal, runId, toolId, result, operationId } = required;
  // Only an expired approval proves there was no effect to recover. Never expose a handler's text.
  if (result.status === 'timed-out' && result.approvalTimedOut === true) {
    return approvalTimeoutResult(deps, { runId, toolId, result });
  }
  if (operationId !== undefined) {
    const bound = operationResult(deps, { runId, toolId, operationId, result, allowPlainOperationResult: required.allowPlainOperationResult });
    if (bound) return bound;
  }
  let recoveryMessage: string | undefined;
  if (result.status === 'timed-out' || result.status === 'cancelled') {
    recoveryMessage = await orFallback({
      work: () => deps.recoverInterruptedTool?.({ principal, runId, toolId, result }),
      fallback: undefined, step: 'Recover interrupted tool',
    }, { observe: ({ error, step }) => {
      // A failed recovery read owns a separate incident. The original write is never replayed.
      deps.reportInternalError({ report: { source: 'delegated-tool-recovery', error, runId }, logSource: step, message: 'The tool outcome could not be checked.' });
    } });
  }
  return (await stoppedRunResult(deps, { runId, toolId, result, recoveryMessage }))
    ?? toolExecutionResultToApiResult(deps, { runId, toolId, result, ...(recoveryMessage ? { recoveryMessage } : {}) });
}

function deniedOperation(result: ToolExecutionResult & { status: 'denied' | 'confirmation-denied' }, operationId: string) {
  const { status, executionId } = result;
  const payment = codedPaymentFailure(result);
  return ok({ value: {
    result: { status, executionId, ...payment },
    operation: { status: 'denied' as const, operationId, ...(payment && { reason: payment.error }) },
  } });
}

function operationResult(
  deps: DelegatedToolsHttpDeps,
  { runId, toolId, operationId, result, allowPlainOperationResult }: { runId: string; toolId: string; operationId: string; result: ToolExecutionResult; allowPlainOperationResult?: true | undefined },
): Result<DelegatedToolExecuteResponse> | undefined {
  const { status, executionId } = result;
  if (status === 'denied' || status === 'confirmation-denied') {
    return deniedOperation({ ...result, status }, operationId);
  }
  // Operational failures still use the route's redaction and recovery.
  if (status !== 'completed') return undefined;
  const operation = readDelegatedOperationReceipt({ value: result.output, operationId });
  if (!operation) {
    const output = { value: result.output };
    if (allowPlainOperationResult && !resemblesOperationReceipt(output)) return undefined;
    // Callback settlement proves nothing about a missing or mismatched host operation.
    return err({ error: reportInternalError({ deps, report: {
      source: 'delegated-tool-execute', runId, toolId, error: new Error('The target did not return a receipt for the requested host operation.'),
    } }) });
  }
  return ok({ value: { result: { status, executionId }, operation } });
}

function resemblesOperationReceipt(output: { value: unknown }): boolean {
  return isNonArrayRecord(output) && typeof output.value.operationId === 'string' && typeof output.value.status === 'string';
}

function executeDelegatedCall(
  { deps, input, principal, toolExecutor }: { deps: DelegatedToolsHttpDeps; input: DelegatedToolExecuteRequest; principal: Principal; toolExecutor: ToolExecutor },
  { signal }: { signal?: AbortSignal | undefined } = {},
): Promise<ToolExecutionResult> {
  const bridge = createDelegatedToolBridge({ lifecycle: deps.lifecycle, toolExecutor }, deps);
  const { runId, toolUseId, toolId, operationId } = input;
  const identity = operationId === undefined ? {} : { operationId };
  // `signal` carries the caller's HTTP connection dropping — see core's
  // `jsonRoute`. The bridge already combines it with the run's own cancellation
  // (`DelegatedToolInvocation.signal`'s doc); this is the wire that was missing, not new
  // behaviour in the bridge or `ToolExecutor`.
  return bridge.execute({
    runId, toolUseId, toolId, principal, input: input.input, ...identity,
    ...(input.assistantApproval && { assistantApproval: input.assistantApproval }),
    // Keep replay authority out of the parsed HTTP request body.
    ...(deps.commandInvocation === undefined ? {} : { commandInvocation: deps.commandInvocation }),
    ...(signal !== undefined ? { signal } : {}),
  });
}

/**
 * `POST /api/delegated-tool-calls` — executes one delegated tool call against an already-started
 * run. Maps `ToolExecutionResult.status` to the HTTP response via `toolExecutionResultToApiResult`
 * above — mirroring `db-ops.ts`'s precedent for the identical status union rather than treating
 * every business outcome as a `200`. A `toolId` the route's `toolRegistry` does not hold answers
 * `404 UNKNOWN_TOOL` before anything else runs; without a `toolRegistry` the executor's `ToolInputError`
 * for an unregistered `toolId` still answers `400 BAD_REQUEST`. A genuinely unexpected throw (such as a race where the run
 * became terminal between this route's existence check and the bridge's first emitted event)
 * reaches the same SEC-005 redaction path.
 */
export const delegatedToolExecuteRoute = defineJsonRoute<
  DelegatedToolExecuteRequest,
  DelegatedToolExecuteResponse,
  DelegatedToolsHttpDeps
>({
  method: 'post', path: '/api/delegated-tool-calls', parse: parseDelegatedToolExecute, handle: async ({ input, deps }, { signal } = {}) => {
    const run = await deps.lifecycle.get({ runId: input.runId });
    if (run === undefined) {
      return err({ error: createApiError({ code: 'NOT_FOUND', message: `run "${input.runId}" was not found` }) });
    }

    // The target decision comes first and answers before any other gate: a tool id the registry does
    // not hold is a missing tool (404 UNKNOWN_TOOL), not a refused one.
    // Before `resolvePrincipal`, and long before the bridge: a refused call must cost nothing
    // downstream and must leave no trace of an execution that was never going to happen. It sits
    // after the run-existence check only so that a bad `runId` still answers 404 the way it always
    // did, regardless of the constraint.
    const refusal = checkToolGates(deps, input);
    if (refusal !== null) return err({ error: refusal });

    let principal: Principal;
    try {
      principal = await deps.resolvePrincipal({ request: input });
    } catch (error) {
      return err({ error: reportInternalError({ deps, report: { source: 'resolve-principal', error, runId: input.runId, toolId: input.toolId } }) });
    }

    // Attenuates the resolved principal itself for a `requireReadOnly` call, so the constraint
    // survives past this route: a consumer's own `ToolExecutor` composition may dispatch a tool id
    // one or more hops past the one checked above (a nested/recovery dispatch using this same
    // principal), and only the principal — not this request's `requireReadOnly` flag, which dies
    // at this function's return — reaches that far. See `constrainPrincipalToReadOnlyTools`'s own
    // doc. A no-op for every existing unconstrained caller.
    if (input.requireReadOnly === true) {
      principal = readOnlyTools.constrainPrincipalToReadOnlyTools({ principal });
    }

    // Composes the SAME enforcement decorator this package exports for a host's own use, here,
    // around whatever `ToolExecutor` the host supplied — a second, independent check of the OUTER
    // `toolId` `checkReadOnlyConstraint` already ran (never a WEAKER outcome than that check, only
    // ever redundant with it; see `withReadOnlyToolConstraint`'s own doc for why this alone cannot
    // close a nested dispatch a host's own inner decorator issues). Skipped entirely for an
    // unconstrained call so the pre-existing gateway's executor reference is untouched.
    const toolExecutor =
      input.requireReadOnly === true
        ? readOnlyTools.withReadOnlyToolConstraint({ inner: deps.toolExecutor, registry: deps.toolRegistry, messages: readOnlyTools.defaultDaemonMessages.readOnly, idGenerator: { newId: randomUUID } })
        : deps.toolExecutor;

    try {
      const result = await executeDelegatedCall({ deps, input, principal, toolExecutor }, { signal });
      const { runId, toolId, operationId } = input;
      const guided = withValidationGuidance({ result, toolId, input: input.input, registry: deps.toolRegistry });
      return toolExecutionResultWithRecovery(deps, { principal, runId, toolId, operationId, result: guided, allowPlainOperationResult: input.allowPlainOperationResult });
    } catch (error) {
      return err({ error: delegatedExecutionError({ deps, input, error }) });
    }
  }
}, { requireSameOrigin: true });

function delegatedExecutionError({ deps, input, error }: {
  deps: DelegatedToolsHttpDeps; input: DelegatedToolExecuteRequest; error: unknown;
}) {
  // These typed refusals contain no private binding fields and tell callers whether the ID is terminal.
  if (error instanceof CommandInvocationError) {
    return createApiError({ code: 'CONFLICT', message: error.message }, {
      details: { invocationCode: error.code, ...(error.reason === undefined ? {} : { reason: error.reason }) },
    });
  }
  if (handlerErrorKind({ error }) === 'forbidden') return createApiError({ code: 'FORBIDDEN', message: permissionRefusalMessage({ error }) });
  if (error instanceof RecordVersionConflictError) return versionConflictReply();
  if (error instanceof ToolInputError) return delegatedValidationError({ callerMessage: error.message, ...(error.recordIds ? { recordIds: error.recordIds } : {}) });
  return reportInternalError({ deps, report: { source: 'delegated-tool-execute', error, runId: input.runId, toolId: input.toolId } });
}

function authenticateDelegatedRun(
  { request, body, runScopedCallers }: { request: Request; body: unknown; runScopedCallers: RunScopedCallerResolver },
  _optional: Record<string, never> = {},
): undefined {
  const decision = authorizeRunBearer({ authorization: request.headers.get('authorization') ?? undefined, runScopedCallers }, { delegated: { body } });
  if (decision.allowed) return undefined;
  // Core's JSON route answers a ClientFacingError at its own status, so the refusal needs no host error port.
  throw new ClientFacingError({ apiError: { code: decision.status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN', message: decision.error } });
}

/**
 * Return the same-origin delegated route with the host's reporter.
 * @param required - The route dependencies and host.
 * @param optional - Run-only hosts can recheck the bearer and decoded body on the matched route.
 * They must also authenticate before their body parser. Standalone proxy hosts keep their existing gate.
 */
export function delegatedToolRoutes(
  { deps, host }: { readonly deps: Omit<DelegatedToolsHttpDeps, 'reportInternalError'>; readonly host: DaemonRouteHost },
  { runScopedCallers, toolsForRun }: { readonly runScopedCallers?: RunScopedCallerResolver; readonly toolsForRun?: (required: { runId: string }) => { registry: Pick<ToolRegistry, 'list'>; executor: ToolExecutor } } = {},
): DaemonRoute[] {
  const spec: typeof delegatedToolExecuteRoute = runScopedCallers === undefined ? delegatedToolExecuteRoute : {
    ...delegatedToolExecuteRoute,
    ports: {
      authenticate: ({ raw, request }) => authenticateDelegatedRun({ request, body: raw.body, runScopedCallers }),
    },
  };
  const scopedSpec: typeof spec = toolsForRun === undefined ? spec : {
    ...spec,
    handle: (args, options) => {
      const tools = toolsForRun({ runId: args.input.runId });
      // The reporter wrapper inherits the other host ports; a spread would silently discard them.
      return spec.handle({ ...args, deps: Object.assign(Object.create(args.deps) as DelegatedToolsHttpDeps, { toolRegistry: tools.registry, toolExecutor: tools.executor, scopedRegistry: true }) }, options);
    },
  };
  return [gatedJsonRoute({ spec: scopedSpec, deps: withHostReporter({ deps, host }), host })];
}
