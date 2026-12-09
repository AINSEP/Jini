import type { ToolRegistry, SurfaceEmitter } from '@jini-ai/core';
import type { createExecutionOpenAudit, createExecutionAppendEvent } from './tool-executor-audit.js';
import type { createExecutionFailureResult, createExecutionTerminal } from './tool-executor-output.js';
import type { createExecutionWatchTransportAbort, createExecutionConfirmGate } from './tool-executor-approval.js';
import { type createExecutionAuthorize, type createExecutionAuthorizationFailure, type createExecutionAdmitAuthorized, assertKnownTool } from './tool-executor-authorization.js';
import type { createExecutionRunHandler } from './tool-executor-handler.js';
import type { AdmittedCall, AllowedInvocation, ExecutorExecute, ToolExecutionResult, ToolExecutor } from './tool-executor-types.js';
import { rejectedCommandInput } from './tool-command-validation.js';


async function confirmAndRun(
  { call, confirmGate, runHandler, cleanupCancellation }: {
    call: AdmittedCall;
    confirmGate: ReturnType<typeof createExecutionConfirmGate>;
    runHandler: ReturnType<typeof createExecutionRunHandler>;
    cleanupCancellation: () => void;
  },
  { requireConfirmation, emitSurface }: { requireConfirmation?: true | undefined; emitSurface?: SurfaceEmitter | undefined } = {},
): Promise<ToolExecutionResult> {
  const { executionId, principal, run, descriptor, input } = call;
  // Do not await a confirmation step on the ungated path; the handler must start on the same tick.
  if (descriptor.requiresConfirmation || requireConfirmation) {
    const declined = await confirmGate({ executionId, principal, run, tool: descriptor, input });
    if (declined) {
      cleanupCancellation();
      return declined;
    }
  }
  const result = await runHandler(call, { emitSurface });
  cleanupCancellation();
  return result;
}

function unavailableCommand({ executionId, reason, appendEvent }: {
  executionId: string; reason: string; appendEvent: ReturnType<typeof createExecutionAppendEvent>;
}): ToolExecutionResult {
  appendEvent(executionId, 'failed', reason);
  return { executionId, status: 'failed', errorKind: 'validation', error: reason };
}

function commandFailure({ executionId, admitted, appendEvent, validateCommandInput }: {
  executionId: string; admitted: AllowedInvocation; appendEvent: ReturnType<typeof createExecutionAppendEvent>; validateCommandInput: true | undefined;
}): ToolExecutionResult | undefined {
  const { commandContract, input } = admitted;
  if (commandContract === undefined) return validateCommandInput ? unavailableCommand({ executionId, appendEvent,
    reason: `Command "${admitted.descriptor.id}" is unavailable because its input contract was not registered.` }) : undefined;
  if ('reason' in commandContract) {
    return unavailableCommand({ executionId, appendEvent, reason: commandContract.reason });
  }
  const inputRecovery = rejectedCommandInput({ command: commandContract.command, input });
  if (inputRecovery === undefined) return undefined;
  const error = 'Invalid command arguments. Resend the corrected input shown in the command contract.';
  appendEvent(executionId, 'failed', error);
  return { executionId, status: 'failed', error, errorKind: 'validation', failureStage: inputRecovery.stage, inputRecovery };
}

export function createExecutionExecute({ registry, openAudit, terminal, appendEvent, activeControllers, watchTransportAbort, authorize, authorizationFailure, admitAuthorized, confirmGate, runHandler, failureResult }: { registry: ToolRegistry; openAudit: ReturnType<typeof createExecutionOpenAudit>; terminal: ReturnType<typeof createExecutionTerminal>; appendEvent: ReturnType<typeof createExecutionAppendEvent>; activeControllers: Map<string, AbortController>; watchTransportAbort: ReturnType<typeof createExecutionWatchTransportAbort>; authorize: ReturnType<typeof createExecutionAuthorize>; authorizationFailure: ReturnType<typeof createExecutionAuthorizationFailure>; admitAuthorized: ReturnType<typeof createExecutionAdmitAuthorized>; confirmGate: ReturnType<typeof createExecutionConfirmGate>; runHandler: ReturnType<typeof createExecutionRunHandler>; failureResult: ReturnType<typeof createExecutionFailureResult> }): ExecutorExecute {
  async function execute({ principal, run, toolId, input, operationId }: Parameters<ToolExecutor['execute']>[0], { signal, emitSurface, invocationRegistry = registry, requireConfirmation, validateCommandInput, commandContract }: NonNullable<Parameters<ExecutorExecute>[1]> = {}
  ): Promise<ToolExecutionResult> {
    // Existence is checked separately from — and before — authorization so the audit record can
    // be opened before the (possibly slow, possibly throwing) authorization gate runs, matching
    // pre-authorizeToolInvocation timing: `requested` used to precede `policy.authorize`, and a
    // policy that hangs or throws used to still leave a record behind. `has()` only confirms
    // existence, never returns a handler, so this doesn't reopen the leak authorizeToolInvocation
    // closed — that gate still runs, still unconditionally, inside the call below.
    assertKnownTool({ registry: invocationRegistry, toolId });

    const executionId = openAudit(principal, run, toolId);

    // Observes `signal` for this execution's ENTIRE remaining lifetime, not just the handler-run
    // phase. `requestConfirmation()`'s wait below is unbounded — it settles only when a human
    // answers or `resumeConfirmation`/`cancel` is called — so a transport disconnect or run-cancel
    // that only reached a handler-phase `AbortController` (this file's previous design) had no way
    // to end a still-parked confirmation; `execute()` simply never settled. Routed through the
    // existing `cancel(executionId)` rather than a bespoke handler, so every trigger — an explicit
    // `cancel()` call, a run cancellation, and now a transport disconnect — resolves a pending
    // confirmation and an in-flight handler the exact same way.
    if (signal?.aborted) return terminal({ executionId, status: 'cancelled' });
    const controller = new AbortController();
    activeControllers.set(executionId, controller);
    // `signal` doesn't need linking in `runHandler` — the listener registered here reaches this
    // controller via `cancel()`'s `activeControllers` branch as soon as `activeControllers.set`
    // ran. A second direct link (this file used to have one, `linkAbortSignal`) was redundant for
    // that phase and, worse, gave the impression `signal` was fully handled when it was only wired
    // to the phase after the one that actually needed it. Register here so cancellation also
    // survives the microtask gap after confirmation settles and before `runHandler()` starts.
    const detachTransportAbort = watchTransportAbort({ executionId, signal });
    const cleanupCancellation = () => {
      detachTransportAbort();
      activeControllers.delete(executionId);
    };

    // Both gates below can throw on INFRASTRUCTURE failure — a policy that rejects, a confirmation
    // transport that drops. Those throws used to escape `execute` entirely, which cost two things:
    // the audit record stayed open forever at `requested`/`authorized` with no terminal transition
    // (the comment above only ever guarded against leaving NO record, not against leaving an
    // unfinished one), and the raw exception text travelled outward to become tool-result content
    // an agent reads — an authorization or transport internal surfaced to the model verbatim.
    //
    // Recorded terminal and returned as `failed` with a fixed message. `failed` is the right state:
    // this execution ended, and it ended for an operational reason rather than a decision. The real
    // exception stays server-side. Deliberately narrower than the `unknown tool` throw above, which
    // stays a typed input-error throw because no tool execution exists to settle.
    let resolved: Awaited<ReturnType<typeof authorize>>;
    try {
      resolved = await authorize({ principal, run, toolId, input, registry: invocationRegistry, validateCommandInput, commandContract });
    } catch (error) {
      cleanupCancellation();
      return authorizationFailure({ executionId, error });
    }
    // assertKnownTool checked this id on the same append-only registry before authorization.
    // No unregister operation exists, so authorization cannot resolve to undefined here.
    const gate = admitAuthorized({ executionId, resolved: resolved!, signal: controller.signal, run });
    if ('refusal' in gate) {
      cleanupCancellation();
      return gate.refusal;
    }
    const admitted = gate.allowed;
    let failed: ToolExecutionResult | undefined;
    try {
      failed = commandFailure({ executionId, admitted, appendEvent, validateCommandInput });
    } catch (err) {
      cleanupCancellation();
      return failureResult({ executionId, err, timedOut: false, aborted: false });
    }
    if (failed) {
      cleanupCancellation();
      return failed;
    }
    return confirmAndRun({
      call: { executionId, controller, principal, run, toolId, input: admitted.input, descriptor: admitted.descriptor, handler: admitted.handler, normalizationNotes: admitted.normalizationNotes, invocationRegistry, operationId },
      confirmGate, runHandler, cleanupCancellation,
    }, { requireConfirmation, emitSurface });
  }
  return execute;
}
