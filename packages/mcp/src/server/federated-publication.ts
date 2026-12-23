/**
 * @module federated-publication
 * Which federated tools one MCP connection shows as the host admits and withdraws connections.
 */
import { isDeepStrictEqual } from 'node:util';
import type { ToolDescriptor, ToolExposurePromotion } from '@jini-ai/core';
import { FEDERATED_TOOL_ID_PREFIX } from '../core/federated-tool-id.js';
import type { McpToolDef } from './tool-protocol.js';

export const isFederatedToolId = (id: string): boolean => id.startsWith(FEDERATED_TOOL_ID_PREFIX);

// A concrete contract is pinned for the connection. Once it changes, a fresh connection
// is needed to publish it, even if subsequent refreshes describe the same replacement.
export function compatibleFederatedIds({ descriptors, pinned, changedContracts }: {
  descriptors: readonly ToolDescriptor[];
  pinned: ToolExposurePromotion['snapshot'];
  changedContracts: Set<string>;
}): string[] {
  const previous = new Map(pinned.tools.map(tool => [tool.descriptor.id, tool.descriptor]));
  const ids: string[] = [];
  for (const descriptor of descriptors) {
    const prior = previous.get(descriptor.id);
    if (prior && !isDeepStrictEqual(federatedContract(prior), federatedContract(descriptor))) {
      changedContracts.add(descriptor.id);
    }
    if (!changedContracts.has(descriptor.id)) ids.push(descriptor.id);
  }
  return ids;
}

function federatedContract(descriptor: ToolDescriptor) {
  const { inputSchema, outputSchema, inputExample, description, readOnly, sideEffects, requiresConfirmation, scheduledSpendApproval } = descriptor;
  return { inputSchema, outputSchema, inputExample, description, readOnly, sideEffects, requiresConfirmation, scheduledSpendApproval };
}

export function isWithdrawnFederatedTool(id: string, admitted: ReadonlySet<string> | undefined): boolean {
  return admitted !== undefined && isFederatedToolId(id) && !admitted.has(id);
}

// Wire names and budgets remain pinned for the session. Only visibility changes, and all
// additions go through the run's normal delegated executor, including its approval checks.
export function syncFederatedTools({ index, delta, visible, createTool }: {
  index: Map<string, McpToolDef>; delta: ToolExposurePromotion; visible: ReadonlySet<string>;
  createTool: (tool: ToolExposurePromotion['snapshot']['tools'][number]) => McpToolDef;
}): boolean {
  let changed = false;
  for (const tool of delta.snapshot.tools) {
    const { id } = tool.descriptor;
    if (!isFederatedToolId(id) || visible.has(id) === index.has(tool.wireName)) continue;
    if (visible.has(id)) index.set(tool.wireName, createTool(tool));
    else index.delete(tool.wireName);
    changed = true;
  }
  return changed;
}
