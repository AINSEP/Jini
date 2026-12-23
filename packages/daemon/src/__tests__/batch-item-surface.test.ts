import type { SurfaceEmission, SurfaceEmitter } from '@jini-ai/core';
import { MCP_UI_BATCH_ITEM_META_KEY } from '@jini-ai/protocol/mcp-ui';
import { describe, expect, it, vi } from 'vitest';
import { batchItemEmitter } from '../batch-item-surface.js';

const card: SurfaceEmission = { channel: 'mcp-ui', payload: { resource: { type: 'resource', resource: { uri: 'ui://confirm/a', _meta: { kept: 1 } } } } };

describe('batchItemEmitter', () => {
  it("marks a batch item's card with its index and keeps the exchange lifetime", async () => {
    const emit = vi.fn(async (_emission: SurfaceEmission) => {});
    const exchangeLifetime = { signal: new AbortController().signal, runId: 'run', toolId: 'reset', principalId: 'person', retry: async () => {} };
    const wrapped = batchItemEmitter({ emitSurface: Object.assign(emit, { exchangeLifetime }) as SurfaceEmitter, batchItem: 2 })!;
    await wrapped(card);
    expect(emit.mock.calls[0]![0].payload).toEqual({ resource: { type: 'resource', resource: { uri: 'ui://confirm/a', _meta: { kept: 1, [MCP_UI_BATCH_ITEM_META_KEY]: 2 } } } });
    expect(wrapped.exchangeLifetime).toBe(exchangeLifetime);
  });

  it('leaves a call outside a batch and other channels alone', async () => {
    const emit = vi.fn(async (_emission: SurfaceEmission) => {});
    expect(batchItemEmitter({ emitSurface: emit, batchItem: undefined })).toBe(emit);
    const other = { channel: 'a2ui', payload: card.payload };
    await batchItemEmitter({ emitSurface: emit, batchItem: 0 })!(other);
    expect(emit).toHaveBeenCalledWith(other);
  });
});
