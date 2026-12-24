import { createElement } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import type { ChatPaneAgent, ChatPaneAgentSelection, ChatPaneRuntimeAccess } from '../../types.js';
import { ChatPane } from '../../components/ChatPane.js';

const ready: ChatPaneAgent = { id: 'claude', name: 'Claude', available: true,
  models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }],
  reasoningOptions: [{ id: 'medium', label: 'Medium' }] };
const pending = { ...ready, discoveryPending: true };
afterEach(() => { vi.useRealTimers(); });

const saved = { agentId: 'claude', model: 'claude-opus-5-5', reasoning: 'medium' };

function mount(runtimeAccess: ChatPaneRuntimeAccess, selection: ChatPaneAgentSelection = saved) {
  return renderWithChatSurfaces(createElement(ChatPane, { transport: createFakeChatTransport(), runtimeAccess,
    selection,
    initialMessages: [{ id: 'reply', role: 'assistant', content: 'Done', runStatus: 'succeeded' }] }));
}

it('refreshes two mismatched launch snapshots with renewed cache lifetimes without losing the draft', async () => {
  vi.useFakeTimers();
  const mismatch: ChatPaneAgent = { ...ready, modelCatalog: { launchFingerprint: 'new', source: 'rpc',
    freshness: 'fresh', coverage: 'account', fetchedAt: 'now', expiresAt: 'later' },
    defaultModelResolution: { status: 'resolved', id: 'claude-opus-5-5', source: 'rpc', resolvedAt: 'now', launchFingerprint: 'old' } };
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
    .mockResolvedValueOnce([mismatch]).mockResolvedValueOnce([mismatch]).mockResolvedValue([ready]);
  mount({ listAgents, getAgentsRefreshAt: () => Date.now() + 15 * 60_000,
    daemonOnline: async () => true, rescanAgents: vi.fn() });
  await act(async () => {});
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Follow up' } });
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(listAgents.mock.calls).toEqual([[], [{ fresh: true }]]);
  expect(screen.getByRole('textbox')).toHaveValue('Follow up');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(listAgents.mock.calls).toEqual([[], [{ fresh: true }], [{ fresh: true }]]);
  expect(screen.getByRole('textbox')).toHaveValue('Follow up');
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
});

it('offers Retry during a slow sweep and keeps refreshing after a failed manual retry', async () => {
  vi.useFakeTimers();
  const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>().mockResolvedValueOnce([pending]).mockResolvedValue([ready]);
  const rescanAgents = vi.fn(async () => { throw new Error('GET /api/agents answered 503'); });
  // No saved model: Send waits for the catalog, so Retry is offered during the whole wait.
  mount({ listAgents, rescanAgents, daemonOnline: async () => true }, { agentId: 'claude', reasoning: 'medium' });
  await act(async () => {});
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Follow up' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
  expect(rescanAgents).toHaveBeenCalledTimes(1);
  expect(screen.getByText("The model catalog didn't load.")).toBeInTheDocument();
  expect(screen.queryByText('GET /api/agents answered 503')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(listAgents).toHaveBeenLastCalledWith({ fresh: true });
  expect(screen.getByRole('textbox')).toHaveValue('Follow up');
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
});

it('offers a working Retry even when the first inventory request fails', async () => {
  vi.useFakeTimers();
  const rescanAgents = vi.fn(async () => [ready]);
  mount({ listAgents: async () => { throw new Error('HTTP 503'); }, rescanAgents, daemonOnline: async () => false });
  await act(async () => {});
  expect(screen.getByText("The model catalog didn't load.")).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
  expect(rescanAgents).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("The model catalog didn't load.")).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Follow up' } });
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
});

it('says nothing about a failed catalog and offers no Retry while the first read is still in flight', async () => {
  vi.useFakeTimers();
  mount({ listAgents: () => new Promise<ChatPaneAgent[]>(() => {}), rescanAgents: vi.fn(), daemonOnline: async () => true });
  await act(async () => {});
  expect(screen.queryByText("The model catalog didn't load.")).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});
