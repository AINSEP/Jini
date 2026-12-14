import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';
import type { ToolExecutionAuditEvent, ToolExecutionResult, ToolExecutor } from '../tool-executor-types.js';

type ApprovalInput = {
  inner: ToolExecutor;
  required: Parameters<ToolExecutor['execute']>[0];
  result: ToolExecutionResult;
};

/** The executor can require a gate before dispatch and the frontend can then ask its own
 * question. Keep both decisions. Neither the requesting principal nor the CLI is proof of
 * who answered a prompt, and an approval alone never establishes that a write committed. */
function approvalFields({ event, result }: { event: ToolExecutionAuditEvent; result: ToolExecutionResult }): OperationAttributes | undefined {
  if (!Number.isFinite(event.at)) return undefined;
  if (event.phase === 'approval-recorded') {
    const decision = ['approved', 'declined', 'expired', 'abandoned'].find(value => event.detail === `frontend approval: ${value}`);
    if (!decision) return undefined;
    return { 'tool.frontend_approval': decision, 'tool.frontend_approval_at_ms': event.at };
  }
  if (event.phase === 'confirmed') return { 'tool.confirmation': 'approved', 'tool.confirmation_at_ms': event.at };
  if (event.phase === 'confirmation-denied') return { 'tool.confirmation': 'declined', 'tool.confirmation_at_ms': event.at };
  if (event.phase === 'timed-out' && result.approvalTimedOut) {
    return { 'tool.approval_timeout_at_ms': event.at };
  }
  return undefined;
}

function fromAudit({ inner, required, result }: ApprovalInput): OperationAttributes | undefined {
  const { executionId } = result;
  const audit = inner.getAuditRecord({ executionId });
  if (!audit || audit.executionId !== executionId || audit.runId !== required.run.id ||
      audit.toolId !== required.toolId || audit.principalId !== required.principal.id) return undefined;
  const fields: Record<string, string | number> = {};
  for (const event of audit.events) Object.assign(fields, approvalFields({ event, result }));
  if (Object.keys(fields).length === 0) return undefined;
  // Only the executor's opaque UUID is a correlation key. Host strings may carry user content.
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(executionId)) fields['tool.execution_id'] = executionId;
  return fields;
}

/** A missing, evicted or unreadable audit cannot change the actual execution result. */
export function approvalEvidence(input: ApprovalInput): OperationAttributes | undefined {
  return orFallbackSync({ work: () => fromAudit(input), fallback: undefined, step: 'Read tool approval audit' });
}
