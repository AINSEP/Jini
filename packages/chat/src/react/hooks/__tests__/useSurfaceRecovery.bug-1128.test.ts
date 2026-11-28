import { act, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { McpUiToolCall, UIResource } from '@jini-ai/protocol/mcp-ui';
import { useSurfaceRecovery } from '../useSurfaceRecovery.js';
import { SURFACE_EXCHANGE_META } from '../../../core/surface-recovery.js';

function deferredAnswer() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  return { promise, resolve };
}

test('BUG J-B50: settling an older answer does not prevent aborting the newer answer on unmount', async () => {
  const first = deferredAnswer();
  const second = deferredAnswer();
  const signals = new Map<unknown, AbortSignal>();
  const resource: UIResource = { type: 'resource', resource: {
    uri: 'ui://card/old', mimeType: 'text/html', text: '<form></form>',
    _meta: { [SURFACE_EXCHANGE_META]: { exchangeId: 'old', toolId: 'save', runId: 'run' } },
  } };
  const caller = Object.assign(vi.fn(), {
    restore: vi.fn(async () => {}),
    answer: ({ call, signal }: { call: McpUiToolCall; signal: AbortSignal }) => {
      const id = call.arguments.id;
      signals.set(id, signal);
      if (id === 'a') return first.promise;
      if (id === 'b') return second.promise;
      throw new Error('unexpected answer');
    },
  });
  const { result, unmount } = renderHook(() => useSurfaceRecovery({
    resource, call: { name: 'save', input: {} }, runStreaming: true, onToolCall: caller,
  }));
  const answer = result.current.onToolCall!;
  const older = answer({ name: 'save', arguments: { id: 'a' } });
  const newer = answer({ name: 'save', arguments: { id: 'b' } });
  await act(async () => { first.resolve('first'); await older; });
  const newerSignal = signals.get('b');
  expect(newerSignal?.aborted).toBe(false);

  unmount();
  second.resolve('second');
  await newer;

  expect(newerSignal?.aborted).toBe(true);
});
