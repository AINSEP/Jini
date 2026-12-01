import { createElement, type ReactNode } from 'react';
import { MemoryPortsProvider } from '../../../react/MemoryPorts.js';
import { memoryConfigPort as hostConfig, memoryEntriesPort as hostEntries, memoryExtractionsPort as hostExtractions, memoryConnectorsPort as hostConnectors } from '../../support/legacy-ports.js';
// Unit tests for the connectors cluster hook — the largest, most
// concurrency-sensitive hook in the memory feature. The port-injection
// paradigm pays off here: we drive the whole OAuth + scan/suggest/save flow
// through a hand-written fake port and fake coordination — no fetch
// mocking, no module mocks. The two accumulating OAuth subscriptions (poll +
// message listener) deliberately live in a host orchestrator, so they are
// out of scope here; this pins the state machine the hook itself owns: two
// independent AsyncCommitGuards (status vs. catalogue), a separate
// reload-loading guard, the synchronous ref-based re-entrancy guards for
// connect/scan/save, and the synchronous connectorStatusesRef sync used by
// the catalogue merge.
import type { Dispatch, SetStateAction } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  applyMemoryConnectorConnectResult,
  applyMemoryConnectorConnectThrown,
  saveSelectedConnectorSuggestions,
  useMemoryConnectors,
  useWiredMemoryConnectors,
  type MemoryConnectorsCoordination,
} from '../../../react/hooks/useMemoryConnectors.hooks.js';
import type {
  Connector,
  ConnectorActionResult,
  ConnectorStatusMap,
} from '../../../../connectors/types.js';
import { DEFAULT_CONNECTOR_PROVIDER, MEMORY_CONNECTOR_APP_LABELS } from '../../../constants.js';
import type { MemoryConnectorsPort } from '../../../ports.js';
import type {
  ConnectorMemorySuggestionResponse,
  MemoryEntry,
  MemoryExtractionRecord,
  MemorySuggestion,
} from '../../../types.js';

function connector(id: string, over: Partial<Connector> = {}): Connector {
  return {
    id,
    name: id,
    provider: 'demo-provider',
    category: 'Memory source',
    status: 'available',
    tools: [],
    ...over,
  };
}

function suggestion(id: string, over: Partial<MemorySuggestion> = {}): MemorySuggestion {
  return {
    id,
    name: `name-${id}`,
    description: `desc-${id}`,
    type: 'project',
    body: `body-${id}`,
    ...over,
  };
}

function savedEntryForSuggestion(id: string): MemoryEntry {
  const item = suggestion(id);
  return { id, name: item.name, description: item.description ?? '', type: item.type, body: item.body };
}

function makePort(over: Partial<MemoryConnectorsPort> = {}): MemoryConnectorsPort {
  return {
    fetchMemoryConnectors: vi.fn(async () => [] as Connector[]),
    fetchConnectorStatuses: vi.fn(async () => ({}) as ConnectorStatusMap),
    connectConnector: vi.fn(async () => ({ connector: null }) as ConnectorActionResult),
    suggestConnectorMemories: vi.fn(async () => null),
    saveMemoryEntry: vi.fn(async () => null),
    readPendingConnectorAuthIds: () => new Set<string>(),
    writePendingConnectorAuthIds: vi.fn(),
    notifyConnectorsChanged: vi.fn(),
    ...over,
  };
}

function makeCoord(over: Partial<MemoryConnectorsCoordination> = {}): MemoryConnectorsCoordination {
  return {
    reload: vi.fn(async () => {}),
    reloadExtractions: vi.fn(async () => [] as MemoryExtractionRecord[]),
    chatAgentId: null,
    chatModel: null,
    ...over,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Minimal `Dispatch<SetStateAction<T>>` fake for directly testing the
 *  module-level helpers extracted out of the hook's callbacks — no React
 *  render needed, since these functions only need a setState-shaped
 *  callback, not an actual component. */
function fakeSetter<T>(initial: T): { get: () => T; set: Dispatch<SetStateAction<T>> } {
  let value = initial;
  return {
    get: () => value,
    set: (next) => {
      value = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
    },
  };
}

describe('saveSelectedConnectorSuggestions', () => {
  it('saves every suggestion and collects their ids', async () => {
    const saveMemoryEntry = vi.fn(async (draft) => ({
      id: draft.id ?? 'generated',
      name: draft.name,
      description: draft.description,
      type: draft.type,
      body: draft.body,
    }));
    const { savedSuggestionIds, failure } = await saveSelectedConnectorSuggestions({
      suggestions: [suggestion('s1'), suggestion('s2')],
      port: { saveMemoryEntry },
    });
    expect([...savedSuggestionIds]).toEqual(['s1', 's2']);
    expect(failure).toBeUndefined();
    expect(saveMemoryEntry).toHaveBeenCalledTimes(2);
  });

  it('defaults a missing description to an empty string', async () => {
    const saveMemoryEntry = vi.fn(async (draft) => ({ id: 'x', name: draft.name, description: draft.description, type: draft.type, body: draft.body }));
    await saveSelectedConnectorSuggestions({ suggestions: [suggestion('s1', { description: undefined })], port: { saveMemoryEntry } });
    expect(saveMemoryEntry).toHaveBeenCalledWith(expect.objectContaining({ description: '' }));
  });

  it('only counts suggestions whose save resolved a real entry, not a null failure', async () => {
    const saveMemoryEntry = vi.fn(async (draft) =>
      draft.id?.includes('s1') ? { id: draft.id, name: draft.name, description: draft.description, type: draft.type, body: draft.body } : null,
    );
    const { savedSuggestionIds } = await saveSelectedConnectorSuggestions({
      suggestions: [suggestion('s1'), suggestion('s2')],
      port: { saveMemoryEntry },
    });
    expect([...savedSuggestionIds]).toEqual(['s1']);
  });

  it('stops the loop and reports a thrown failure, keeping ids already saved before it', async () => {
    const saveMemoryEntry = vi.fn(async (draft) => {
      if (draft.id?.includes('s1')) return { id: draft.id, name: draft.name, description: draft.description, type: draft.type, body: draft.body };
      throw new Error('second save failed');
    });
    const { savedSuggestionIds, failure } = await saveSelectedConnectorSuggestions({
      suggestions: [suggestion('s1'), suggestion('s2'), suggestion('s3')],
      port: { saveMemoryEntry },
    });
    expect([...savedSuggestionIds]).toEqual(['s1']);
    expect(failure).toEqual(new Error('second save failed'));
    // The loop stops at the throw — a suggestion after the failed one is never attempted.
    expect(saveMemoryEntry).toHaveBeenCalledTimes(2);
  });
});

describe('applyMemoryConnectorConnectThrown', () => {
  it('records the Error message under the connector id and clears its pending-auth membership', () => {
    const errors = fakeSetter<Record<string, string>>({});
    const pendingAuthIds = fakeSetter<Set<string>>(new Set(['notion']));
    applyMemoryConnectorConnectThrown(
      { connectorId: 'notion', err: new Error('network unreachable') },
      { setConnectorConnectErrors: errors.set, setPendingConnectorAuthIds: pendingAuthIds.set },
    );
    expect(errors.get().notion).toBe('network unreachable');
    expect(pendingAuthIds.get().has('notion')).toBe(false);
  });

  it('stringifies a non-Error throw and preserves other connectors already in the error map', () => {
    const errors = fakeSetter<Record<string, string>>({ figma: 'unrelated' });
    const pendingAuthIds = fakeSetter<Set<string>>(new Set());
    applyMemoryConnectorConnectThrown(
      { connectorId: 'notion', err: 'plain string failure' },
      { setConnectorConnectErrors: errors.set, setPendingConnectorAuthIds: pendingAuthIds.set },
    );
    expect(errors.get()).toEqual({ figma: 'unrelated', notion: 'plain string failure' });
  });
});

describe('applyMemoryConnectorConnectResult', () => {
  function harness(initialConnectors: Connector[] = []) {
    return {
      port: { notifyConnectorsChanged: vi.fn() },
      connectors: fakeSetter<Connector[]>(initialConnectors),
      errors: fakeSetter<Record<string, string>>({}),
      pendingAuthIds: fakeSetter<Set<string>>(new Set()),
      invalidateCatalogueGuard: vi.fn(),
    };
  }

  it('notifies connectors-changed and returns true when the result is already connected with no auth step', () => {
    const h = harness();
    const outcome = applyMemoryConnectorConnectResult(
      { connectorId: 'notion', result: { connector: connector('notion', { status: 'connected' }) }, port: h.port },
      {
        setConnectors: h.connectors.set,
        setConnectorConnectErrors: h.errors.set,
        setPendingConnectorAuthIds: h.pendingAuthIds.set,
        invalidateCatalogueGuard: h.invalidateCatalogueGuard,
      },
    );
    expect(outcome).toBe(true);
    expect(h.port.notifyConnectorsChanged).toHaveBeenCalledTimes(1);
    expect(h.connectors.get().find((c) => c.id === 'notion')?.status).toBe('connected');
    expect(h.pendingAuthIds.get().has('notion')).toBe(false);
    expect(h.invalidateCatalogueGuard).toHaveBeenCalledTimes(1);
  });

  it('marks the connector pending-auth (without notifying) when a redirect is required, and returns true', () => {
    const h = harness();
    const outcome = applyMemoryConnectorConnectResult(
      { connectorId: 'notion', result: { connector: connector('notion'), auth: { kind: 'redirect_required' } }, port: h.port },
      {
        setConnectors: h.connectors.set,
        setConnectorConnectErrors: h.errors.set,
        setPendingConnectorAuthIds: h.pendingAuthIds.set,
        invalidateCatalogueGuard: h.invalidateCatalogueGuard,
      },
    );
    expect(outcome).toBe(true);
    expect(h.port.notifyConnectorsChanged).not.toHaveBeenCalled();
    expect(h.pendingAuthIds.get().has('notion')).toBe(true);
  });

  it('records the error, clears pending-auth membership, and returns false on a resolved failure', () => {
    const h = harness();
    h.pendingAuthIds = fakeSetter<Set<string>>(new Set(['notion']));
    const outcome = applyMemoryConnectorConnectResult(
      { connectorId: 'notion', result: { connector: connector('notion'), error: 'denied' }, port: h.port },
      {
        setConnectors: h.connectors.set,
        setConnectorConnectErrors: h.errors.set,
        setPendingConnectorAuthIds: h.pendingAuthIds.set,
        invalidateCatalogueGuard: h.invalidateCatalogueGuard,
      },
    );
    expect(outcome).toBe(false);
    expect(h.errors.get().notion).toBe('denied');
    expect(h.pendingAuthIds.get().has('notion')).toBe(false);
  });
});

describe('useMemoryConnectors — catalogue + selection', () => {
  it('always surfaces the six memory-connector apps and marks connected ones', async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [connector('notion')]),
      fetchConnectorStatuses: vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    expect(result.current.memoryConnectors).toHaveLength(6);

    await act(async () => {
      await result.current.reloadConnectors();
    });

    expect(result.current.connectorsLoading).toBe(false);
    expect(result.current.connectedMemoryConnectors.map((c) => c.id)).toEqual(['notion']);
    expect(result.current.connectedCount).toBe(1);
  });

  it('synthesizes a placeholder row using DEFAULT_CONNECTOR_PROVIDER for an app id with no fetched detail yet', () => {
    const { result } = renderHook(() => useMemoryConnectors(makePort(), makeCoord()));
    const figma = result.current.memoryConnectors.find((c) => c.id === 'figma');
    expect(figma?.provider).toBe(DEFAULT_CONNECTOR_PROVIDER);
    expect(figma?.category).toBe('Memory source');
    expect(figma?.tools).toEqual([]);
    expect(figma?.name).toBe(MEMORY_CONNECTOR_APP_LABELS.figma);
  });

  it('returns a fetched connector unchanged when no live status arrived for it yet', async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [connector('notion', { status: 'error', accountLabel: 'x@y.com' })]),
      fetchConnectorStatuses: vi.fn(async () => ({}) as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    const notion = result.current.memoryConnectors.find((c) => c.id === 'notion');
    expect(notion?.status).toBe('error');
    expect(notion?.accountLabel).toBe('x@y.com');
  });

  it('applies a live status via the singular applyMemoryConnectorStatus wrapper, dropping stale accountLabel/lastError', async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [connector('notion', { status: 'error', accountLabel: 'old@x.com', lastError: 'boom' })]),
      fetchConnectorStatuses: vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    const notion = result.current.memoryConnectors.find((c) => c.id === 'notion');
    expect(notion?.status).toBe('connected');
    expect(notion?.accountLabel).toBeUndefined();
    expect(notion?.lastError).toBeUndefined();
  });

  it('connectorIdsWithDetails only contains ids with real fetched details, not synthesized placeholders', async () => {
    const port = makePort({ fetchMemoryConnectors: vi.fn(async () => [connector('notion')]) });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    expect(result.current.connectorIdsWithDetails).toEqual(new Set(['notion']));
  });

  it('preserves the last catalogue and surfaces a load error when discovery fails', async () => {
    const fetchMemoryConnectors = vi
      .fn<MemoryConnectorsPort['fetchMemoryConnectors']>()
      .mockResolvedValueOnce([connector('notion')])
      .mockRejectedValueOnce(new Error('discovery offline'));
    const port = makePort({ fetchMemoryConnectors });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.reloadConnectors();
    });
    await act(async () => {
      await result.current.reloadConnectors();
    });

    expect(result.current.memoryConnectors.find((item) => item.id === 'notion')?.name).toBe('notion');
    expect(result.current.connectorLoadError).toMatch(/couldn't be loaded/);
  });

  it('does not clear a catalogue error when an independent status refresh succeeds', async () => {
    const port = makePort({
      fetchConnectorStatuses: vi.fn(async () => ({}) as ConnectorStatusMap),
      fetchMemoryConnectors: vi.fn(async () => {
        throw new Error('discovery offline');
      }),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.reloadConnectors();
    });
    expect(result.current.connectorLoadError).toBe("Connected apps couldn't be loaded. Try again shortly.");

    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });
    expect(result.current.connectorLoadError).toBe("Connected apps couldn't be loaded. Try again shortly.");
  });

  it('clears a status error only after a successful status retry', async () => {
    const port = makePort({
      fetchConnectorStatuses: vi
        .fn<MemoryConnectorsPort['fetchConnectorStatuses']>()
        .mockRejectedValueOnce(new Error('status offline'))
        .mockResolvedValueOnce({} as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.reloadConnectors();
    });
    expect(result.current.connectorsLoading).toBe(false);
    expect(result.current.connectorLoadError).toBe("Connected app statuses couldn't be loaded. Try again shortly.");

    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });
    expect(result.current.connectorLoadError).toBeNull();
  });

  it('does not let an older reload failure update errors or loading after a newer reload wins', async () => {
    const oldStatus = deferred<ConnectorStatusMap>();
    const port = makePort({
      fetchConnectorStatuses: vi
        .fn<MemoryConnectorsPort['fetchConnectorStatuses']>()
        .mockReturnValueOnce(oldStatus.promise)
        .mockResolvedValueOnce({} as ConnectorStatusMap),
      fetchMemoryConnectors: vi.fn(async () => []),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let oldReload!: Promise<void>;
    act(() => {
      oldReload = result.current.reloadConnectors();
    });
    await waitFor(() => expect(port.fetchConnectorStatuses).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.reloadConnectors();
    });
    expect(result.current.connectorsLoading).toBe(false);

    await act(async () => {
      oldStatus.reject(new Error('stale status failure'));
      await oldReload;
    });
    expect(result.current.connectorLoadError).toBeNull();
    expect(result.current.connectorsLoading).toBe(false);
  });

  it('ignores an older discovery failure after a newer reload already succeeded', async () => {
    const oldDiscovery = deferred<Connector[]>();
    const fetchMemoryConnectors = vi
      .fn<MemoryConnectorsPort['fetchMemoryConnectors']>()
      .mockReturnValueOnce(oldDiscovery.promise)
      .mockResolvedValueOnce([connector('figma')]);
    const port = makePort({ fetchMemoryConnectors });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let oldReload!: Promise<void>;
    act(() => {
      oldReload = result.current.reloadConnectors();
    });
    await waitFor(() => expect(fetchMemoryConnectors).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.reloadConnectors();
    });
    expect(result.current.memoryConnectors.find((item) => item.id === 'figma')?.name).toBe('figma');

    await act(async () => {
      oldDiscovery.reject(new Error('stale discovery failure'));
      await oldReload;
    });
    expect(result.current.connectorLoadError).toBeNull();
  });

  it('keeps only connected apps in selectedConnectedConnectorIds and labels the scan', async () => {
    const port = makePort({
      fetchConnectorStatuses: vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });

    expect(result.current.connectorScanLabel).toBe('Select apps to scan');

    // Selecting a connected app counts; selecting a disconnected one is filtered.
    act(() => result.current.toggleConnectorSelection('notion'));
    act(() => result.current.toggleConnectorSelection('figma'));

    expect(result.current.selectedConnectedConnectorIds).toEqual(['notion']);
    expect(result.current.connectorScanLabel).toBe('Scan selected apps');
  });
});

describe('useMemoryConnectors — OAuth connect + refresh', () => {
  it('marks a connector pending when auth requires completion, then persists it', async () => {
    const port = makePort({
      connectConnector: vi.fn(async () => ({
        connector: connector('notion'),
        auth: { kind: 'redirect_required' as const },
      })),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });

    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(true);
    // The connecting spinner is cleared in the finally block.
    expect(result.current.connectingConnectorIds.has('notion')).toBe(false);
    // Pending set is mirrored to storage through the port.
    const lastPersist = (port.writePendingConnectorAuthIds as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as Set<string>;
    expect([...lastPersist]).toContain('notion');
  });

  it('records a connect error and does not mark the connector pending', async () => {
    const port = makePort({
      connectConnector: vi.fn(async () => ({ connector: connector('figma'), error: 'nope' })),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('figma');
    });

    expect(result.current.connectorConnectErrors.figma).toBe('nope');
    expect(result.current.pendingConnectorAuthIds.has('figma')).toBe(false);
  });

  it('records a connect error when connectConnector itself throws, instead of an unhandled rejection', async () => {
    const port = makePort({
      connectConnector: vi.fn(async () => {
        throw new Error('network unreachable');
      }),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    // `act()` itself rejecting (rather than resolving with the error caught
    // internally) would already fail this test — no need for an extra
    // `expect(...).resolves` wrapper, which introduces its own microtask gap
    // before the state-flush assertions below.
    await act(async () => {
      await result.current.onConnectMemoryConnector('figma');
    });

    expect(result.current.connectorConnectErrors.figma).toBe('network unreachable');
    expect(result.current.pendingConnectorAuthIds.has('figma')).toBe(false);
    expect(result.current.connectingConnectorIds.has('figma')).toBe(false);
  });

  it('stringifies a non-Error thrown from connectConnector', async () => {
    const port = makePort({
      connectConnector: vi.fn(async () => {
        throw 'plain string failure';
      }),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('figma');
    });

    expect(result.current.connectorConnectErrors.figma).toBe('plain string failure');
  });

  it('clears a stale pending-auth id when a retry throws instead of resolving', async () => {
    const outcome: { current: 'pending' | 'throw' } = { current: 'pending' };
    const port = makePort({
      connectConnector: vi.fn(async () => {
        if (outcome.current === 'throw') throw new Error('network unreachable');
        return { connector: connector('figma'), auth: { kind: 'pending' } } as ConnectorActionResult;
      }),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    // First attempt leaves the connector pending mid-authorization.
    await act(async () => {
      await result.current.onConnectMemoryConnector('figma');
    });
    expect(result.current.pendingConnectorAuthIds.has('figma')).toBe(true);

    // A retry that throws must clear the now-stale pending id, not just skip
    // touching it.
    outcome.current = 'throw';
    await act(async () => {
      await result.current.onConnectMemoryConnector('figma');
    });
    expect(result.current.connectorConnectErrors.figma).toBe('network unreachable');
    expect(result.current.pendingConnectorAuthIds.has('figma')).toBe(false);
  });

  it('keeps a successful connect intact when its status refresh rejects', async () => {
    const port = makePort({
      connectConnector: vi.fn(async () => ({
        connector: connector('notion', { status: 'connected' }),
      })),
      fetchConnectorStatuses: vi.fn(async () => {
        throw new Error('status service unavailable');
      }),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });

    expect(result.current.memoryConnectors.find((item) => item.id === 'notion')?.status).toBe('connected');
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(false);
    expect(result.current.connectingConnectorIds.has('notion')).toBe(false);
    expect(result.current.connectorLoadError).toMatch(/couldn't be loaded/);
  });

  it('ignores a re-entrant connect call for the same connector while one is already in flight', async () => {
    let resolveConnect!: (value: ConnectorActionResult) => void;
    const connectConnector = vi.fn(() => new Promise<ConnectorActionResult>((resolve) => { resolveConnect = resolve; }));
    const port = makePort({ connectConnector });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let first: Promise<void>;
    act(() => {
      first = result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.connectingConnectorIds.has('notion')).toBe(true);

    // A second call for the SAME connector while the first is still in
    // flight must be a no-op — it must not fire a second connect request.
    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(connectConnector).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveConnect({ connector: connector('notion', { status: 'connected' }) });
      await first!;
    });
    expect(result.current.connectingConnectorIds.has('notion')).toBe(false);
  });

  it('ignores a re-entrant connect call fired in the SAME batch, before the first render commits', async () => {
    // Two synchronous calls inside one `act()` never let React's
    // `connectingConnectorIds` state update land between them — a guard that
    // only reads that state would let both through. The guard must use a
    // synchronously-updated ref instead.
    let resolveConnect!: (value: ConnectorActionResult) => void;
    const connectConnector = vi.fn(() => new Promise<ConnectorActionResult>((resolve) => { resolveConnect = resolve; }));
    const port = makePort({ connectConnector });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.onConnectMemoryConnector('notion');
      second = result.current.onConnectMemoryConnector('notion');
    });
    expect(connectConnector).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveConnect({ connector: connector('notion', { status: 'connected' }) });
      await Promise.all([first, second]);
    });
    expect(connectConnector).toHaveBeenCalledTimes(1);
    expect(result.current.connectingConnectorIds.has('notion')).toBe(false);
  });

  it('refreshConnectorStatuses clears a resolved pending auth and notifies on change', async () => {
    const statuses: { current: ConnectorStatusMap } = { current: {} };
    const port = makePort({
      connectConnector: vi.fn(async () => ({
        connector: connector('notion'),
        auth: { kind: 'pending' as const },
      })),
      fetchConnectorStatuses: vi.fn(async () => statuses.current),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(true);

    // The popup completes: statuses now report notion connected.
    statuses.current = { notion: { status: 'connected' } };
    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });

    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(false);
    expect(port.notifyConnectorsChanged).toHaveBeenCalled();
  });

  it('refreshConnectorStatuses only notifies when a status actually changed', async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [connector('notion', { status: 'available' })]),
      fetchConnectorStatuses: vi.fn(async () => ({ notion: { status: 'available' } }) as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });

    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });
    expect(port.notifyConnectorsChanged).not.toHaveBeenCalled();

    (port.fetchConnectorStatuses as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      notion: { status: 'connected' },
    } as ConnectorStatusMap);
    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });
    expect(port.notifyConnectorsChanged).toHaveBeenCalledTimes(1);
  });

  it('keeps the newer callback refresh when an older pending-auth poll resolves last', async () => {
    const poll = deferred<ConnectorStatusMap>();
    const callback = deferred<ConnectorStatusMap>();
    const port = makePort({
      fetchConnectorStatuses: vi.fn().mockReturnValueOnce(poll.promise).mockReturnValueOnce(callback.promise),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let pollRefresh!: Promise<void>;
    let callbackRefresh!: Promise<void>;
    act(() => {
      pollRefresh = result.current.refreshConnectorStatuses();
      callbackRefresh = result.current.refreshConnectorStatuses();
    });

    await act(async () => {
      callback.resolve({ notion: { status: 'connected' } });
      await callbackRefresh;
    });
    expect(result.current.connectorStatuses.notion?.status).toBe('connected');

    await act(async () => {
      poll.resolve({ notion: { status: 'available' } });
      await pollRefresh;
    });
    expect(result.current.connectorStatuses.notion?.status).toBe('connected');
  });

  it('ignores an older status-refresh failure after a newer refresh succeeded', async () => {
    const poll = deferred<ConnectorStatusMap>();
    const port = makePort({
      fetchConnectorStatuses: vi
        .fn<MemoryConnectorsPort['fetchConnectorStatuses']>()
        .mockReturnValueOnce(poll.promise)
        .mockResolvedValueOnce({ notion: { status: 'connected' } } as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let oldRefresh!: Promise<void>;
    act(() => {
      oldRefresh = result.current.refreshConnectorStatuses();
    });
    await waitFor(() => expect(port.fetchConnectorStatuses).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });
    expect(result.current.connectorStatuses.notion?.status).toBe('connected');

    await act(async () => {
      poll.reject(new Error('stale status failure'));
      await oldRefresh;
    });
    expect(result.current.connectorLoadError).toBeNull();
  });
});

describe('useMemoryConnectors — catalogue/status ordering races', () => {
  it('reload discovery commits merged with a newer status that landed mid-flight', async () => {
    const reloadStatus = deferred<ConnectorStatusMap>();
    const refreshStatus = deferred<ConnectorStatusMap>();
    const discovery = deferred<Connector[]>();
    const port = makePort({
      fetchConnectorStatuses: vi
        .fn<MemoryConnectorsPort['fetchConnectorStatuses']>()
        .mockReturnValueOnce(reloadStatus.promise)
        .mockReturnValueOnce(refreshStatus.promise),
      fetchMemoryConnectors: vi.fn(() => discovery.promise),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    // reload starts -> refresh starts -> refresh resolves -> reload discovery resolves
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = result.current.reloadConnectors();
    });
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refreshConnectorStatuses();
    });

    await act(async () => {
      reloadStatus.resolve({});
      // Let reload's own (older) status commit land before refresh's.
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      refreshStatus.resolve({ notion: { status: 'connected' } });
      await refreshPromise;
    });
    expect(result.current.connectorStatuses.notion?.status).toBe('connected');

    await act(async () => {
      discovery.resolve([connector('notion')]);
      await reloadPromise;
    });

    // The discovery response must still commit (not be silently discarded by
    // the newer status-only refresh), and it must merge against the LATEST
    // status ('connected'), not the stale snapshot reload captured at start.
    expect(result.current.connectorsLoading).toBe(false);
    expect(result.current.connectorLoadError).toBeNull();
    expect(result.current.memoryConnectors.find((c) => c.id === 'notion')?.status).toBe('connected');
  });

  it('a newer reload wins over an older one still fetching discovery', async () => {
    const discoveryA = deferred<Connector[]>();
    const discoveryB = deferred<Connector[]>();
    const port = makePort({
      fetchConnectorStatuses: vi.fn(async () => ({}) as ConnectorStatusMap),
      fetchMemoryConnectors: vi
        .fn<MemoryConnectorsPort['fetchMemoryConnectors']>()
        .mockReturnValueOnce(discoveryA.promise)
        .mockReturnValueOnce(discoveryB.promise),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    let reloadA!: Promise<void>;
    let reloadB!: Promise<void>;
    await act(async () => {
      reloadA = result.current.reloadConnectors();
      await Promise.resolve();
      reloadB = result.current.reloadConnectors();
      await Promise.resolve();
    });

    await act(async () => {
      discoveryB.resolve([connector('notion', { name: 'from-B' })]);
      await reloadB;
    });
    expect(result.current.connectorsLoading).toBe(false);

    // A's (older, slower) discovery resolving last must not overwrite B's
    // (newer, already-committed) catalogue, and must not re-flip loading —
    // this is the independent connectorReloadGuardRef, separate from both
    // the status and catalogue guards.
    await act(async () => {
      discoveryA.resolve([connector('notion', { name: 'from-A' })]);
      await reloadA;
    });

    expect(result.current.memoryConnectors.find((c) => c.id === 'notion')?.name).toBe('from-B');
    expect(result.current.connectorsLoading).toBe(false);
  });

  it("a connect upsert survives an in-flight reload's stale discovery response", async () => {
    const discovery = deferred<Connector[]>();
    const port = makePort({
      fetchConnectorStatuses: vi.fn(async () => ({}) as ConnectorStatusMap),
      fetchMemoryConnectors: vi.fn(() => discovery.promise),
      connectConnector: vi.fn(async () => ({
        connector: connector('notion', { status: 'connected' }),
      })),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    act(() => {
      void result.current.reloadConnectors();
    });
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.memoryConnectors.find((c) => c.id === 'notion')?.status).toBe('connected');

    // The reload's discovery response is stale relative to the connect that
    // already landed — it must not overwrite the just-connected state.
    await act(async () => {
      discovery.resolve([connector('notion', { status: 'available' })]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.memoryConnectors.find((c) => c.id === 'notion')?.status).toBe('connected');
  });
});

describe('useMemoryConnectors — scan / suggest / save', () => {
  async function connectAndSelect(port: MemoryConnectorsPort, coord: MemoryConnectorsCoordination) {
    const hook = renderHook(() => useMemoryConnectors(port, coord));
    await act(async () => {
      await hook.result.current.reloadConnectors();
    });
    act(() => hook.result.current.toggleConnectorSelection('notion'));
    return hook;
  }

  const connectedStatuses = vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap);

  function scanResponse(over: Partial<ConnectorMemorySuggestionResponse> = {}): ConnectorMemorySuggestionResponse {
    return {
      suggestions: [suggestion('s1'), suggestion('s2')],
      attemptedLLM: true,
      connectors: [{ connectorId: 'notion', connectorName: 'Notion', status: 'succeeded', summary: '' }],
      contextBytes: 0,
      ...over,
    };
  }

  it('surfaces suggestions and pre-selects them all on a successful scan', async () => {
    const coord = makeCoord();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ contextBytes: 42 })),
    });
    const { result } = await connectAndSelect(port, coord);

    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    expect(coord.reloadExtractions).toHaveBeenCalled();
    expect(result.current.connectorSuggestions.map((s) => s.id)).toEqual(['s1', 's2']);
    expect([...result.current.selectedSuggestionIds]).toEqual(['s1', 's2']);
    expect(result.current.connectorContextBytes).toBe(42);
    expect(result.current.connectorError).toBeNull();
  });

  it('reports an error when the scan cannot read the connected apps', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => null),
    });
    const { result } = await connectAndSelect(port, makeCoord());

    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    expect(result.current.connectorError).toMatch(/Could not read connected apps/);
    expect(result.current.connectorSuggestions).toEqual([]);
  });

  it('saves selected suggestions, reloads the list, and drops the saved rows', async () => {
    const coord = makeCoord();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse()),
      saveMemoryEntry: vi.fn(async (draft) => ({
        id: draft.id ?? 'generated',
        name: draft.name,
        description: draft.description,
        type: draft.type,
        body: draft.body,
      })),
    });
    const { result } = await connectAndSelect(port, coord);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });

    expect(port.saveMemoryEntry).toHaveBeenCalledTimes(2);
    expect(coord.reload).toHaveBeenCalled();
    expect(result.current.connectorSuggestions).toEqual([]);
    expect(result.current.connectorStatus).toMatch(/Saved 2 memories/);
  });

  it('defaults a missing suggestion description to an empty string on save', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ suggestions: [suggestion('s1', { description: undefined })] })),
      saveMemoryEntry: vi.fn(async (draft) => ({
        id: draft.id ?? 'generated',
        name: draft.name,
        description: draft.description,
        type: draft.type,
        body: draft.body,
      })),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });

    expect(port.saveMemoryEntry).toHaveBeenCalledWith(expect.objectContaining({ description: '' }));
  });

  it('connectorSaving is true only while a save is in flight', async () => {
    const saveDeferred = deferred<MemoryEntry | null>();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ suggestions: [suggestion('s1')] })),
      saveMemoryEntry: vi.fn(() => saveDeferred.promise),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    let savePromise!: Promise<void>;
    act(() => {
      savePromise = result.current.onSaveConnectorSuggestions();
    });
    expect(result.current.connectorSaving).toBe(true);

    await act(async () => {
      saveDeferred.resolve(savedEntryForSuggestion('s1'));
      await savePromise;
    });
    expect(result.current.connectorSaving).toBe(false);
  });

  it('serializes a duplicate suggestion save and preserves a selection made while it is in flight', async () => {
    const saved = deferred<MemoryEntry | null>();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse()),
      saveMemoryEntry: vi.fn(() => saved.promise),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    // Save only s1, then select s2 while s1 is still on the wire. The second
    // save call is a same-batch duplicate that must not write s1 twice.
    act(() => result.current.toggleConnectorSuggestion('s2'));
    let firstSave!: Promise<void>;
    let duplicateSave!: Promise<void>;
    act(() => {
      firstSave = result.current.onSaveConnectorSuggestions();
      duplicateSave = result.current.onSaveConnectorSuggestions();
      result.current.toggleConnectorSuggestion('s2');
    });
    expect(port.saveMemoryEntry).toHaveBeenCalledTimes(1);

    await act(async () => {
      saved.resolve(savedEntryForSuggestion('s1'));
      await Promise.all([firstSave, duplicateSave]);
    });
    expect(result.current.connectorSuggestions.map((item) => item.id)).toEqual(['s2']);
    expect([...result.current.selectedSuggestionIds]).toEqual(['s2']);
  });

  it('ignores a duplicate scan dispatched before its disabled state renders', async () => {
    const scan = deferred<ConnectorMemorySuggestionResponse>();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(() => scan.promise),
    });
    const { result } = await connectAndSelect(port, makeCoord());

    let firstScan!: Promise<void>;
    let duplicateScan!: Promise<void>;
    act(() => {
      firstScan = result.current.onSuggestConnectorMemory();
      duplicateScan = result.current.onSuggestConnectorMemory();
    });
    expect(port.suggestConnectorMemories).toHaveBeenCalledTimes(1);

    await act(async () => {
      scan.resolve(scanResponse({ suggestions: [] }));
      await Promise.all([firstScan, duplicateScan]);
    });
    expect(result.current.connectorExtracting).toBe(false);
  });

  it('surfaces a friendly failure when a connector extraction failed during the scan', async () => {
    const coord = makeCoord({
      reloadExtractions: vi.fn(async () => [
        {
          id: 'x',
          startedAt: Date.now(),
          phase: 'failed',
          kind: 'connector',
          error: 'quota exceeded',
          userMessagePreview: '',
        } as MemoryExtractionRecord,
      ]),
    });
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse()),
    });
    const { result } = await connectAndSelect(port, coord);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    // The failed extraction wins over the suggestions: an error is shown and no
    // suggestion rows surface.
    expect(result.current.connectorError).toBeTruthy();
    expect(result.current.connectorSuggestions).toEqual([]);
  });

  it('reports a read issue when the scan found nothing and never reached the LLM', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ suggestions: [], attemptedLLM: false })),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorError).toBeTruthy();
  });

  it('reports a benign "no new suggestions" status when the LLM ran but found nothing', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ suggestions: [], attemptedLLM: true })),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorError).toBeNull();
    expect(result.current.connectorStatus).toMatch(/no new memory suggestions/);
  });

  it('captures a thrown error from the scan', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorError).toBe('boom');
  });

  it('discards suggestions and resets all scan-result state', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ contextBytes: 7 })),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorSuggestions).toHaveLength(2);

    act(() => result.current.onDiscardConnectorSuggestions());
    expect(result.current.connectorSuggestions).toEqual([]);
    expect(result.current.selectedSuggestionIds.size).toBe(0);
    expect(result.current.connectorAttempts).toEqual([]);
    expect(result.current.connectorContextBytes).toBe(0);
    expect(result.current.connectorStatus).toBeNull();
  });

  it('reports a partial save when only some suggestions persist', async () => {
    const coord = makeCoord();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse()),
      // s1 saves, s2 fails (null) → partial save error + s2 stays selected.
      saveMemoryEntry: vi.fn(async (draft) =>
        draft.id?.includes('s1')
          ? { id: draft.id, name: draft.name, description: draft.description, type: draft.type, body: draft.body }
          : null,
      ),
    });
    const { result } = await connectAndSelect(port, coord);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });

    expect(result.current.connectorError).toMatch(/Saved 1 of 2/);
    // The unsaved suggestion remains for a retry.
    expect(result.current.connectorSuggestions.map((s) => s.id)).toEqual(['s2']);
  });

  it('surfaces a thrown reload() failure after a successful save, instead of an unhandled rejection', async () => {
    const coord = makeCoord({
      reload: vi.fn(async () => {
        throw new Error('reload failed');
      }),
    });
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ suggestions: [suggestion('s1')] })),
      saveMemoryEntry: vi.fn(async (draft) => ({
        id: draft.id ?? 'generated',
        name: draft.name,
        description: draft.description,
        type: draft.type,
        body: draft.body,
      })),
    });
    const { result } = await connectAndSelect(port, coord);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });

    // The save itself succeeded (savedSuggestionIds is non-empty), so the
    // suggestion is still pruned locally even though the FOLLOW-UP reload
    // threw — the reload failure is reported, not silently dropped or left
    // as an unhandled rejection.
    expect(result.current.connectorSuggestions).toEqual([]);
    expect(result.current.connectorError).toBe('reload failed');
  });

  it('captures a thrown error while saving suggestions', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse()),
      saveMemoryEntry: vi.fn(async () => {
        throw new Error('save failed');
      }),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });
    expect(result.current.connectorError).toBe('save failed');
  });

  it('reconciles saves completed before a later suggestion save throws', async () => {
    const coord = makeCoord();
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse()),
      saveMemoryEntry: vi.fn(async (draft) => {
        if (draft.id?.includes('s1')) {
          return { id: draft.id, name: draft.name, description: draft.description, type: draft.type, body: draft.body };
        }
        throw new Error('second save failed');
      }),
    });
    const { result } = await connectAndSelect(port, coord);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });

    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });

    expect(coord.reload).toHaveBeenCalledTimes(1);
    expect(result.current.connectorSuggestions.map((item) => item.id)).toEqual(['s2']);
    expect([...result.current.selectedSuggestionIds]).toEqual(['s2']);
    expect(result.current.connectorStatus).toMatch(/Saved 1 memory/);
    expect(result.current.connectorError).toBe('second save failed');
  });

  it('connects immediately (no auth step) and notifies, clearing the spinner', async () => {
    const port = makePort({
      connectConnector: vi.fn(async () => ({
        connector: connector('notion', { status: 'connected' }),
      })),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(port.notifyConnectorsChanged).toHaveBeenCalled();
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(false);
    expect(result.current.connectingConnectorIds.has('notion')).toBe(false);
  });

  it('pre-selects and reports singular counts for a one-suggestion, one-app scan', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => scanResponse({ suggestions: [suggestion('only')] })),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorStatus).toMatch(/1 suggested memory from 1 app\./);
  });

  it('captures a non-Error throw from the scan by stringifying it', async () => {
    const port = makePort({
      fetchConnectorStatuses: connectedStatuses,
      suggestConnectorMemories: vi.fn(async () => {
        throw 'plain string';
      }),
    });
    const { result } = await connectAndSelect(port, makeCoord());
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorError).toBe('plain string');
  });
});

describe('useMemoryConnectors — selection + suggestion toggles + guards', () => {
  const connectedStatuses = vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap);

  it('toggles a suggestion id on and off', () => {
    const { result } = renderHook(() => useMemoryConnectors(makePort(), makeCoord()));
    act(() => result.current.toggleConnectorSuggestion('s1'));
    expect(result.current.selectedSuggestionIds.has('s1')).toBe(true);
    act(() => result.current.toggleConnectorSuggestion('s1'));
    expect(result.current.selectedSuggestionIds.has('s1')).toBe(false);
  });

  it('deselects a connector on a second toggle', async () => {
    const port = makePort({ fetchConnectorStatuses: connectedStatuses });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    act(() => result.current.toggleConnectorSelection('notion'));
    expect(result.current.selectedConnectorIds.has('notion')).toBe(true);
    act(() => result.current.toggleConnectorSelection('notion'));
    expect(result.current.selectedConnectorIds.has('notion')).toBe(false);
  });

  it('prunes a selected app when it drops out of the connected set', async () => {
    const statuses: { current: ConnectorStatusMap } = { current: { notion: { status: 'connected' } } };
    const port = makePort({ fetchConnectorStatuses: vi.fn(async () => statuses.current) });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    act(() => result.current.toggleConnectorSelection('notion'));
    expect(result.current.selectedConnectedConnectorIds).toEqual(['notion']);

    // Notion disconnects; the reconcile effect prunes it from the selection.
    statuses.current = { notion: { status: 'available' } };
    await act(async () => {
      await result.current.reloadConnectors();
    });
    expect(result.current.selectedConnectorIds.has('notion')).toBe(false);
  });

  it('onSuggestConnectorMemory and onSaveConnectorSuggestions no-op with nothing selected', async () => {
    const port = makePort();
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(port.suggestConnectorMemories).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });
    expect(port.saveMemoryEntry).not.toHaveBeenCalled();
  });

  it('clears the pending auth id when a retry surfaces a connect error', async () => {
    const outcome: { current: ConnectorActionResult } = {
      current: { connector: connector('notion'), auth: { kind: 'pending' } },
    };
    const port = makePort({ connectConnector: vi.fn(async () => outcome.current) });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(true);

    // A retry now fails: the error is recorded and the pending id is cleared.
    outcome.current = { connector: connector('notion'), error: 'denied' };
    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.connectorConnectErrors.notion).toBe('denied');
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(false);
  });

  it('clears a recorded connect error once the connector reports connected', async () => {
    const statuses: { current: ConnectorStatusMap } = { current: {} };
    const port = makePort({
      connectConnector: vi.fn(async () => ({ connector: connector('notion'), error: 'temporary' })),
      fetchConnectorStatuses: vi.fn(async () => statuses.current),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.connectorConnectErrors.notion).toBe('temporary');

    statuses.current = { notion: { status: 'connected' } };
    await act(async () => {
      await result.current.refreshConnectorStatuses();
    });
    expect(result.current.connectorConnectErrors.notion).toBeUndefined();
  });

  it('clears a stale connect error at the start of the next connect attempt', async () => {
    const outcome: { current: ConnectorActionResult } = {
      current: { connector: connector('notion'), error: 'first try failed' },
    };
    const port = makePort({ connectConnector: vi.fn(async () => outcome.current) });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.connectorConnectErrors.notion).toBe('first try failed');

    // The retry succeeds: the stale error is dropped as the flow begins.
    outcome.current = { connector: connector('notion', { status: 'connected' }) };
    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.connectorConnectErrors.notion).toBeUndefined();
  });

  it('clears a pending auth id when a later connect resolves without an auth step', async () => {
    const outcome: { current: ConnectorActionResult } = {
      current: { connector: connector('notion'), auth: { kind: 'pending' } },
    };
    const port = makePort({ connectConnector: vi.fn(async () => outcome.current) });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));

    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(true);

    outcome.current = { connector: connector('notion', { status: 'connected' }) };
    await act(async () => {
      await result.current.onConnectMemoryConnector('notion');
    });
    expect(result.current.pendingConnectorAuthIds.has('notion')).toBe(false);
  });

  it('builds a catalogue entry from status alone when the app is missing from the fetched list', async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [] as Connector[]),
      // A status entry with no `status` field exercises the `?? "available"` fallback.
      fetchConnectorStatuses: vi.fn(async () => ({ notion: {} }) as unknown as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    const notion = result.current.memoryConnectors.find((c) => c.id === 'notion');
    expect(notion?.status).toBe('available');
  });

  it("uses the live status's own status when the app is missing from the fetched catalogue", async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [] as Connector[]),
      // Unlike the fallback case above, the status entry HAS a real status —
      // the synthetic catalogue entry must use it, not default to "available".
      fetchConnectorStatuses: vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    const notion = result.current.memoryConnectors.find((c) => c.id === 'notion');
    expect(notion?.status).toBe('connected');
  });

  it('carries accountLabel and lastError onto a synthetic catalogue entry when the app is missing from the fetched list', async () => {
    const port = makePort({
      fetchMemoryConnectors: vi.fn(async () => [] as Connector[]),
      fetchConnectorStatuses: vi.fn(
        async () =>
          ({
            notion: { status: 'error', accountLabel: 'me@example.com', lastError: 'token expired' },
          }) as ConnectorStatusMap,
      ),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    const notion = result.current.memoryConnectors.find((c) => c.id === 'notion');
    expect(notion?.accountLabel).toBe('me@example.com');
    expect(notion?.lastError).toBe('token expired');
  });

  it('reports "Scanning apps" as the scan label while a scan is in flight', async () => {
    const scan = deferred<ConnectorMemorySuggestionResponse>();
    const port = makePort({
      fetchConnectorStatuses: vi.fn(async () => ({ notion: { status: 'connected' } }) as ConnectorStatusMap),
      suggestConnectorMemories: vi.fn(() => scan.promise),
    });
    const { result } = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await result.current.reloadConnectors();
    });
    act(() => result.current.toggleConnectorSelection('notion'));
    expect(result.current.connectorScanLabel).toBe('Scan selected apps');

    let suggest!: Promise<void>;
    act(() => {
      suggest = result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorScanLabel).toBe('Scanning apps');

    await act(async () => {
      scan.resolve({ suggestions: [], attemptedLLM: true, connectors: [], contextBytes: 0 });
      await suggest;
    });
    expect(result.current.connectorScanLabel).toBe('Scan selected apps');
  });
});

describe('useMemoryConnectors — multi-app plurals + non-Error save throw', () => {
  const twoConnected = vi.fn(async () => ({ notion: { status: 'connected' }, figma: { status: 'connected' } }) as ConnectorStatusMap);
  function twoAppScan(over: Partial<ConnectorMemorySuggestionResponse> = {}): ConnectorMemorySuggestionResponse {
    return {
      suggestions: [suggestion('s1')],
      attemptedLLM: true,
      connectors: [
        { connectorId: 'notion', connectorName: 'Notion', status: 'succeeded', summary: '' },
        { connectorId: 'figma', connectorName: 'Figma', status: 'succeeded', summary: '' },
      ],
      contextBytes: 0,
      ...over,
    };
  }
  async function selectBoth(port: MemoryConnectorsPort) {
    const hook = renderHook(() => useMemoryConnectors(port, makeCoord()));
    await act(async () => {
      await hook.result.current.reloadConnectors();
    });
    act(() => hook.result.current.toggleConnectorSelection('notion'));
    act(() => hook.result.current.toggleConnectorSelection('figma'));
    return hook;
  }

  it('pluralizes the app count when several apps succeed with suggestions', async () => {
    const port = makePort({
      fetchConnectorStatuses: twoConnected,
      suggestConnectorMemories: vi.fn(async () => twoAppScan()),
    });
    const { result } = await selectBoth(port);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorStatus).toMatch(/from 2 apps\./);
  });

  it('pluralizes the app count on the no-new-suggestions path', async () => {
    const port = makePort({
      fetchConnectorStatuses: twoConnected,
      suggestConnectorMemories: vi.fn(async () => twoAppScan({ suggestions: [] })),
    });
    const { result } = await selectBoth(port);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    expect(result.current.connectorStatus).toMatch(/Checked 2 selected apps/);
  });

  it('stringifies a non-Error thrown while saving suggestions', async () => {
    const port = makePort({
      fetchConnectorStatuses: twoConnected,
      suggestConnectorMemories: vi.fn(async () => twoAppScan()),
      saveMemoryEntry: vi.fn(async () => {
        throw 'string failure';
      }),
    });
    const { result } = await selectBoth(port);
    await act(async () => {
      await result.current.onSuggestConnectorMemory();
    });
    await act(async () => {
      await result.current.onSaveConnectorSuggestions();
    });
    expect(result.current.connectorError).toBe('string failure');
  });
});

describe('useWiredMemoryConnectors', () => {
  it('binds the real memoryConnectorsPort and returns a fully-populated controller', () => {
    window.sessionStorage.removeItem('jini:memory:pending-connector-auth');
    const { result } = renderHook(() => useWiredMemoryConnectors(makeCoord()), { wrapper: ({ children }: { children: ReactNode }) => createElement(MemoryPortsProvider, { ports: { config: hostConfig, entries: hostEntries, extractions: hostExtractions, connectors: hostConnectors }, children }) });

    // The real fake-catalogue port starts with no connectors, so all six
    // memory-connector apps come back as synthesized placeholder rows.
    expect(result.current.memoryConnectors).toHaveLength(6);
    expect(result.current.memoryConnectors.every((c) => c.provider === DEFAULT_CONNECTOR_PROVIDER)).toBe(true);
    expect(result.current.connectedCount).toBe(0);
    expect(typeof result.current.reloadConnectors).toBe('function');
    expect(typeof result.current.onConnectMemoryConnector).toBe('function');
  });
});
