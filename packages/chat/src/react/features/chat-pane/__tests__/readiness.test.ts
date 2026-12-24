import { __resetComposerDraftCacheForTests } from '../../../hooks/composer-draft-cache.js';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveChatPaneReadiness } from '../../../chat-pane.js';
import { agentAwaitsCatalog } from '../readiness.js';
import { useChatPane } from '../hooks/useChatPane.hooks.js';
import type { ChatPaneAgent } from '../types.js';
import { createFakeChatTransport } from '../../../hooks/testing/fake-transport.js';

beforeEach(() => __resetComposerDraftCacheForTests());

const agent: ChatPaneAgent = { id: 'engine', name: 'Engine', available: true,
  models: [{ id: 'model-1', label: 'Model', reasoning: [{ id: 'high', label: 'High' }] }],
  reasoningOptions: [{ id: 'high', label: 'High' }],
};
const selection = { agentId: 'engine', model: 'model-1', reasoning: 'high' };

describe('resolved turn readiness', () => {
  it('waits for the active catalog even with a cached concrete model', () => {
    expect(resolveChatPaneReadiness({ agent: { ...agent, discoveryPending: true }, selection }))
      .toEqual({ status: 'resolving', reason: 'model-resolving', selection });
    expect(resolveChatPaneReadiness({ agent, selection })).toEqual({ status: 'ready', reason: null, selection });
  });

  it('requires a concrete model and a resolved effort when the runtime advertises them', () => {
    expect(resolveChatPaneReadiness({ agent: { ...agent, supportsConcreteModelSelection: false }, selection }).reason).toBe('model-unresolved');
    expect(resolveChatPaneReadiness({ agent, selection: { ...selection, reasoning: 'retired' } }).reason).toBe('effort-unresolved');
    expect(resolveChatPaneReadiness({ agent: { defaultModelResolution: { status: 'unresolved', reason: 'Starting' } },
      selection: { agentId: 'engine' } }).reason).toBe('model-unresolved');
    expect(resolveChatPaneReadiness({ agent: { ...agent, reasoningOptions: [], models: [] }, selection: { agentId: 'engine' } }).status).toBe('ready');
  });

  it('reports restart readiness and preserves the draft until catalog resolution finishes', async () => {
    const transport = createFakeChatTransport();
    const onReadinessChange = vi.fn();
    const { result, rerender } = renderHook(({ pending }) => useChatPane({ transport,
      // No saved model: a saved one is sent without waiting for the catalog.
      agents: [{ ...agent, discoveryPending: pending }], initialSelection: { agentId: 'engine', reasoning: 'high' },
      initialDraft: 'after restart', onReadinessChange,
    }), { initialProps: { pending: true } });
    expect(result.current.readiness.status).toBe('resolving');
    expect(result.current.sendBlocker).toBe('model-resolving');
    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(0);
    expect(result.current.composer.draft).toBe('after restart');
    rerender({ pending: false });
    expect(result.current.readiness).toEqual({ status: 'ready', reason: null, selection });
    expect(onReadinessChange).toHaveBeenLastCalledWith(result.current.readiness);
    await act(() => result.current.send());
    expect(transport.calls).toHaveLength(1);
    act(() => transport.finish());
    rerender({ pending: true });
    // The settled list's model was written back, so it is now the user's selection.
    expect(result.current.readiness.status).toBe('ready');
  });
});

it('rejects mixed catalog generations after a restart until the active resolution arrives', () => {
  const modelCatalog: NonNullable<ChatPaneAgent['modelCatalog']> = { source: 'rpc', freshness: 'fresh',
    fetchedAt: 'now', expiresAt: 'later', coverage: 'account', launchFingerprint: 'new-process' };
  const defaultModelResolution: NonNullable<ChatPaneAgent['defaultModelResolution']> = { status: 'resolved',
    id: 'model-1', source: 'rpc', resolvedAt: 'now', launchFingerprint: 'old-process' };
  expect(resolveChatPaneReadiness({ agent: { ...agent, modelCatalog, defaultModelResolution }, selection }).reason).toBe('model-resolving');
  expect(resolveChatPaneReadiness({ agent: { ...agent, modelCatalog,
    defaultModelResolution: { ...defaultModelResolution, launchFingerprint: 'new-process' } }, selection }).status).toBe('ready');
});

it('keeps readiness notifications stable when a host recreates an equivalent inventory', () => {
  const transport = createFakeChatTransport();
  const onReadinessChange = vi.fn();
  const { rerender } = renderHook(() => useChatPane({ transport, agents: [{ ...agent }],
    initialSelection: selection, onReadinessChange }));
  expect(onReadinessChange).toHaveBeenCalledTimes(1);
  rerender();
  expect(onReadinessChange).toHaveBeenCalledTimes(1);
});

it('names the stuck-catalog states: pending discovery or a launch-fingerprint mismatch, nothing else', () => {
  const modelCatalog: NonNullable<ChatPaneAgent['modelCatalog']> = { source: 'rpc', freshness: 'fresh',
    fetchedAt: 'now', expiresAt: 'later', coverage: 'account', launchFingerprint: 'new-process' };
  const resolved = (launchFingerprint: string): NonNullable<ChatPaneAgent['defaultModelResolution']> => ({
    status: 'resolved', id: 'model-1', source: 'rpc', resolvedAt: 'now', launchFingerprint });
  expect(agentAwaitsCatalog(agent)).toBe(false);
  expect(agentAwaitsCatalog({ ...agent, discoveryPending: true })).toBe(true);
  expect(agentAwaitsCatalog({ ...agent, modelCatalog, defaultModelResolution: resolved('old-process') })).toBe(true);
  expect(agentAwaitsCatalog({ ...agent, modelCatalog, defaultModelResolution: resolved('new-process') })).toBe(false);
});
