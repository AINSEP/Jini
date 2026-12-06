import { ToolInputError, type Principal, type RunRef, type SurfaceEmission, type SurfaceEmitter, type ToolHandler } from '@jini-ai/core';
import type { DelegatedOperationReceipt } from '@jini-ai/protocol';

export type DelegatedOperationOutcome =
  | { readonly status: 'completed'; readonly output?: unknown }
  | { readonly status: 'pending'; readonly approval?: SurfaceEmission }
  | { readonly status: 'denied'; readonly reason?: string };

/** Owns target authorization, exact approval and stable-operation replay in the host. */
export type DelegatedOperationDispatcher = (required: {
  readonly operationId: string;
  readonly toolId: string;
  readonly principal: Principal;
  readonly run: RunRef;
  readonly input: unknown;
  readonly signal: AbortSignal;
}) => DelegatedOperationOutcome | Promise<DelegatedOperationOutcome>;

/** Register as the target's handler, not as an alternate executor. Native gates always run first. */
export function createDelegatedOperationHandler(
  { toolId, dispatch }: { toolId: string; dispatch: DelegatedOperationDispatcher },
): ToolHandler {
  return async ({ operationId, principal, run, input, signal }, { emitSurface } = {}): Promise<DelegatedOperationReceipt> => {
    if (operationId === undefined) throw new ToolInputError({ message: 'This tool requires a host operation ID. Use the host operation gateway.' });
    signal.throwIfAborted();
    const outcome = await dispatch({ operationId, toolId, principal, run, input, signal });
    signal.throwIfAborted();
    return receiptFor({ outcome, operationId, emitSurface });
  };
}

async function receiptFor(
  { outcome, operationId, emitSurface }: { outcome: DelegatedOperationOutcome; operationId: string; emitSurface: SurfaceEmitter | undefined },
): Promise<DelegatedOperationReceipt> {
  switch (outcome.status) {
    case 'completed': return { status: 'completed', operationId, ...(outcome.output === undefined ? {} : { output: outcome.output }) };
    case 'denied': return { status: 'denied', operationId, ...(outcome.reason === undefined ? {} : { reason: outcome.reason }) };
    case 'pending': break;
    default: throw new Error('The host did not return a delegated operation decision.');
  }
  if (outcome.approval) {
    if (!emitSurface) throw new ToolInputError({ message: 'Open the owner approval surface to review this pending operation.' });
    // A sealed approval card belongs to the owner stream, not the MCP receipt.
    await emitSurface(outcome.approval);
  }
  return { status: 'pending', operationId, started: false };
}
