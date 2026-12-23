import { RecordVersionConflictError } from '@jini-ai/core/optimistic-concurrency';
import { redactSecrets, ToolInputError } from '@jini-ai/core';
import { TOOL_PERMISSION_REFUSAL } from '@jini-ai/core/tool-permissions';
import type { ToolExecutionErrorKind, ToolExecutionResult } from './tool-executor-types.js';

const REFUSAL_MESSAGE = 'You are not allowed to do this.';

/** Carries a settled child refusal through the parent's handler without changing its classification. */
export class NestedToolPermissionRefusal extends Error {
  readonly [TOOL_PERMISSION_REFUSAL] = true;
}

function permissionRefusalOf(error: unknown): string | true | undefined {
  if (!(error instanceof Error) || !(TOOL_PERMISSION_REFUSAL in error)) return undefined;
  const refusal = error[TOOL_PERMISSION_REFUSAL];
  return typeof refusal === 'string' || refusal === true ? refusal : undefined;
}

/** Classify permission denials before input errors so a denial never invites argument recovery. */
export function handlerErrorKind({ error }: { error: unknown }): ToolExecutionErrorKind {
  if (permissionRefusalOf(error) !== undefined) return 'forbidden';
  return error instanceof ToolInputError || error instanceof RecordVersionConflictError ? 'validation' : 'internal';
}

/** The evaluator's diagnostic message is private, so disclose only the structured permission. */
export function permissionRefusalMessage({ error }: { error: unknown }): string {
  if (error instanceof NestedToolPermissionRefusal) return error.message;
  const permission = permissionRefusalOf(error);
  if (typeof permission === 'string' && permission.length > 0) {
    return redactSecrets({ input: `${REFUSAL_MESSAGE} Required permission: ${permission}.` });
  }
  return REFUSAL_MESSAGE;
}

/** A refusal carries only its public message across boundaries, with no incident or retry metadata. */
export function settledPermissionRefusal({ executionId, error }: Pick<ToolExecutionResult, 'executionId' | 'error'>): ToolExecutionResult & { error: string } {
  return { executionId, status: 'failed', errorKind: 'forbidden', error: redactSecrets({ input: error || REFUSAL_MESSAGE }) };
}
