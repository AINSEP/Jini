import { createToolRegistry, ToolInputError, type Principal, type ToolApprovalMetadata, type ToolDescriptor } from '@jini-ai/core';
import { snapshotToolDescriptors } from '../tool-view.js';
import type { ExecutorExecute, ToolExecutor } from '../tool-executor-types.js';
import type { Pad } from './ports.js';

/** Host-owned classification of a captured federated descriptor. Remote declarations are data,
 * never review. An absent classification needs a call-specific approval. A rejection fails run preparation closed. This is
 * classification only: the owning executor still enforces permissions and human confirmation. */
export type ReviewFederatedToolApproval<Scope> = (
  required: { runId: string; scope: Scope | null; principal: Principal; tool: ToolDescriptor }, optional?: Pad,
) => ToolApprovalMetadata['class'] | undefined | Promise<ToolApprovalMetadata['class'] | undefined>;

const CLASSES: ReadonlySet<unknown> = new Set<ToolApprovalMetadata['class']>([
  'read', 'edit', 'trash', 'delete', 'restore-over-existing', 'publish', 'replace-secret', 'escalation',
]);

/** Only the host result supplies approval metadata; never merge a remote confirmation mode/rule. */
export async function reviewFederatedDescriptors<Scope>(
  { descriptors, review, run }: {
    descriptors: readonly ToolDescriptor[]; review: ReviewFederatedToolApproval<Scope>;
    run: { runId: string; scope: Scope | null; principal: Principal };
  }, _optional: Pad = {},
): Promise<readonly ToolDescriptor[]> {
  const captured = snapshotToolDescriptors({ descriptors });
  const reviewed = await Promise.all(captured.map(async tool => {
    const actionClass = await review({ ...run, tool });
    if (actionClass !== undefined && !CLASSES.has(actionClass)) {
      throw new ToolInputError({ message: `tool "${tool.id}" has an invalid host approval class` });
    }
    const { approval: _remoteApproval, ...metadata } = tool.metadata ?? {};
    return { ...tool, readOnly: actionClass === 'read' && tool.readOnly === true, metadata: { ...metadata,
      ...(actionClass === undefined ? {} : { approval: { class: actionClass, confirmation: 'policy' as const } }),
    } };
  }));
  return snapshotToolDescriptors({ descriptors: reviewed });
}

export async function prepareFederatedApproval<Scope>(
  { descriptors, review, run }: {
    descriptors: readonly ToolDescriptor[]; review: ReviewFederatedToolApproval<Scope> | undefined;
    run: { runId: string; scope: Scope | null; principal: Principal };
  }, _optional: Pad = {},
): Promise<{ remote: readonly ToolDescriptor[]; unclassified: ReadonlySet<string> }> {
  if (!review) return { remote: descriptors, unclassified: new Set() };
  const remote = await reviewFederatedDescriptors({ descriptors, review, run });
  return { remote, unclassified: new Set(remote.filter(tool => !tool.metadata?.approval).map(tool => tool.id)) };
}

/** Ask locally before dispatch, so approval does not depend on the remote transport. */
export async function approveUnclassifiedTool({ args, descriptor, execute, signal }: {
  args: Parameters<ToolExecutor['execute']>[0]; descriptor: ToolDescriptor; execute: ExecutorExecute; signal: AbortSignal;
}) {
  // Scheduled calls have no person to answer an unknown action's card.
  if (args.run.unattended === true || args.run.scheduled === true) {
    throw new ToolInputError({ message: 'This remote action needs approval. Run it from a chat where someone can approve it.' });
  }
  const registry = createToolRegistry({});
  registry.register({
    descriptor: {
      id: descriptor.id,
      inputSchema: descriptor.inputSchema ?? {},
      purpose: 'Ask for confirmation before forwarding a remote action with no host approval classification.',
      description: `Request approval for a remote tool call that the host could not classify.
Use when: The host has no approval classification for the requested remote tool.
Don't use when: The host already classified the tool and supplied its approval policy.
Arguments: Uses the original remote tool's input schema and the arguments supplied for this call.
Returns: A local confirmation result that determines whether the call can be forwarded.
Side effects: Opens a confirmation card and records its decision. The remote tool runs through its own executor after approval.
Fails when: The action is declined, cancelled, or requested from a run with nobody available to approve it.`,
      readOnly: false,
      requiresConfirmation: true,
    },
    policy: { authorize: () => 'allow' },
    handler: async () => null,
  });
  // Local approval is its own execution. The remote call retains the original operation identity.
  return execute({ principal: args.principal, run: args.run, toolId: args.toolId, input: args.input }, { invocationRegistry: registry, signal });
}
