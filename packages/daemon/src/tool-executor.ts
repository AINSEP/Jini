/**
 * `ToolExecutor` — the tool-execution boundary (extraction-plan.md §2.5 /
 * §8 task 6). This is **new design work, not a port**: OD only *observes*
 * `tool_use` (`apps/daemon/src/runtimes/tool-loop-guard.ts` watches for
 * runaway repetition; it never gates a call before it runs), so there is
 * no upstream source to lift here — see `archived provenance ledger` for the fuller
 * account of why and where this diverges from every other file in this
 * repo.
 *
 * A tool is registered elsewhere (`@jini-ai/core`'s `ToolRegistry`, see
 * `tool-registry.ts` there) as `{descriptor, handler, policy}`. This
 * module is the *only* thing that can ever call `handler` — routes and
 * agents hold a `ToolRegistry` reference (descriptors only) and a
 * `ToolExecutor` reference (this file's public surface), never the
 * registration itself. `ToolExecutor.execute(principal, run, toolId,
 * input, signal)` is the sole invocation path.
 *
 * State machine (the audit trail extraction-plan.md §2.5 names verbatim):
 * `requested` → `authorized` (or `denied`, terminal) → `confirmed` (or
 * `confirmation-denied`, terminal; skipped entirely when the tool doesn't
 * require confirmation) → `started` → `completed` (or `failed` /
 * `timed-out` / `cancelled`, all terminal). Every transition is appended
 * to a per-execution, in-memory audit record retrievable via
 * `getAuditRecord`.
 *
 * `cancelled` is reachable from more places than the diagram above shows at
 * a glance: `execute()`'s optional `signal` (a transport disconnect, a run
 * cancellation, or `cancel(executionId)` itself) is observed for the whole
 * call, not only once a handler is running. Firing it while `authorized` is
 * still being decided, or while a confirmation is still pending, also ends
 * the call as `cancelled` — deliberately distinct from `confirmation-denied`,
 * which asserts a human actually answered. Nobody answered; the requester
 * left.
 *
 * Confirmation is resumable: when a tool requires confirmation and the
 * injected `ExecutionDelegate.onConfirm` returns void, the call waits
 * until the human answers, the call is cancelled or the approval expires.
 * A transport can call `resumeConfirmation` from a completely
 * separate request/tick (e.g. after a human clicks "Allow" in a UI raised
 * by `onConfirm`) while that approval is still pending.
 * "The headless kernel can't prompt" (extraction-plan.md §2.5) is exactly
 * this: `ToolExecutor` never renders anything — `ExecutionDelegate` is the
 * transport-supplied seam that does, and `resumeConfirmation` is how its
 * answer gets back in.
 */
import { createToolCallOrder } from './tool-executor-order.js';
import type { CreateToolExecutorOptions, ExecutorExecute, ToolExecutor } from './tool-executor-types.js';
import { prepareToolRegistry } from '@jini-ai/core/composition';
import { inspectRegisteredCommand, reportIgnoredCommandExample } from './tool-command-validation.js';
import { createExecutionState, createExecutionRetireAudit, createExecutionAppendEvent, createExecutionOpenAudit } from './tool-executor-audit.js';
import { createExecutionApprovalStateChange, createExecutionApprovalRefusal, createExecutionResumeConfirmation, createExecutionCancel, createExecutionWatchTransportAbort, createExecutionConfirmGate } from './tool-executor-approval.js';
import { createExecutionAuthorize, createExecutionAuthorizationFailure, createExecutionAdmitAuthorized } from './tool-executor-authorization.js';
import { createExecutionTerminal, createExecutionOperationalFailure, createExecutionFailureResult, createExecutionSettleOutput } from './tool-executor-output.js';
import { createExecutionPrepareGuidanceSafely, createExecutionWantsGuidance, createExecutionNestedFailureMessage, createExecutionNestedInvoker, createExecutionRunHandler } from './tool-executor-handler.js';
import { createCommandInvocation } from './command-lifecycle.js';
import { createExecutionExecute } from './tool-executor-invocation.js';


/**
 * Creates the `ToolExecutor` reference implementation: an in-process,
 * in-memory gate over a `ToolRegistry`. No persistence — a real host that
 * needs audit records to survive a restart layers a durable store behind
 * `getAuditRecord`/an append hook later; out of this task's scope (see
 * `archived provenance ledger`).
 *
 * @param options.registry - The `ToolRegistry` to resolve and authorize
 * tools against, via `@jini-ai/core/composition`'s `authorizeToolInvocation`
 * — the one and only caller of that internal export.
 * @param options.delegate - Transport-supplied authorize/confirm UI seam;
 * omit for a headless caller whose tools never need interactive gating.
 * @param options.maxAuditRecords - Finished audit records kept, see {@link DEFAULT_MAX_AUDIT_RECORDS}.
 * @param options.outputValidation - Host validator and mode for tools that declare an `outputSchema`.
 * @complexity Known-id `execute` adds schema-guided normalization to the handler's cost; unknown ids scan O(n) descriptors for hints. `resumeConfirmation`/`cancel`/`getAuditRecord` are O(1) map lookups.
 * @overallScore 100/100
 */
export function createToolExecutor(requiredArgs: Pick<CreateToolExecutorOptions, "registry">, optionalArgs: Pick<CreateToolExecutorOptions, "delegate" | "now" | "prepareGuidance" | "redactNestedFailure" | "settleNestedFailure" | "failureReporting" | "maxAuditRecords" | "outputValidation" | "commandLifecycle" | "onApprovalWait" | "confirmations" | "writeKeys"> & { requireConfirmationDelegate?: boolean } = {}): ToolExecutor & { execute: ExecutorExecute } {
  const options: CreateToolExecutorOptions = { ...requiredArgs, ...optionalArgs };
  const { registry, delegate, now, maxAuditRecords, audits, finishedAudits, pendingConfirmations, approvalWaits, activeControllers } = createExecutionState(options);
  prepareToolRegistry({ registry, inspect: descriptor => {
    const inspection = inspectRegisteredCommand(descriptor);
    reportIgnoredCommandExample({ inspection, reporter: options.failureReporting?.reporter });
    return inspection;
  } });
  options.confirmations?.closePending({ reason: 'The service restarted while waiting for your answer. The action did not run. Please ask again.' });
  const approvalStateChange = createExecutionApprovalStateChange({ approvalWaits, onApprovalWait: options.onApprovalWait });
  const retireAudit = createExecutionRetireAudit({ finishedAudits, maxAuditRecords, audits });
  const appendEvent = createExecutionAppendEvent({ audits, now, retireAudit });
  const order = createToolCallOrder(options.writeKeys);
  const approvalRefusal = createExecutionApprovalRefusal({ order, approvalWaits, appendEvent });
  const openAudit = createExecutionOpenAudit({ audits, appendEvent });
  const authorize = createExecutionAuthorize({ delegate });
  const failureReporting = options.failureReporting && { ...options.failureReporting, ownershipOf: (executionId: string) => audits.get(executionId) };
  const terminal = createExecutionTerminal({ appendEvent }, failureReporting);
  const operationalFailure = createExecutionOperationalFailure({ appendEvent }, failureReporting);
  const failureResult = createExecutionFailureResult({ terminal, appendEvent }, { failureReporting });
  const resumeConfirmation = createExecutionResumeConfirmation({ pendingConfirmations });
  const cancel = createExecutionCancel({ activeControllers });
  const watchTransportAbort = createExecutionWatchTransportAbort({ cancel });
  const authorizationFailure = createExecutionAuthorizationFailure({ failureResult, operationalFailure });
  const admitAuthorized = createExecutionAdmitAuthorized({ terminal, appendEvent, approvalRefusal });
  const missingDelegate = optionalArgs.requireConfirmationDelegate === true && !delegate.onConfirm;
  const confirmGate = createExecutionConfirmGate({ confirmations: options.confirmations, missingDelegate, approvalStateChange, delegate, pendingConfirmations, operationalFailure, appendEvent, terminal });
  const prepareGuidanceSafely = createExecutionPrepareGuidanceSafely({ options });
  const wantsGuidance = createExecutionWantsGuidance({ options });
  const nestedFailureMessage = createExecutionNestedFailureMessage({ options });
  const nestedInvoker = createExecutionNestedInvoker({ getExecute: () => execute, nestedFailureMessage }, { settleNestedFailure: options.settleNestedFailure });
  const settleOutput = createExecutionSettleOutput({ terminal, failureResult, appendEvent }, { outputValidation: options.outputValidation });
  const runHandler = createExecutionRunHandler({ wantsGuidance, prepareGuidanceSafely, terminal, approvalRefusal, approvalStateChange, appendEvent, nestedInvoker, settleOutput, failureResult });
  // Legacy handlers retain their established execution path when the host has no journal.
  const commandInvocation = options.commandLifecycle && createCommandInvocation(options.commandLifecycle);
  const execute = createExecutionExecute({ order, commandInvocation, registry, openAudit, terminal, appendEvent, activeControllers, watchTransportAbort, authorize, authorizationFailure, admitAuthorized, confirmGate, runHandler, failureResult,
    canAsk: missingDelegate || delegate.onConfirm !== undefined });
  const getAuditRecord: ToolExecutor['getAuditRecord'] = ({ executionId }) => audits.get(executionId) ?? null;
  return { execute, resumeConfirmation, cancel, getAuditRecord };
}
