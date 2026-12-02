import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useChatPaneTransport } from '../../hooks/useChatPaneTransport.hooks.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import type { AssistantTransportPorts } from '../../../../../core/assistant-client/transport.js';
import { notices } from '../../../../../core/run-events/__tests__/fixture.js';

function portsFixture(_required: Record<string, never>, _optional = {}) {
  const startAgUiRun = vi.fn(async () => ({ runId: 'ag:1' }));
  const acceptRun = vi.fn(async () => new Response('{}'));
  const ports: AssistantTransportPorts = {
    runsUrl: '/runs', byokTurnUrl: '/byok', byokRunIdPrefix: 'byok:', notices,
    mintId: () => 'id', fetch: vi.fn(), projectPrompt: ({ prompt }) => prompt,
    projectInput: ({ input }) => input, bindRun: () => {}, runBinding: () => undefined,
    followRun: () => {}, acceptRun,
    agUi: {
      startAgUiRun, isAgUiRunId: ({ runId }) => runId.startsWith('ag:'),
      handleAgUiEvent: () => {}, resumeAgUiRun: async () => ({ runId: 'ag:2' }),
      reattachAgUiRun: async () => {}, fetchAgUiRunStatus: async () => null,
      stopAgUiRun: async () => {},
    },
  };
  return { ports, startAgUiRun, acceptRun };
}

it('defaults the pane to AG-UI and retains the transport across stable renders', async () => {
  const { ports, startAgUiRun, acceptRun } = portsFixture({});
  const { result, rerender } = renderHook(() => useChatPaneTransport({ assistantTransportPorts: ports }));
  const transport = result.current;
  rerender();
  expect(result.current).toBe(transport);
  await expect(transport.startRun({ history: [{ id: 'u', role: 'user', content: 'hi' }],
    signal: new AbortController().signal }, { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() }))
    .resolves.toEqual({ runId: 'ag:1' });
  expect(startAgUiRun).toHaveBeenCalledTimes(1);
  expect(acceptRun).not.toHaveBeenCalled();
});

it('preserves an explicit transport without requiring host ports', () => {
  const transport = createFakeChatTransport();
  const { result } = renderHook(() => useChatPaneTransport({ transport }));
  expect(result.current).toBe(transport);
});

it('explains the missing host binding when neither ports nor transport is supplied', () => {
  expect(() => renderHook(() => useChatPaneTransport({})))
    .toThrow('ChatPane requires assistantTransportPorts or an explicit transport');
});
