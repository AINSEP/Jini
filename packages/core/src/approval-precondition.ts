import type { ToolExecutionContext, ToolExecutionOptions, ToolHandler } from './tool-registry.js';

/** An approval binds one exact resource and target to an opaque optimistic token. */
export interface ApprovalPrecondition {
  readonly resourceKey: string;
  readonly targetId: string;
  readonly token: string;
}

/** A tool owns the atomic check at its effect boundary. The engine only carries the binding. */
export interface ApprovalPreconditionPort {
  capturePrecondition(required: { input: unknown; ctx: ToolExecutionContext }): Promise<ApprovalPrecondition> | ApprovalPrecondition;
  execute(required: {
    ctx: ToolExecutionContext;
    precondition: ApprovalPrecondition;
    run: ToolHandler;
  }, optional?: ToolExecutionOptions): Promise<unknown>;
}
