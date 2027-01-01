import { redactThrownText } from '@jini-ai/core/redaction';
import { recordedToolIncident, ReportedToolError, toolFailureStacks } from './core/tool-incident.js';
import { APPROVAL_WAIT_TIMEOUT_MS, type SurfaceEmitter, type Principal, type RunRef, type ToolDescriptor, type ToolRegistry, type ToolExecutionOptions, ToolInputError, type ApprovalCardReceipt, toolDiscoveryMetadata } from '@jini-ai/core';
import type { CreateToolExecutorOptions, ToolExecutionResult, ExecutorExecute, AdmittedCall, NestedReadScope } from './tool-executor-types.js';
import { NestedToolPermissionRefusal, settledPermissionRefusal } from './tool-permission-refusal.js';
import type { createExecutionTerminal, createExecutionSettleOutput, createExecutionFailureResult } from './tool-executor-output.js';
import type { createExecutionApprovalRefusal, createExecutionApprovalStateChange } from './tool-executor-approval.js';
import type { createExecutionAppendEvent } from './tool-executor-audit.js';
import { batchItemEmitter } from './batch-item-surface.js';


/**
 * Arms the descriptor's execution timeout, if it declares one. The returned `timedOut()` reports
 * whether the timer (rather than an external cancel) was what aborted the controller, which is
 * what distinguishes a `timed-out` result from a `cancelled` one.
 */
function startTimeout(
  controller: AbortController,
  timeoutMs: number | undefined,
) {
  let handle: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let waiting = false;
  let approvalWindowUsed = false;
  let remaining = timeoutMs;
  let started = Date.now();
  const stop = () => {
    if (handle === undefined) return;
    clearTimeout(handle);
    handle = undefined;
  };
  const arm = (duration: number | undefined) => {
    stop();
    started = Date.now();
    if (duration === undefined) return;
    handle = setTimeout(() => { timedOut = true; controller.abort(); }, duration);
    handle.unref?.();
  };
  arm(remaining);
  return {
    stop,
    timedOut: () => timedOut,
    approvalTimedOut: () => timedOut && waiting,
    /** Human waiting is bounded independently and cannot replenish the execution budget.
     * Duplicate progress frames cannot extend either deadline. */
    approval: ({ pending }: { pending: boolean }) => {
      if (pending === waiting || controller.signal.aborted) return;
      if (pending && approvalWindowUsed) return;
      if (pending) approvalWindowUsed = true;
      if (pending && remaining !== undefined) remaining = Math.max(0, remaining - (Date.now() - started));
      waiting = pending;
      arm(pending ? APPROVAL_WAIT_TIMEOUT_MS : remaining);
    },
  };
}

/** `{ emitSurface }` when the transport supplied one, else `{}` — see `runHandler` for why it is never defaulted. */
function surfaceOption(emitSurface: SurfaceEmitter | undefined): { emitSurface?: SurfaceEmitter } {
  return emitSurface !== undefined ? { emitSurface } : {};
}

export function createExecutionPrepareGuidanceSafely({ options }: { options: CreateToolExecutorOptions }) {
  /** Advisory guidance for an authorized call. A failure is fail-open: it yields no guidance. */
  async function prepareGuidanceSafely(
    { principal, run, tool, signal }: { principal: Principal; run: RunRef; tool: ToolDescriptor; signal: AbortSignal },
    { emitSurface }: { emitSurface?: SurfaceEmitter | undefined },
  ): Promise<string> {
    try {
      return await options.prepareGuidance!({ principal, run, tool, signal,
        ...(emitSurface ? { emitSurface } : {}) }, {});
    } catch {
      // Guidance availability must never convert an authorized write into a tool failure.
      return '';
    }
  }
  return prepareGuidanceSafely;
}

export function createExecutionWantsGuidance({ options }: { options: CreateToolExecutorOptions }) {
  /** Whether `prepareGuidance` applies to this tool — checked synchronously so the no-guidance path adds no tick. */
  function wantsGuidance(descriptor: ToolDescriptor): boolean {
    return Boolean(options.prepareGuidance && descriptor.metadata?.guidanceCapabilities?.length);
  }
  return wantsGuidance;
}

export function createExecutionNestedFailureMessage({ options }: { options: CreateToolExecutorOptions }) {
  /** The message a nested call's caller sees for a result that did not complete. */
  function nestedFailureMessage(
    { result, toolId, run, principal }: { result: ToolExecutionResult; toolId: string; run: RunRef; principal: Principal },
    _optional = {},
  ): string {
    // `failed` results always carry `error` (and only they carry `errorKind`); the bare terminal
    // statuses carry none, so they are named by tool id and status instead.
    // Use the host's secret-only redaction and error id when supplied. Otherwise withhold
    // internal paths or SQL before a batch copies this message into its results.
    return result.errorKind === 'internal'
      ? options.redactNestedFailure?.({ result, toolId, runId: run.id, principalId: principal.id })
        ?? `${toolId} failed on the server. The cause is withheld because it can contain internal paths; it is in the audit log under execution ${result.executionId}.`
      : result.error ?? `${toolId}: ${result.status}`;
  }
  return nestedFailureMessage;
}

type NestedFailureMessage = ReturnType<typeof createExecutionNestedFailureMessage>;

// Only executor-generated messages have passed the nested failure disclosure policy.
const nestedFailureEvidence = new WeakMap<Error, string>();

export function nestedToolFailureEvidence({ err }: { err: unknown }): string | undefined {
  return err instanceof Error ? nestedFailureEvidence.get(err) : undefined;
}

function withNestedFailureEvidence(err: Error): Error {
  nestedFailureEvidence.set(err, err.message);
  return err;
}

function nestedCallError(
  { failure, messageFor }: { failure: Parameters<NestedFailureMessage>[0]; messageFor: NestedFailureMessage },
): Error {
  const { result } = failure;
  // A refusal remains a refusal even if a nested adapter attaches incident metadata.
  if (result.errorKind === 'forbidden') {
    return withNestedFailureEvidence(new NestedToolPermissionRefusal(settledPermissionRefusal(result).error));
  }
  const errorId = recordedToolIncident({ result });
  // A propagated incident is the same occurrence even though the parent has its own audit.
  if (errorId !== undefined) {
    return withNestedFailureEvidence(new ReportedToolError({ errorId }, result.error === undefined ? {} : { message: result.error }));
  }
  const message = messageFor(failure);
  return withNestedFailureEvidence(result.errorKind === 'validation' ? new ToolInputError({ message, ...(result.recordIds ? { recordIds: result.recordIds } : {}) }) : new Error(message));
}

async function requireVisibleNestedRead({ registry, principal, toolId }: {
  registry: ToolRegistry; principal: Principal; toolId: string;
}): Promise<void> {
  // Specialized registries may lack dynamic checks. They still carry static host-only metadata.
  const visible = await (registry.listForModel?.({ principal }) ?? registry.list({}));
  const descriptor = visible.find(tool => tool.id === toolId && tool.metadata?.callerScope !== 'host-only');
  const risk = toolDiscoveryMetadata({ descriptor });
  if (!risk.readOnly || risk.sideEffects !== 'none') {
    throw new ToolInputError({ message: 'This tool is unavailable in the script.' });
  }
}

function nestedInvocationOptions({ toolId, principal, invocationRegistry, nestedRegistry, parentToolId, requireReadOnly, nestedReadScope }: {
  toolId: string; principal: Principal; invocationRegistry: ToolRegistry; nestedRegistry: ToolRegistry;
  parentToolId: string; requireReadOnly?: true | undefined; nestedReadScope?: NestedReadScope | undefined;
}) {
  // Scripts can only use this invocation's registry and can never delegate a mutation.
  if (requireReadOnly) {
    const commandContract = nestedReadScope?.({ toolId });
    return requireVisibleNestedRead({ registry: invocationRegistry, principal, toolId }).then(() => ({
      invocationRegistry, ...(commandContract === undefined ? {} : { commandContract, validateCommandInput: true as const }),
    }));
  }
  const registeredHere = toolId === parentToolId || invocationRegistry.has({ toolId });
  return { invocationRegistry: registeredHere ? invocationRegistry : nestedRegistry };
}

export function createExecutionNestedInvoker(
  { getExecute, nestedFailureMessage }: { getExecute: () => ExecutorExecute; nestedFailureMessage: NestedFailureMessage },
  { settleNestedFailure }: { settleNestedFailure?: CreateToolExecutorOptions['settleNestedFailure'] } = {},
): (required: { principal: Principal; run: RunRef; toolId: string; invocationRegistry: ToolRegistry; signal: AbortSignal; ancestorExecutionIds: readonly string[]; nestedReadScope?: NestedReadScope | undefined }, optional: { emitSurface?: SurfaceEmitter | undefined }) => NonNullable<ToolExecutionOptions['invokeTool']> {
  /** The handler's `invokeTool` port: a nested call through this same executor and its gates. */
  function nestedInvoker(
    { principal, run, toolId, invocationRegistry, signal, ancestorExecutionIds, nestedReadScope }: { principal: Principal; run: RunRef; toolId: string; invocationRegistry: ToolRegistry; signal: AbortSignal; ancestorExecutionIds: readonly string[]; nestedReadScope?: NestedReadScope | undefined },
    { emitSurface }: { emitSurface?: SurfaceEmitter | undefined },
  ): NonNullable<ToolExecutionOptions['invokeTool']> {
    return async ({ toolId: nestedToolId, input: nestedInput }, { registry: nestedRegistry = invocationRegistry, batchItem, requireReadOnly } = {}) => {
      const options = nestedInvocationOptions({
        toolId: nestedToolId, principal, invocationRegistry, nestedRegistry, parentToolId: toolId, requireReadOnly, nestedReadScope,
      });
      const result = await getExecute()({ principal, run, toolId: nestedToolId, input: nestedInput }, {
        ...(options instanceof Promise ? await options : options), signal, ancestorExecutionIds, ...surfaceOption(batchItemEmitter({ emitSurface, batchItem })),
      });
      if (result.status === 'completed') return result.output;
      const failure = settleNestedFailure?.({ result, toolId: nestedToolId, runId: run.id }) ?? result;
      throw nestedCallError({ failure: { result: failure, toolId: nestedToolId, run, principal }, messageFor: nestedFailureMessage });
    };
  }
  return nestedInvoker;
}

/** Only a registered durable writer can attach proof, and model output cannot set the flag. */
function durableChangeReporter(descriptor: ToolDescriptor) {
  let committed = false;
  const writes = descriptor.sideEffects === 'mutates-durable-state' || descriptor.sideEffects === 'deletes-durable-state';
  return {
    committed: () => committed,
    context: writes ? { noteDurableChange: () => { committed = true; } } : {},
    attach: (result: ToolExecutionResult): ToolExecutionResult => committed ? { ...result, workSaved: true } : result,
  };
}

const CARD_CLOSED_NOTE = 'This approval card is closed. Do not ask the person to press a button on it.';

/** Adds the answered card to what the model reads: a field on an object result, a text block on a
 * content result, a line on a text result. Other shapes and unfinished calls stay as they are. */
function approvalCardReporter() {
  let receipt: ApprovalCardReceipt | undefined;
  return {
    context: { noteApprovalCard: (next: ApprovalCardReceipt) => { receipt = next; } },
    attach: (result: ToolExecutionResult): ToolExecutionResult => receipt === undefined || result.status !== 'completed'
      ? result : { ...result, output: withApprovalCard({ output: result.output, approvalCard: { ...receipt, note: CARD_CLOSED_NOTE } }) },
  };
}

function withApprovalCard({ output, approvalCard }: { output: unknown; approvalCard: ApprovalCardReceipt & { note: string } }): unknown {
  const text = JSON.stringify({ approvalCard });
  if (typeof output === 'string') return `${output}\n${text}`;
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return output;
  const content = (output as { content?: unknown }).content;
  const isEnvelope = Array.isArray(content) && content.every(block => typeof (block as { type?: unknown } | null)?.type === 'string');
  return isEnvelope ? { ...output, content: [...content, { type: 'text', text }] } : { ...output, approvalCard };
}

function nestedAncestors(call: AdmittedCall) {
  return [...(call.ancestorExecutionIds ?? []), call.executionId];
}

function keepFailureStack({ result, error }: { result: ToolExecutionResult; error: unknown }) {
  if (result.errorKind !== 'internal') return result;
  const { stack } = redactThrownText({ error });
  if (stack) toolFailureStacks.set(result, stack);
  return result;
}

export function createExecutionRunHandler({ wantsGuidance, prepareGuidanceSafely, terminal, approvalRefusal, approvalStateChange, appendEvent, nestedInvoker, settleOutput, failureResult }: { wantsGuidance: ReturnType<typeof createExecutionWantsGuidance>; prepareGuidanceSafely: ReturnType<typeof createExecutionPrepareGuidanceSafely>; terminal: ReturnType<typeof createExecutionTerminal>; approvalRefusal: ReturnType<typeof createExecutionApprovalRefusal>; approvalStateChange: ReturnType<typeof createExecutionApprovalStateChange>; appendEvent: ReturnType<typeof createExecutionAppendEvent>; nestedInvoker: ReturnType<typeof createExecutionNestedInvoker>; settleOutput: ReturnType<typeof createExecutionSettleOutput>; failureResult: ReturnType<typeof createExecutionFailureResult> }) {
  /**
   * Prepares guidance, arms the timeout and runs the handler. Runs synchronously up to the handler
   * call when no guidance applies, so the handler has started by the time `execute()`'s caller
   * observes the same tick count as before this was extracted.
   */
  async function runHandler(call: AdmittedCall, { emitSurface }: { emitSurface?: SurfaceEmitter | undefined }): Promise<ToolExecutionResult> {
    const { executionId, controller, principal, run, input, descriptor, handler, normalizationNotes, operationId } = call;
    const guidance = wantsGuidance(descriptor)
      ? await prepareGuidanceSafely({ principal, run, tool: descriptor, signal: controller.signal }, { emitSurface })
      : '';
    if (controller.signal.aborted) {
      return terminal({ executionId, status: 'cancelled' });
    }
    // Guidance may await I/O after admission; another call can open a confirmation in that gap.
    const refusal = approvalRefusal({ executionId, run, descriptor });
    if (refusal) return refusal;
    const timeout = startTimeout(controller, descriptor.timeoutMs);

    // Previously cleanup (clear the timeout) was repeated at
    // each return below rather than centralized in a `finally` — a
    // try/finally here produced a synthetic "abrupt completion" branch
    // istanbul/v8 instruments for the finally block itself, which was
    // unreachable in practice (every path through the try/catch below
    // returns normally; nothing here can throw a *second* exception past
    // the catch). Repeating one call avoided leaving an uncoverable branch
    // behind instead of writing a contrived test or suppressing it.
    // The approval listener and pending write block now share the timer's lifetime.
    // Release all three on every exit, including a throw during settlement.

    // A prompt can outlive its transport. Only interrupt a parked approval, never detach a running write.
    let settled = false;
    let abandon!: () => void;
    const abandoned = new Promise<void>(resolve => { abandon = () => resolve(); });
    const change = durableChangeReporter(descriptor);
    const card = approvalCardReporter();
    appendEvent(executionId, 'started');
    try {
      // `emitSurface` is spread in only when the transport supplied one, so a handler can test
      // `options.emitSurface` and get a truthful answer about whether a surface it emits would actually
      // reach anybody. An always-present no-op would read as "yes" and let a handler park forever.
      call.order.cleared();
      const work = handler({
        ...change.context, ...card.context, executionId, ...(call.assistantApproval && { assistantApproval: call.assistantApproval }), ...(operationId === undefined ? {} : { operationId }),
        principal,
        run,
        input,
        signal: controller.signal,
      }, {
        ...surfaceOption(emitSurface),
        ...(call.spend && { spend: call.spend }),
        onApprovalStateChange: ({ pending, decision }) => {
          if (settled || controller.signal.aborted) return;
          if (pending) {
            call.order.holdForApproval();
            controller.signal.addEventListener('abort', abandon, { once: true });
          }
          else controller.signal.removeEventListener('abort', abandon);
          // The tab owns human confirmation; retain its outcome without opening a chat surface.
          if (decision) appendEvent(executionId, 'approval-recorded', `frontend approval: ${decision}`);
          timeout.approval({ pending });
          approvalStateChange({ run, executionId, toolId: call.toolId, pending });
        },
        invokeTool: nestedInvoker({ principal, run, toolId: call.toolId, invocationRegistry: call.invocationRegistry, signal: controller.signal, ancestorExecutionIds: nestedAncestors(call), nestedReadScope: call.nestedReadScope }, { emitSurface }),
      });
      const rawOutput = await Promise.race([work, abandoned]);
      if (timeout.approvalTimedOut()) return terminal({ executionId, status: 'timed-out', approvalTimedOut: true });
      return change.attach(card.attach(settleOutput({ committed: change.committed(), executionId, rawOutput, descriptor, timedOut: timeout.timedOut(), aborted: controller.signal.aborted }, { guidance, normalizationNotes })));
    } catch (err) {
      if (timeout.approvalTimedOut()) return terminal({ executionId, status: 'timed-out', approvalTimedOut: true });
      const result = change.attach(failureResult({ executionId, err, timedOut: timeout.timedOut(), aborted: controller.signal.aborted, abortReason: controller.signal.reason }, { normalizationNotes, guidance }));
      return keepFailureStack({ result, error: err });
    } finally {
      settled = true;
      timeout.stop();
      controller.signal.removeEventListener('abort', abandon);
      approvalStateChange({ run, executionId, toolId: call.toolId, pending: false });
    }
  }
  return runHandler;
}
