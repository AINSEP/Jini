import { act, renderHook } from '@testing-library/react';
import type { SurfaceEmission } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';

it('renders host-only request cards in the same transcript and disposes its listener', () => {
  let receive!: (emission: SurfaceEmission) => void;
  const dispose = vi.fn();
  const subscribeToSurfaces = (listener: typeof receive) => { receive = listener; return dispose; };
  const hook = renderHook(() => useChatPane({ transport: createFakeChatTransport(), agents: [], subscribeToSurfaces }));
  act(() => receive({ channel: 'mcp-ui', payload: { resource: { uri: 'ui://confirmation/1' } } }));
  expect(hook.result.current.conversation.messages).toMatchObject([{ role: 'assistant', content: '', events: [
    { kind: 'ext', name: 'mcp-ui', data: { uri: 'ui://confirmation/1' } },
  ] }]);
  hook.unmount(); expect(dispose).toHaveBeenCalledOnce();
});

it('preserves the complete payload of a non-MCP host surface without starting a run', () => {
  const listeners = new Set<(emission: SurfaceEmission) => void>();
  const transport = createFakeChatTransport();
  const dispose = vi.fn((listener: (emission: SurfaceEmission) => void) => { listeners.delete(listener); });
  const subscribeToSurfaces = (listener: (emission: SurfaceEmission) => void) => {
    listeners.add(listener);
    return () => dispose(listener);
  };
  const hook = renderHook(() => useChatPane({ transport, agents: [], subscribeToSurfaces }));
  const payload = { message: { surfaceId: 'preview', components: [{ id: 'heading', text: 'Review deployment' }] }, revision: 2 };
  expect(listeners.size).toBe(1);
  act(() => { for (const receive of listeners) receive({ channel: 'a2ui', payload }); });
  const messages = hook.result.current.conversation.messages;
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ role: 'assistant', content: '', events: [{ kind: 'ext', name: 'a2ui', data: payload }] });
  expect(messages[0]).not.toHaveProperty('runId');
  expect(transport.calls).toEqual([]);
  hook.unmount();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(0);
});
