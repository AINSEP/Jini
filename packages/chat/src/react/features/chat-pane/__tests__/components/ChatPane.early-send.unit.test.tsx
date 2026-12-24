/** Send does not wait for a pending model catalog once the user has a saved or picked model. */
import { useState, type ReactElement } from 'react';
import { act, fireEvent, render, screen } from '../../../../__tests__/ui-kit-render-support.js';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { AgentRuntimePicker } from '../../components/AgentRuntimePicker.js';
import { ChatPane } from '../../components/ChatPane.js';
import { useChatPane, type UseChatPaneOptions, type UseChatPaneResult } from '../../hooks/useChatPane.hooks.js';
import { resolveChatPaneReadiness } from '../../readiness.js';
import type { ChatPaneAgent, ChatPaneRuntimeAccess } from '../../types.js';

beforeEach(() => __resetComposerDraftCacheForTests());
afterEach(() => { vi.useRealTimers(); });

const engine: ChatPaneAgent = { id: 'engine', name: 'Engine', available: true,
  models: [{ id: 'model-1', label: 'Model One' }], reasoningOptions: [{ id: 'high', label: 'High' }] };
const other: ChatPaneAgent = { id: 'other', name: 'Other', available: true, models: [{ id: 'model-9', label: 'Model Nine' }] };
/** Provisional rows that do not list the saved model or its effort. */
const saved = { agentId: 'engine', model: 'model-2', reasoning: 'max' };
const pendingEngine: ChatPaneAgent = { ...engine, discoveryPending: true };

/** The real pane state driving the real picker, as `ChatPane` wires them. */
function mountPicker(options: (pending: boolean) => UseChatPaneOptions) {
  const current = {} as { pane: UseChatPaneResult; settle: () => void };
  function Harness(): ReactElement {
    const [pending, setPending] = useState(true);
    const pane = useChatPane(options(pending));
    Object.assign(current, { pane, settle: () => setPending(false) });
    return <AgentRuntimePicker agents={options(pending).agents} value={pane.selection} onChange={pane.setSelection} />;
  }
  render(<Harness />);
  return current;
}

describe('sending while the catalog is pending', () => {
  it('sends exactly the saved model and effort, and writes nothing back until the list settles', async () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const view = mountPicker((pending) => ({ transport, agents: [{ ...engine, discoveryPending: pending }],
      initialSelection: saved, initialDraft: 'Hello', onSelectionChange,
      runContext: ({ selection }) => ({ model: selection.model, reasoning: selection.reasoning }) }));
    expect(view.pane.readiness).toEqual({ status: 'ready', reason: null, selection: saved });
    await act(() => view.pane.send());
    expect(transport.calls[0]?.input).toMatchObject({ agentId: 'engine', context: { model: 'model-2', reasoning: 'max' } });
    expect(onSelectionChange).not.toHaveBeenCalled();
    act(() => view.settle());
    expect(onSelectionChange).toHaveBeenCalled();
  });

  it('blocks a saved model when the catalog belongs to another launch', () => {
    const mismatch: ChatPaneAgent = { ...pendingEngine, modelCatalog: { source: 'rpc', freshness: 'fresh', coverage: 'account',
      fetchedAt: 'now', expiresAt: 'later', launchFingerprint: 'new' },
    defaultModelResolution: { status: 'resolved', id: 'model-1', source: 'rpc', resolvedAt: 'now', launchFingerprint: 'old' } };
    const selection = { agentId: 'engine', model: 'model-1' };
    expect(resolveChatPaneReadiness({ agent: pendingEngine, selection, requestedModel: 'model-1' }).status).toBe('ready');
    expect(resolveChatPaneReadiness({ agent: mismatch, selection, requestedModel: 'model-1' }).reason).toBe('model-resolving');
  });

  it('still blocks when the host never stored the model a settled list filled in', () => {
    const transport = createFakeChatTransport();
    const selection = { agentId: 'engine' };
    const { result, rerender } = renderPane((pending) => ({ transport, agents: [{ ...engine, discoveryPending: pending }], selection }));
    expect(result().selection.model).toBe('model-1');
    rerender(true);
    expect(result().sendBlocker).toBe('model-resolving');
  });

  it('stores an agent picked while its list is pending as the agent only, then fills the default', async () => {
    const transport = createFakeChatTransport();
    const onSelectionChange = vi.fn();
    const view = mountPicker((pending) => ({ transport, agents: [other, { ...engine, discoveryPending: pending }],
      initialSelection: { agentId: 'other', model: 'model-9' }, onSelectionChange }));
    await userEvent.click(screen.getByRole('button', { name: 'Choose agent' }));
    await userEvent.click(screen.getByRole('radio', { name: /^Engine/ }));
    expect(onSelectionChange.mock.calls).toEqual([[{ agentId: 'engine' }]]);
    expect(view.pane.sendBlocker).toBe('model-resolving');
    act(() => view.settle());
    expect(onSelectionChange).toHaveBeenLastCalledWith({ agentId: 'engine', model: 'model-1', reasoning: 'high' });
    expect(view.pane.readiness.status).toBe('ready');
  });

  it('counts the model shown as chosen when an effort is picked while the list is pending', async () => {
    const transport = createFakeChatTransport();
    const view = mountPicker((pending) => ({ transport, agents: [{ ...engine, discoveryPending: pending }],
      initialSelection: { agentId: 'engine' } }));
    expect(view.pane.sendBlocker).toBe('model-resolving');
    await userEvent.click(screen.getByRole('button', { name: /^Reasoning:/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(view.pane.readiness).toEqual({ status: 'ready', reason: null,
      selection: { agentId: 'engine', model: 'model-1', reasoning: 'high' } });
  });

  it('says nothing while waiting, then offers Retry for a list that did not load, with Send enabled throughout', async () => {
    vi.useFakeTimers();
    const listAgents = vi.fn<ChatPaneRuntimeAccess['listAgents']>()
      .mockResolvedValueOnce([pendingEngine]).mockRejectedValue(new Error('HTTP 503'));
    const rescanAgents = vi.fn(async () => [pendingEngine]);
    renderWithChatSurfaces(<ChatPane transport={createFakeChatTransport()} selection={saved}
      runtimeAccess={{ listAgents, rescanAgents, daemonOnline: async () => true }} />);
    await act(async () => {});
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Follow up' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(screen.queryByText('Waiting for the active model catalog.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText("The model catalog didn't load.")).toBeInTheDocument();
    expect(screen.queryByText('HTTP 503')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    expect(rescanAgents).toHaveBeenCalledTimes(1);
  });
});

function renderPane(options: (pending: boolean) => UseChatPaneOptions) {
  let pane!: UseChatPaneResult;
  function Harness({ pending }: { pending: boolean }): null {
    pane = useChatPane(options(pending));
    return null;
  }
  const view = render(<Harness pending={false} />);
  return { result: () => pane, rerender: (pending: boolean) => view.rerender(<Harness pending={pending} />) };
}
