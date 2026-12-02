import { ToolInputError, type Principal, type ToolApprovalMetadata, type ToolDescriptor } from '@jini-ai/core';
import { snapshotToolDescriptors } from '../tool-view.js';
import type { Pad } from './ports.js';

/** Host-owned classification of a captured federated descriptor. Remote declarations are data,
 * never review. Undefined refuses execution; rejection fails run preparation closed. This is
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

/** Opted-in hosts require positive review even when a remote claims to be read-only. */
export function assertFederatedApprovalReviewed(
  { toolId, unclassified }: { toolId: string; unclassified: ReadonlySet<string> }, _optional: Pad = {},
): void {
  if (unclassified.has(toolId)) {
    throw new ToolInputError({ message: `tool "${toolId}" has no host-reviewed approval classification` });
  }
}
