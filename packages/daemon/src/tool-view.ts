import type { ToolDescriptor } from '@jini-ai/core';
import type { ToolExecutor } from './tool-executor-types.js';

type Pad = Record<string, never>;
/** Remote descriptors remain discovery data; only the owning executor can authorize their calls.
 * The host's optional reviewFederatedApproval port stamps metadata.approval on its captured run
 * descriptors. A remote metadata declaration alone is never evidence of that host review. */
export interface PreparedToolView {
  readonly descriptors: readonly ToolDescriptor[];
  readonly executor: ToolExecutor;
  /** Release the captured connection/grant. Called once, including after late preparation. */
  readonly release?: (required: Pad, optional?: Pad) => void | Promise<void>;
}

function freezeTree({ value }: { value: unknown }, { seen = new WeakSet<object>() }: { seen?: WeakSet<object> } = {}): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  for (const child of Object.values(value)) freezeTree({ value: child }, { seen });
  Object.freeze(value);
}

/** Clone before freezing so a caller cannot mutate a view or freeze the provider's live metadata. */
export function snapshotToolDescriptors(
  { descriptors }: { readonly descriptors: readonly ToolDescriptor[] }, _optional: Pad = {},
): readonly ToolDescriptor[] {
  const ids = new Set<string>();
  for (const { id } of descriptors) {
    if (!id || ids.has(id)) throw new Error(`run tool collision: ${id}`);
    ids.add(id);
  }
  const snapshot = structuredClone(descriptors);
  freezeTree({ value: snapshot });
  return snapshot;
}
