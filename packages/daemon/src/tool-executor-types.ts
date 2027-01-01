import type { CommandLifecycleOptions } from './command-lifecycle.js';
import type { ToolFailureReporter } from './tool-recovery/observability.js';
import type { AssistantApprovalCopy, CommandInputRecovery, ToolApprovalFormatter, ToolApprovalPresentation } from '@jini-ai/core';
import type { CommandInspection } from '@jini-ai/core/tool-command-validation';
import type { ToolInputFailureStage } from '@jini-ai/protocol';
import type { ToolExecutionPhase, ToolExecutionStatus } from '@jini-ai/core/contracts/site/daemon-tool-audit';
export type { ToolExecutionPhase, ToolExecutionStatus } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import type { ToolAuthorizationContext } from '@jini-ai/core';
import type { Principal, RunRef, ToolDescriptor, AuthorizationDecision, SurfaceEmitter, ToolRegistry, ToolHandler, ToolOutputValidator, ToolOutputMismatchReporter, ToolSpendAuthorization, ToolRegistration } from '@jini-ai/core';
import type { ToolInvocationAuthorization } from '@jini-ai/core/composition';
import type { PrepareToolGuidance } from "@jini-ai/core/contracts/site/daemon";


export type ConfirmationDecision = 'confirm' | 'deny';

export interface ToolConfirmationRequest {
  /** Display-only copy. Render separately from the tool and arguments on this request. */
  readonly assistantApproval?: AssistantApprovalCopy;
  readonly executionId: string;
  /** Remaining lifetime of a durable command preview. */
  readonly expiresInMs?: number;
  /** Close the prompt when its execution stops waiting. */
  readonly signal?: AbortSignal;
  readonly principal: Principal;
  readonly run: RunRef;
  readonly tool: ToolDescriptor;
  readonly input: unknown;
  /** Derived from the registered definition and validated arguments for the human card. */
  readonly presentation?: ToolApprovalPresentation;
}

/**
 * The transport-supplied seam for the two touchpoints a headless kernel
 * cannot render itself. Both are optional: a tool whose `ToolPolicy`
 * always resolves definitively needs no `onAuthorize`, and a tool with
 * `requiresConfirmation` unset has no default prompt; a host may strengthen a single call with `requireConfirmation: true`.
 */
export interface ExecutionDelegate {
  /**
   * Consulted only when the tool's own `ToolPolicy.authorize` already
   * returned `'allow'` — an additional transport-level veto (e.g. "does
   * this session actually have an active grant for this tool"), not a
   * replacement for the policy. Returning `'deny'` (or a Promise resolving
   * to `'deny'`) overrides an `'allow'` from the policy; omitting
   * `onAuthorize` entirely leaves the policy's decision as final.
   */
  onAuthorize?(request: ToolAuthorizationContext): AuthorizationDecision | Promise<AuthorizationDecision>;
  /**
   * Notified when a tool requiring confirmation is about to run. Return a
   * decision (sync value or Promise) to supply it inline; return/resolve
   * `undefined` — including simply omitting `onConfirm` — to signal "I'll
   * call `resumeConfirmation` later" instead. Note the synchronous-`void`
   * case is what actually parks the wait: an `async` implementation that
   * resolves to `undefined` is treated as "the decision is `undefined`"
   * (denied) rather than "pending" — an implementation that wants the
   * resumable path should return a bare `undefined`, not a resolved
   * Promise of one. See the module doc for why.
   */
  onConfirm?(request: ToolConfirmationRequest): ConfirmationDecision | Promise<ConfirmationDecision> | void;
}

export interface ToolExecutionAuditEvent {
  readonly phase: ToolExecutionPhase;
  readonly at: number;
  readonly detail?: string;
}

export interface ToolExecutionAuditRecord {
  readonly executionId: string;
  readonly toolId: string;
  readonly principalId: string;
  readonly operationId?: string;
  readonly runId: string;
  readonly events: readonly ToolExecutionAuditEvent[];
}

/**
 * Distinguishes a `'failed'` execution's cause, for a transport-facing status mapping that needs to
 * answer with a 4xx rather than fold every failure into one redacted 5xx. `'validation'` means a
 * handler (or a validator it called, e.g. `@jini-ai/cms`'s `registration-kit.ts` `requireString`)
 * threw `@jini-ai/core`'s `ToolInputError` — the caller's input was the problem, and a different call
 * would succeed. `'forbidden'` means the caller lacks authorization and changing the arguments
 * will not grant it. `'internal'` is everything else a handler can throw, where retrying with different
 * input has no reason to help.
 *
 * Absent for every status other than `'failed'` — `'timed-out'`/`'cancelled'` are already their own
 * distinct statuses a transport maps independently, and `'denied'`/`'confirmation-denied'` carry no
 * thrown error to classify.
 */
export type ToolExecutionErrorKind = 'validation' | 'forbidden' | 'internal';

export interface ToolExecutionResult {
  /** Value-free rewrites, retained even when output text is truncated. */
  readonly normalizationNotes?: readonly string[];
  readonly executionId: string;
  readonly status: ToolExecutionStatus;
  /** Only the human wait expired. An ordinary execution timeout cannot prove the action never ran. */
  readonly approvalTimedOut?: true;
  readonly output?: unknown;
  /** A writer explicitly reported a durable commit during this invocation. */
  readonly workSaved?: true;
  /** Opaque receipt for a committed reversible command. */
  readonly receiptId?: string;
  readonly truncated?: boolean;
  readonly error?: string;
  readonly recordIds?: readonly string[];
  readonly errorCode?: string;
  readonly errorId?: string;
  /** Set only when `status === 'failed'` — see {@link ToolExecutionErrorKind}. */
  readonly errorKind?: ToolExecutionErrorKind;
  /** Forward with validation details when adapting a refusal to an unavailable result. */
  readonly dispatch?: import('@jini-ai/core').ToolInputError['dispatch'];
  readonly failureStage?: ToolInputFailureStage;
  readonly inputRecovery?: CommandInputRecovery;
}

/** Captured host scope for scripts that delegate a read through the local executor. */
export type NestedReadScope = (required: { toolId: string }) => CommandInspection | undefined;

export interface ToolExecutor {
  /**
   * @param emitSurface - Transport-supplied seam letting the handler push a human-only surface into
   * the run's event stream *before* this call settles. Omit for a caller with no run event stream;
   * see `@jini-ai/core`'s `SurfaceEmitter` for why a handler that waits on a human needs it.
   * @param requireConfirmation - Strengthens this call only; cannot bypass a descriptor confirmation.
   * @throws {ToolInputError} If `toolId` isn't registered, with up to eight registered prefix matches.
   */
  execute(args: { readonly principal: Principal; readonly run: RunRef; readonly toolId: string; readonly input: unknown; readonly operationId?: string; readonly commandScope?: string; readonly assistantApproval?: AssistantApprovalCopy }, optionalArgs?: { readonly signal?: AbortSignal; readonly emitSurface?: SurfaceEmitter; readonly requireConfirmation?: true; readonly validateCommandInput?: true; readonly commandContract?: CommandInspection; readonly nestedReadScope?: NestedReadScope | undefined }
  ): Promise<ToolExecutionResult>;
  /** @throws If `executionId` has no confirmation currently pending (already resumed, never required one, or unknown). */
  resumeConfirmation(args: { readonly executionId: string; readonly decision: ConfirmationDecision }): void;
  /** Cancels an in-flight execution, unblocking a still-pending confirmation. No-op if `executionId` is already terminal or unknown. */
  cancel(args: { readonly executionId: string }): void;
  getAuditRecord(args: { readonly executionId: string }): ToolExecutionAuditRecord | null;
}

export type { PrepareToolGuidance } from "@jini-ai/core/contracts/site/daemon";

/**
 * Checks a tool's raw settled output against its declared `outputSchema`. `'enforce'` turns a
 * mismatch into one fixed internal failure; `'report'` emits one value-free diagnostic and keeps the
 * normal result. The host picks the mode and supplies the validator; the executor reads no ambient
 * configuration.
 */
export type ToolOutputValidation = {
  readonly mode: 'json-schema';
  readonly reportMismatch: (event: { toolId: string; code: 'TOOL_OUTPUT_SCHEMA_MISMATCH'; field: string }) => void;
} | {
  readonly mode: 'enforce' | 'report';
  readonly validator: ToolOutputValidator;
  readonly reportMismatch: ToolOutputMismatchReporter;
};

export interface CreateToolExecutorOptions {
  /** Stable affected resources across tools. Undefined uses common item identifiers. */
  readonly writeKeys?: (call: { toolId: string; input: unknown }) => readonly string[] | undefined;
  /** Durable card store scoped to one executor owner. Commit synchronously or throw.
   * Save before rendering. Take atomically removes a live wait exactly once.
   * On startup, atomically close leftover cards and retire their waits without dispatch. */
  readonly confirmations?: {
    save(card: { executionId: string; runId: string; toolId: string; principalId: string }): void;
    take(card: { executionId: string }): boolean;
    closePending(input: { reason: string }): void;
  };
  /** Observe actual confirmation waits without changing the gate's decision. */
  readonly onApprovalWait?: (args: { runId: string; id: string; pending: boolean }) => void;
  /** Opt-in reversible command lifecycle. Its journal owns the transaction and replay state. */
  readonly commandLifecycle?: CommandLifecycleOptions;
  /** Report original faults before projecting their safe result and audit detail. */
  readonly failureReporting?: { readonly reporter?: ToolFailureReporter | undefined };

  readonly prepareGuidance?: PrepareToolGuidance;
  /** Omit to settle every output unchecked, which is also what a tool with no `outputSchema` gets. */
  readonly outputValidation?: ToolOutputValidation;
  /** Host redaction for nested internal failures only; top-level failures keep their wrapper path. */
  readonly redactNestedFailure?: (required: { result: ToolExecutionResult; toolId: string; runId: string; principalId: string }) => string | undefined;
  /** Settle a nested call before its result is raised in the parent handler. */
  readonly settleNestedFailure?: (required: { result: ToolExecutionResult; toolId: string; runId: string }) => ToolExecutionResult;
  readonly registry: ToolRegistry;
  readonly delegate?: ExecutionDelegate;
  /** Injectable clock for audit timestamps — defaults to `Date.now`. Test-only hook. */
  readonly now?: () => number;
  /** Cap on retained finished audit records, oldest evicted first. See {@link DEFAULT_MAX_AUDIT_RECORDS}. */
  readonly maxAuditRecords?: number;
}

/** The `'allow'` arm of an authorization outcome — the only one that carries a handler. */
export type AllowedInvocation = Extract<ToolInvocationAuthorization, { decision: 'allow' }>;

/** Everything `runHandler` needs about one authorized (and, if required, confirmed) call. */
export interface AdmittedCall {
  readonly order: { cleared(): void; holdForApproval(): void };
  readonly assistantApproval?: AssistantApprovalCopy;
  readonly executionId: string;
  readonly operationId?: string | undefined;
  readonly controller: AbortController;
  readonly principal: Principal;
  readonly run: RunRef;
  readonly toolId: string;
  readonly input: unknown;
  readonly descriptor: ToolDescriptor;
  readonly handler: ToolHandler;
  readonly quote?: ToolRegistration['quote'];
  readonly spend?: ToolSpendAuthorization;
  readonly summarizeApproval?: ToolApprovalFormatter | undefined;
  readonly describeApproval?: ToolRegistration['describeApproval'];
  readonly normalizationNotes: readonly string[];
  readonly invocationRegistry: ToolRegistry;
  readonly ancestorExecutionIds?: readonly string[];
  readonly nestedReadScope?: NestedReadScope | undefined;
}

export type ExecutorExecute = (required: Parameters<ToolExecutor['execute']>[0], optional?: NonNullable<Parameters<ToolExecutor['execute']>[1]> & { invocationRegistry?: ToolRegistry; ancestorExecutionIds?: readonly string[] }) => Promise<ToolExecutionResult>;

/** Compatibility name for Core's canonical executor authorization context. */
export type ToolAuthorizationRequest = ToolAuthorizationContext;
