/**
 * @module batch-item-surface
 *
 * Marks the cards a batch item raises. One batched tool call can show several cards, and its result
 * is one list of per-item outcomes, so each card carries its item's index for a chat to read its own
 * outcome, also after a reload. The mark rides on the resource's `_meta`, which never reaches a model.
 */
import type { SurfaceEmission, SurfaceEmitter } from '@jini-ai/core';
import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import { MCP_UI_BATCH_ITEM_META_KEY } from '@jini-ai/protocol/mcp-ui';

/** Returns `emitSurface` itself for a call that is not a batch item. @complexity O(1). */
export function batchItemEmitter(
  { emitSurface, batchItem }: { emitSurface: SurfaceEmitter | undefined; batchItem: number | undefined },
  _options = {},
): SurfaceEmitter | undefined {
  if (emitSurface === undefined || batchItem === undefined) return emitSurface;
  const marked = (emission: SurfaceEmission) => emitSurface(withBatchItem({ emission, batchItem }));
  const { exchangeLifetime } = emitSurface;
  return exchangeLifetime === undefined ? marked : Object.assign(marked, { exchangeLifetime });
}

/** Shallow copies only; anything that is not an MCP-UI resource passes through unchanged. */
function withBatchItem({ emission, batchItem }: { emission: SurfaceEmission; batchItem: number }, _options = {}): SurfaceEmission {
  const envelope = { value: emission.payload['resource'] };
  if (emission.channel !== 'mcp-ui' || !isRecord(envelope)) return emission;
  const resource = { value: envelope.value['resource'] };
  if (!isRecord(resource)) return emission;
  const meta = { value: resource.value['_meta'] };
  const marked = { ...resource.value, _meta: { ...(isRecord(meta) ? meta.value : {}), [MCP_UI_BATCH_ITEM_META_KEY]: batchItem } };
  return { ...emission, payload: { ...emission.payload, resource: { ...envelope.value, resource: marked } } };
}
