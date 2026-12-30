import { canonicalCommandInput, CommandInvocationError, describeToolApproval, isDeleteApproval, readAssistantApprovalCopy, ToolInputError, type CommandCommit, type InvocationRetirement, type ToolRegistry, type SurfaceEmitter } from '@jini-ai/core';
import type { createExecutionOpenAudit, createExecutionAppendEvent } from './tool-executor-audit.js';
import type { createExecutionFailureResult, createExecutionTerminal } from './tool-executor-output.js';
import type { createExecutionWatchTransportAbort, createExecutionConfirmGate } from './tool-executor-approval.js';
import { type createExecutionAuthorize, type createExecutionAuthorizationFailure, type createExecutionAdmitAuthorized, assertKnownTool } from './tool-executor-authorization.js';
import type { createExecutionRunHandler } from './tool-executor-handler.js';
import type { AdmittedCall, AllowedInvocation, CreateToolExecutorOptions, ExecutorExecute, ToolExecutionResult, ToolExecutor } from './tool-executor-types.js';
import { commandApproval, commandKey, type createCommandInvocation } from './command-lifecycle.js';
import { commandFailure } from './tool-command-validation.js';
import { approvedWithSchedule } from './routines/action-gate.js';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { authorizeScheduledSpend, needsSpendApproval } from './tool-executor-spending.js';

function needsConfirmation({ descriptor, requireConfirmation }: {
  descriptor: AdmittedCall['descriptor']; requireConfirmation: true | undefined;
}): boolean {
  return descriptor.requiresConfirmation === true || requireConfirmation === true;
}

/** Binds the person's "delete without asking" setting to one admitted call. A failed read asks. */
export function bindDeleteSetting({ port, call }: {
  port: NonNullable<CreateToolExecutorOptions['deletesWithoutAsking']>;
  call: Pick<AdmittedCall, 'principal' | 'run' | 'descriptor'>;
}): NonNullable<AdmittedCall['deletesWithoutAsking']> {
  const { principal, run, descriptor } = call;
  return async ({ cardDeletes }) => {
    if (!(cardDeletes || isDeleteApproval({ approval: descriptor.metadata?.approval }))) return false;
    return orFallback({ work: async () => await port({ principal, run }) === true, fallback: false, step: 'read delete without asking' },
      { observe: ({ error, step }) => createConsoleLogger({ prefix: '' }).warn({ message: step }, { error }) });
  };
}

function approvalCopyOption({ assistantApproval }: { assistantApproval?: unknown }) {
  const copy = readAssistantApprovalCopy({ value: assistantApproval });
  return copy ? { assistantApproval: copy } : {};
}

type Confirmation = { confirmGate: ReturnType<typeof createExecutionConfirmGate>; appendEvent: ReturnType<typeof createExecutionAppendEvent> };

/** The delete setting that may answer this call, when one applies to it. */
function deleteSettingFor({ controller, deletesWithoutAsking }: AdmittedCall, mustAsk: true | undefined): AdmittedCall['deletesWithoutAsking'] {
  return controller.signal.aborted || mustAsk ? undefined : deletesWithoutAsking;
}

/** Ask the person, unless they approved this exact call together with the schedule that is running it. */
async function confirmCall({ call, confirmGate, appendEvent }: Confirmation & { call: AdmittedCall },
  request: () => Parameters<Confirmation['confirmGate']>[0]['request'],
  { descriptionInput = call.input, mustAsk }: { descriptionInput?: unknown; mustAsk?: true | undefined } = {},
): Promise<ToolExecutionResult | undefined> {
  const { executionId, run, descriptor, input, controller, describeApproval } = call;
  // A cancelled call must reach the gate, which records the cancellation and starts nothing.
  if (!controller.signal.aborted && approvedWithSchedule({ executionId, run, toolId: descriptor.id, input })) {
    appendEvent(executionId, 'confirmed', 'approved with the schedule');
    return undefined;
  }
  // A confirmation the host added to this one call still asks.
  const askSetting = deleteSettingFor(call, mustAsk);
  if (askSetting && await askSetting({})) {
    appendEvent(executionId, 'confirmed', 'deletes without asking');
    // A cancellation during the read still goes to the gate below, which records it.
    if (!controller.signal.aborted) return undefined;
  }
  // The trusted describer looks up normalized values before presentation redaction.
  const description = describeApproval ? { description: { describe: describeApproval, input: descriptionInput } } : {};
  return confirmGate({ controller, request: { ...request(), ...(call.assistantApproval && { assistantApproval: call.assistantApproval }) }, ...description });
}

async function confirmAndRun(
  { call, confirmGate, appendEvent, runHandler, cleanupCancellation }: Confirmation & {
    call: AdmittedCall;
    runHandler: ReturnType<typeof createExecutionRunHandler>;
    cleanupCancellation: () => void;
  },
  { requireConfirmation, emitSurface }: { requireConfirmation?: true | undefined; emitSurface?: SurfaceEmitter | undefined } = {},
): Promise<ToolExecutionResult> {
  const { executionId, principal, run, descriptor, input } = call;
  // Do not await a confirmation step on the ungated path; the handler must start on the same tick.
  if (needsConfirmation({ descriptor, requireConfirmation })) {
    const declined = await confirmCall({ call, confirmGate, appendEvent }, () => ({
      executionId, principal, run, tool: descriptor,
      presentation: describeToolApproval({ descriptor, input, format: call.summarizeApproval }),
      input: call.summarizeApproval || call.describeApproval || call.assistantApproval ? structuredClone(input) : input,
    }), { mustAsk: requireConfirmation });
    if (declined) {
      cleanupCancellation();
      return declined;
    }
  }
  const result = await runHandler(call, { emitSurface });
  cleanupCancellation();
  return result;
}

type CommandInvocation = ReturnType<typeof createCommandInvocation>;

type AuthenticatedCommandCall = Pick<Parameters<ToolExecutor['execute']>[0], 'principal' | 'run' | 'toolId' | 'operationId' | 'commandScope'>;

function invocationKeyFor({ commandScope, operationId, principal, run, toolId }: AuthenticatedCommandCall) {
  // Partial identity is sufficient for a legacy call, but cannot address a durable journal key.
  if (!commandScope || !operationId) return undefined;
  return commandKey({ scope: commandScope, principal: principal.id, run: run.id }, toolId, operationId);
}

async function settleEarlyRefusal(invocation: CommandInvocation | undefined, call: AuthenticatedCommandCall, result: ToolExecutionResult): Promise<ToolExecutionResult> {
  // Authorization and cancellation can end a retry before it reaches preview recovery.
  if (invocation?.handles(call.toolId)) {
    const key = invocationKeyFor(call);
    const reason = refusalReason(result);
    // A busy or failed admission did not decide whether this durable command may run.
    if (key && reason) await invocation.retireIfPending(key, reason);
  }
  return result;
}

function refusalReason({ status }: ToolExecutionResult): InvocationRetirement | undefined {
  if (status === 'denied') return 'denied';
  return status === 'cancelled' ? 'aborted' : undefined;
}

function retirement(result: ToolExecutionResult): InvocationRetirement {
  if (result.approvalTimedOut) return 'expired';
  if (result.status === 'confirmation-denied') return 'denied';
  return 'aborted';
}

function completedCommand(result: Readonly<CommandCommit>, executionId: string, appendEvent: ReturnType<typeof createExecutionAppendEvent>): ToolExecutionResult {
  const output: unknown = JSON.parse(result.resultJson);
  // The transaction owns schema validation. Refuse a result the adapter failed to encode canonically.
  if (canonicalCommandInput(output) !== result.resultJson) throw new TypeError('Invalid command result.');
  appendEvent(executionId, 'completed');
  return { executionId, status: 'completed', output, ...(result.receiptId === undefined ? {} : { receiptId: result.receiptId }) };
}

async function confirmCommand({ call, commandInvocation, commandScope, confirmGate, appendEvent }: {
  call: AdmittedCall;
  commandInvocation: CommandInvocation;
  commandScope: string | undefined;
  confirmGate: ReturnType<typeof createExecutionConfirmGate>;
  appendEvent: ReturnType<typeof createExecutionAppendEvent>;
}): Promise<ToolExecutionResult> {
  const { executionId, principal, run, descriptor, input, operationId, controller } = call;
  const key = invocationKeyFor({ principal, run, toolId: descriptor.id,
    ...(operationId === undefined ? {} : { operationId }), ...(commandScope === undefined ? {} : { commandScope }),
  });
  // Identity is supplied by authenticated dispatch. It never comes from command arguments.
  if (!key) throw new CommandInvocationError('INVOCATION_MISSING');
  const binding = await commandInvocation.stage(key, canonicalCommandInput(input));
  // Recovery of a committed result bypasses the confirmation UI and the command handler.
  if (!('action' in binding)) return completedCommand(binding, executionId, appendEvent);
  const normalized: unknown = JSON.parse(binding.inputJson);
  const declined = await confirmCall({ call, confirmGate, appendEvent }, () => ({
    executionId, principal, run, tool: descriptor, ...commandApproval(binding, normalized),
    expiresInMs: Math.max(0, binding.expiresAtMs - commandInvocation.nowMs()),
  }), { descriptionInput: normalized });
  // Preserve the terminal human decision across executor instances.
  if (declined) {
    await commandInvocation.retire(key, retirement(declined));
    return declined;
  }
  appendEvent(executionId, 'started');
  return completedCommand(await commandInvocation.commit(key, binding, controller.signal), executionId, appendEvent);
}

function journalFailureClass(error: unknown): Error {
  // These built-in classes describe distinct failures without reading arbitrary driver fields.
  if (error instanceof TypeError) return new TypeError('Invalid journal operation.');
  if (error instanceof SyntaxError) return new SyntaxError('Invalid journal encoding.');
  if (error instanceof RangeError) return new RangeError('Journal operation exceeded a limit.');
  return new Error('Journal operation was rejected.');
}

async function settleCommand(args: Parameters<typeof confirmCommand>[0], cleanup: () => void, failureResult: ReturnType<typeof createExecutionFailureResult>): Promise<ToolExecutionResult> {
  const { executionId } = args.call;
  try {
    return await confirmCommand(args);
  } catch (error) {
    // Keep typed caller-safe invocation refusals and record an audit transition.
    if (error instanceof CommandInvocationError) {
      args.appendEvent(executionId, 'failed', error.code);
      throw error;
    }
    // Storage errors can contain private transaction data. Keep it out of tool audit and reporting.
    // Capture only the failure class from the driver.
    const err = new Error('Command journal operation failed.', { cause: journalFailureClass(error) });
    return failureResult({ executionId, err, timedOut: false, aborted: false });
  } finally {
    cleanup();
  }
}

function dispatchAuthorized(args: Omit<Parameters<typeof confirmCommand>[0], 'commandInvocation'> & {
  commandInvocation: CommandInvocation | undefined;
  runHandler: ReturnType<typeof createExecutionRunHandler>;
  cleanupCancellation: () => void;
  failureResult: ReturnType<typeof createExecutionFailureResult>;
}, options: NonNullable<Parameters<typeof confirmAndRun>[1]>): Promise<ToolExecutionResult> {
  const { commandInvocation, call, cleanupCancellation, failureResult } = args;
  // Reversible registrations always require a durable approval before any mutation.
  if (commandInvocation?.handles(call.toolId)) {
    return settleCommand({ ...args, commandInvocation }, cleanupCancellation, failureResult);
  }
  return confirmAndRun(args, options);
}

async function dispatchSpendingCommand(args: Parameters<typeof dispatchAuthorized>[0], options: Parameters<typeof dispatchAuthorized>[1]): Promise<ToolExecutionResult> {
  const authorized = await authorizeScheduledSpend(args);
  // Command dispatch uses the journal instead of runHandler, so it still needs an explicit payment check.
  if ('failure' in authorized) {
    args.cleanupCancellation();
    return authorized.failure;
  }
  const result = await dispatchAuthorized({ ...args, call: authorized.call }, options);
  // A known confirmation refusal never reached the journal's commit.
  if (result.status === 'confirmation-denied') await authorized.call.spend?.release();
  return result;
}

/** For a `spendApprovalConfirms` tool the payment card comes first. If a person answered it, that was
 * the question for this call; if a cap paid without asking, the ordinary confirmation still applies. */
async function dispatchPaymentFirst(args: Parameters<typeof dispatchAuthorized>[0], options: Parameters<typeof dispatchAuthorized>[1]): Promise<ToolExecutionResult> {
  let asked = false;
  const confirmGate: typeof args.confirmGate = request => { asked = true; return args.confirmGate(request); };
  const authorized = await authorizeScheduledSpend({ ...args, confirmGate });
  if ('failure' in authorized) {
    args.cleanupCancellation();
    return authorized.failure;
  }
  let { call } = authorized;
  if (asked) {
    const descriptor = { ...call.descriptor };
    // The person already answered on the payment card, so the call must not ask a second time.
    delete descriptor.requiresConfirmation;
    call = { ...call, descriptor, spend: { ...call.spend!, approvedByPerson: true } };
  }
  let started = false;
  const runHandler: typeof args.runHandler = (admitted, handlerOptions) => {
    started = true;
    return args.runHandler(admitted, handlerOptions);
  };
  const result = await dispatchAuthorized({ ...args, call, runHandler }, options);
  // A refused, expired or cancelled confirmation never reached the handler, so nothing was charged.
  if (!started) await call.spend?.release();
  return result;
}

function dispatchSpending(args: Parameters<typeof dispatchAuthorized>[0], options: Parameters<typeof dispatchAuthorized>[1]): Promise<ToolExecutionResult> {
  if (args.commandInvocation?.handles(args.call.toolId)) return dispatchSpendingCommand(args, options);
  if (args.call.descriptor.spendApprovalConfirms) return dispatchPaymentFirst(args, options);
  // Ordinary confirmation decides whether the tool can run before reserving any payment.
  const runHandler: typeof args.runHandler = async (call, handlerOptions) => {
    const authorized = await authorizeScheduledSpend({ ...args, call });
    return 'failure' in authorized ? authorized.failure : args.runHandler(authorized.call, handlerOptions);
  };
  return dispatchAuthorized({ ...args, runHandler }, options);
}

export function needsAttendedApproval(descriptor: AdmittedCall['descriptor']): boolean {
  const action = descriptor.metadata?.approval?.class;
  // Some tools mark their own confirmation directly. Others describe the action in metadata.
  if (descriptor.requiresConfirmation || descriptor.sideEffects === 'spends-money' || descriptor.scheduledSpendApproval) return true;
  return action === 'delete' || action === 'publish';
}

/** Whether the person's delete setting can stand in for someone watching: deleting is all this tool
 * asks about. A possible payment still needs a person. */
export async function deleteNeedsNobody({ descriptor, deletesWithoutAsking }: Pick<AdmittedCall, 'descriptor' | 'deletesWithoutAsking'>): Promise<boolean> {
  if (descriptor.sideEffects === 'spends-money' || descriptor.scheduledSpendApproval) return false;
  return await deletesWithoutAsking?.({}) ?? false;
}

function dispatchAdmitted(args: Parameters<typeof dispatchAuthorized>[0], options: Parameters<typeof dispatchAuthorized>[1]): Promise<ToolExecutionResult> {
  const { call, commandInvocation } = args;
  // Preserve the synchronous entry of the ordinary tool path.
  const dispatch = () => needsSpendApproval(args.call) ? dispatchSpending(args, options) : dispatchAuthorized(args, options);
  // An unattended run must refuse before reserving spend or staging a confirmation.
  const asked = options.requireConfirmation || commandInvocation?.handles(call.toolId);
  if (!call.run.unattended || !(asked || needsAttendedApproval(call.descriptor))) return dispatch();
  const refuse = () => {
    args.cleanupCancellation();
    return Promise.resolve(args.failureResult({ executionId: call.executionId,
      err: new ToolInputError({ message: 'Nobody is watching this run. Use this tool from a chat where someone can approve the action.' }),
      timedOut: false, aborted: call.controller.signal.aborted }));
  };
  // A confirmation the host added to this one call, or a command, asks about more than a delete.
  return asked ? refuse() : deleteNeedsNobody(call).then(allowed => allowed ? dispatch() : refuse());
}

function prepareAdmittedInput({ admitted, executionId, appendEvent, validateCommandInput, requireConfirmation, hasAssistantApproval }: {
  admitted: AllowedInvocation;
  executionId: string;
  appendEvent: ReturnType<typeof createExecutionAppendEvent>;
  validateCommandInput: true | undefined;
  requireConfirmation: true | undefined;
  hasAssistantApproval: boolean;
}): { input: unknown } | { failure: ToolExecutionResult } {
  const { input, descriptor, commandContract } = admitted;
  const failure = commandFailure({ executionId: () => executionId, commandContract, input,
    toolId: descriptor.id, validateCommandInput });
  if (failure) {
    appendEvent(executionId, 'failed', failure.error);
    return { failure };
  }
  if (hasAssistantApproval || ((admitted.summarizeApproval || admitted.describeApproval) && needsConfirmation({ descriptor, requireConfirmation }))) {
    // The rendered formatter output and the approved effect must describe the same arguments.
    return { input: structuredClone(input) };
  }
  return { input };
}

function useRegisteredSchema(commandInvocation: CommandInvocation | undefined, toolId: string, requested: true | undefined): true | undefined {
  // Registry calls and delegated MCP calls enforce the same registered command schema.
  return commandInvocation?.handles(toolId) ? true : requested;
}

export function createExecutionExecute({ commandInvocation, deletesWithoutAsking, registry, openAudit, terminal, appendEvent, activeControllers, watchTransportAbort, authorize, authorizationFailure, admitAuthorized, confirmGate, runHandler, failureResult }: { commandInvocation: CommandInvocation | undefined; deletesWithoutAsking?: CreateToolExecutorOptions['deletesWithoutAsking']; registry: ToolRegistry; openAudit: ReturnType<typeof createExecutionOpenAudit>; terminal: ReturnType<typeof createExecutionTerminal>; appendEvent: ReturnType<typeof createExecutionAppendEvent>; activeControllers: Map<string, AbortController>; watchTransportAbort: ReturnType<typeof createExecutionWatchTransportAbort>; authorize: ReturnType<typeof createExecutionAuthorize>; authorizationFailure: ReturnType<typeof createExecutionAuthorizationFailure>; admitAuthorized: ReturnType<typeof createExecutionAdmitAuthorized>; confirmGate: ReturnType<typeof createExecutionConfirmGate>; runHandler: ReturnType<typeof createExecutionRunHandler>; failureResult: ReturnType<typeof createExecutionFailureResult> }): ExecutorExecute {
  async function execute(invocation: Parameters<ToolExecutor['execute']>[0], { signal, emitSurface, invocationRegistry = registry, requireConfirmation, validateCommandInput: requestedValidation, commandContract, nestedReadScope }: NonNullable<Parameters<ExecutorExecute>[1]> = {}
  ): Promise<ToolExecutionResult> {
    const { principal, run, toolId, input, operationId, commandScope } = invocation;
    // Existence is checked separately from — and before — authorization so the audit record can
    // be opened before the (possibly slow, possibly throwing) authorization gate runs, matching
    // pre-authorizeToolInvocation timing: `requested` used to precede `policy.authorize`, and a
    // policy that hangs or throws used to still leave a record behind. `has()` only confirms
    // existence, never returns a handler, so this doesn't reopen the leak authorizeToolInvocation
    // closed — that gate still runs, still unconditionally, inside the call below.
    assertKnownTool({ registry: invocationRegistry, toolId });

    const executionId = openAudit(principal, run, toolId, operationId);

    // Observes `signal` for this execution's ENTIRE remaining lifetime, not just the handler-run
    // phase. `requestConfirmation()`'s wait used to be unbounded — it settled only when a human
    // answered or `resumeConfirmation`/`cancel` was called — so a transport disconnect or run-cancel
    // that only reached a handler-phase `AbortController` (this file's previous design) had no way
    // to end a still-parked confirmation; `execute()` simply never settled. Routed through the
    // existing `cancel(executionId)` rather than a bespoke handler, so every trigger — an explicit
    // `cancel()` call, a run cancellation, and now a transport disconnect — resolves a pending
    // confirmation and an in-flight handler the exact same way.
    // The new deadline bounds the wait, but cancellation must still release it immediately.
    if (signal?.aborted) {
      return settleEarlyRefusal(commandInvocation, invocation, terminal({ executionId, status: 'cancelled' }));
    }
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
    const validateCommandInput = useRegisteredSchema(commandInvocation, toolId, requestedValidation);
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
      return settleEarlyRefusal(commandInvocation, invocation, gate.refusal);
    }
    const admitted = gate.allowed;
    const approval = approvalCopyOption(invocation);
    let prepared: ReturnType<typeof prepareAdmittedInput>;
    try {
      prepared = prepareAdmittedInput({ admitted, executionId, appendEvent, validateCommandInput, requireConfirmation, hasAssistantApproval: approval.assistantApproval !== undefined });
    } catch (err) {
      cleanupCancellation();
      return failureResult({ executionId, err, timedOut: false, aborted: false });
    }
    if ('failure' in prepared) {
      cleanupCancellation();
      return prepared.failure;
    }
    const call: AdmittedCall = { ...approval, executionId, controller, principal, run, toolId, input: prepared.input, descriptor: admitted.descriptor, handler: admitted.handler,
        summarizeApproval: admitted.summarizeApproval, describeApproval: admitted.describeApproval, quote: admitted.quote, normalizationNotes: admitted.normalizationNotes, invocationRegistry, operationId, nestedReadScope,
        ...(deletesWithoutAsking && { deletesWithoutAsking: bindDeleteSetting({ port: deletesWithoutAsking, call: { principal, run, descriptor: admitted.descriptor } }) }) };
    return dispatchAdmitted({
      call, commandInvocation, commandScope, confirmGate, appendEvent, cleanupCancellation, failureResult, runHandler,
    }, { requireConfirmation, emitSurface });
  }
  return execute;
}
