/**
 * @module delete-approval
 * The delete approval one owner turn hands its agent. A leaf module, so both the live chat and the
 * one-shot launch can use it without importing the executor.
 */
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import type { RunLifecycle } from '../../run-lifecycle.js';
import { duringApprovalWait } from './approval-wait.js';

export function deleteApprovalBinding(
  port: DeleteApprovalPort | undefined,
  lifecycle: RunLifecycle | undefined,
  runId: string,
) {
  if (!port) return undefined;
  const { validatePath } = port;
  return {
    ...(validatePath ? { validatePath: validatePath.bind(port) } : {}),
    requestApproval: (...[proposal, context]: Parameters<typeof port.requestApproval>) => lifecycle
      ? duringApprovalWait({ lifecycle }, runId, context.signal, () => port.requestApproval(proposal, context))
      : port.requestApproval(proposal, context),
  };
}

/** An unattended run never uses the setting that lets an interactive user waive a missing card. */
export function waivesDeleteCard({ approvals, agentBehavior }: {
  approvals?: 'unattended' | object | undefined; agentBehavior?: AgentBehaviorSettings | undefined;
}) {
  return approvals !== 'unattended' && agentBehavior?.allowDeleteWithoutApproval === true;
}
