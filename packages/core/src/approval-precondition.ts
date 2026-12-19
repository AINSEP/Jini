import { ToolInputError } from './tool-input-errors.js';
import type { ToolExecutionContext, ToolExecutionOptions, ToolHandler } from './tool-registry.js';

/** An approval binds one exact resource and target to an opaque optimistic token. */
export interface ApprovalPrecondition {
  readonly resourceKey: string;
  readonly targetId: string;
  readonly token: string;
}

/** The policy reads the binding before review and again before execution.
 * The tool still owns the atomic revision check at its effect boundary. */
export interface ApprovalPreconditionPort {
  /** Read the state for the given context. Called for the preview and again before the effect. */
  capturePrecondition(required: { input: unknown; ctx: ToolExecutionContext }): Promise<ApprovalPrecondition> | ApprovalPrecondition;
  execute(required: {
    ctx: ToolExecutionContext;
    precondition: ApprovalPrecondition;
    run: ToolHandler;
  }, optional?: ToolExecutionOptions): Promise<unknown>;
}

export async function snapshotApprovalPrecondition(
  { ctx, port }: { ctx: ToolExecutionContext; port: ApprovalPreconditionPort | 'stateless' | undefined },
  _optional = {},
): Promise<ApprovalPrecondition | undefined> {
  // Runtime callers must make the same declaration as typed registrations.
  if (!port) throw new ToolInputError({ message: 'An approval policy must declare a revision reader or opt out for a stateless action.' });
  if (port === 'stateless') return undefined;
  const precondition = await port.capturePrecondition({ input: ctx.input, ctx });
  // A missing or incomplete binding cannot support review when a reader was declared.
  if (typeof precondition?.resourceKey !== 'string' || typeof precondition.targetId !== 'string'
    || typeof precondition.token !== 'string') {
    throw new ToolInputError({ message: 'The action target could not be verified.' });
  }
  // A preview formatter may expose the binding but must not change what apply checks.
  return Object.freeze({ ...precondition });
}


export class ApprovalChangedError extends ToolInputError {
  readonly code = 'CHANGED';

  constructor() {
    super({ message: 'The action target changed after approval was requested. Review it and request approval again.' });
    this.name = 'ApprovalChangedError';
  }
}

export async function revalidateApprovalPrecondition(
  { ctx, precondition, port }: { ctx: ToolExecutionContext; precondition: ApprovalPrecondition; port: ApprovalPreconditionPort },
  _optional = {},
): Promise<void> {
  try {
    const current = await port.capturePrecondition({ input: ctx.input, ctx });
    // The same token on a different target does not validate the reviewed action.
    if (current.resourceKey === precondition.resourceKey && current.targetId === precondition.targetId
      && current.token === precondition.token) return;
  } catch {
    // An unavailable reader leaves the reviewed revision unverified.
    throw new ApprovalChangedError();
  }
  throw new ApprovalChangedError();
}
