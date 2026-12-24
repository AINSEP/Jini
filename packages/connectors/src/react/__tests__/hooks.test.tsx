// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorUiProvider, useConnectorUiPorts } from '../context.js';
import { useConnectorCatalog, useConnectorInstaller } from '../hooks.js';
import { copy, fakeCatalog, fakeInstaller, listing } from './fixtures.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function silenceReactErrors(): void {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
}

describe('useConnectorCatalog', () => {
  it('loads a page and re-queries when the query or trust filter changes', async () => {
    const catalog = fakeCatalog();
    const { result } = renderHook(() => useConnectorCatalog({ catalog }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.listings.map((item) => item.id)).toEqual(['com.acme/docs']);
    expect(catalog.list).toHaveBeenLastCalledWith({ query: '', includeCommunity: false });

    act(() => result.current.setQuery('oauth'));
    await waitFor(() => expect(catalog.list).toHaveBeenLastCalledWith({ query: 'oauth', includeCommunity: false }));

    act(() => result.current.setIncludeCommunity(true));
    await waitFor(() => expect(catalog.list).toHaveBeenLastCalledWith({ query: 'oauth', includeCommunity: true }));
  });

  it('reports the page stale and dropped counts', async () => {
    const catalog = fakeCatalog({
      list: vi.fn(async () => ({ listings: [], nextCursor: 'next', dropped: 3, stale: true })),
    });
    const { result } = renderHook(() => useConnectorCatalog({ catalog }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.stale).toBe(true);
    expect(result.current.dropped).toBe(3);
  });

  it('keeps a failure as state instead of throwing', async () => {
    const catalog = fakeCatalog({ list: vi.fn(async () => { throw new Error('registry down'); }) });
    const { result } = renderHook(() => useConnectorCatalog({ catalog }));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.message).toBe('registry down');
  });

  it('wraps a non-Error rejection', async () => {
    const catalog = fakeCatalog({ list: vi.fn(async () => { throw 'nope'; }) });
    const { result } = renderHook(() => useConnectorCatalog({ catalog }));
    await waitFor(() => expect(result.current.error?.message).toBe('nope'));
  });

  it('reloads on demand', async () => {
    const catalog = fakeCatalog();
    const { result } = renderHook(() => useConnectorCatalog({ catalog }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const before = vi.mocked(catalog.list).mock.calls.length;
    act(() => result.current.reload());
    await waitFor(() => expect(vi.mocked(catalog.list).mock.calls.length).toBe(before + 1));
  });

  it('falls back to the provider ports and seeds the query', async () => {
    const catalog = fakeCatalog();
    const installer = fakeInstaller();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ConnectorUiProvider ports={{ catalog, installer, copy }}>{children}</ConnectorUiProvider>
    );
    const { result } = renderHook(() => useConnectorCatalog({ initialQuery: 'seed' }), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(catalog.list).toHaveBeenCalledWith({ query: 'seed', includeCommunity: false });
  });

  it('exposes the provider ports and refuses to run without them', () => {
    const catalog = fakeCatalog();
    const installer = fakeInstaller();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ConnectorUiProvider ports={{ catalog, installer, copy }}>{children}</ConnectorUiProvider>
    );
    const { result } = renderHook(() => useConnectorUiPorts(), { wrapper });
    expect(result.current).toEqual({ catalog, installer, copy });
    silenceReactErrors();
    expect(() => renderHook(() => useConnectorUiPorts())).toThrow(/ConnectorUiProvider/);
  });

  it('names the missing port', () => {
    silenceReactErrors();
    expect(() => renderHook(() => useConnectorCatalog())).toThrow(/pass a catalog port/);
  });
});

describe('useConnectorInstaller', () => {
  it('lists installed connectors on mount', async () => {
    const installed = [{ id: 'docs-server', title: 'Docs', transport: 'remote' as const, url: 'https://mcp.example/sse', auth: 'none' as const, status: 'connected' as const }];
    const installer = fakeInstaller({ list: vi.fn(async () => installed) });
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(result.current.installed).toEqual(installed));
  });

  it('records the connect result, clears pending and refreshes', async () => {
    const installer = fakeInstaller();
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(installer.list).toHaveBeenCalled());
    await act(async () => {
      await result.current.connect({ listing: listing() });
    });
    expect(installer.connect).toHaveBeenCalledWith({ listing: listing() });
    expect(result.current.lastConnect).toEqual({ targetId: 'com.acme/docs', result: { status: 'connected', serverId: 'docs-server' } });
    expect(result.current.pendingId).toBeNull();
    expect(vi.mocked(installer.list).mock.calls.length).toBeGreaterThan(1);
  });

  it('records a connect failure and rethrows it', async () => {
    const installer = fakeInstaller({ connect: vi.fn(async () => { throw new Error('refused'); }) });
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await act(async () => {
      await expect(result.current.connect({ url: 'https://mcp.example' })).rejects.toThrow('refused');
    });
    expect(result.current.error?.message).toBe('refused');
    expect(result.current.pendingId).toBeNull();
  });

  it('falls back to the provider installer', async () => {
    const installer = fakeInstaller();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ConnectorUiProvider ports={{ catalog: fakeCatalog(), installer, copy }}>{children}</ConnectorUiProvider>
    );
    renderHook(() => useConnectorInstaller(), { wrapper });
    await waitFor(() => expect(installer.list).toHaveBeenCalled());
  });

  it('never overlaps list reads for automatic re-reads, and reads once more afterwards', async () => {
    let release!: (rows: []) => void;
    const list = vi.fn().mockReturnValueOnce(new Promise<[]>((resolve) => { release = resolve; })).mockResolvedValue([]);
    // One port for every render: a new one means a new workspace and resets the hook.
    const installer = fakeInstaller({ list });
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    act(() => { result.current.revalidate?.(); result.current.revalidate?.(); });
    await act(async () => undefined);
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => release([]));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('preserves the error from a rejected check through its list refresh', async () => {
    const list = vi.fn().mockResolvedValue([]);
    const installer = fakeInstaller({ list, check: async () => { throw new Error('Check unavailable'); } });
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await act(async () => { await expect(result.current.check!('docs')).rejects.toThrow('Check unavailable'); });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(result.current.failure).toMatchObject({ code: 'CONNECTOR_CHECK_FAILED' });
    expect(result.current.failureTargetId).toBe('docs');
  });

  it('refreshes the installed list on demand', async () => {
    const installer = fakeInstaller();
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(installer.list).toHaveBeenCalledTimes(1));
    act(() => result.current.refresh());
    await waitFor(() => expect(installer.list).toHaveBeenCalledTimes(2));
  });

  it('disconnects and refreshes', async () => {
    const installer = fakeInstaller();
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(installer.list).toHaveBeenCalledTimes(1));
    await act(async () => {
      await result.current.disconnect('docs-server');
    });
    expect(installer.disconnect).toHaveBeenCalledWith('docs-server');
    expect(installer.list).toHaveBeenCalledTimes(2);
  });

  it('records a disconnect failure', async () => {
    const installer = fakeInstaller({ disconnect: vi.fn(async () => { throw new Error('gone'); }) });
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await act(async () => {
      await expect(result.current.disconnect('docs-server')).rejects.toThrow('gone');
    });
    expect(result.current.error?.message).toBe('gone');
  });

  it('keeps a list failure in state', async () => {
    const installer = fakeInstaller({ list: vi.fn(async () => { throw new Error('store down'); }) });
    const { result } = renderHook(() => useConnectorInstaller({ installer }));
    await waitFor(() => expect(result.current.error?.message).toBe('store down'));
  });

  it('names the missing port', () => {
    silenceReactErrors();
    expect(() => renderHook(() => useConnectorInstaller())).toThrow(/pass an installer port/);
  });
});
