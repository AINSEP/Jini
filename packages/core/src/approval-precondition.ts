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
  capturePrecondition(required: { input: unknown; ctx: ToolExecutionContext }): Promise<ApprovalPrecondition> | ApprovalPrecondition;
  execute(required: {
    ctx: ToolExecutionContext;
    precondition: ApprovalPrecondition;
    run: ToolHandler;
  }, optional?: ToolExecutionOptions): Promise<unknown>;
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
