import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fakeAdminKit } from '../testing-kit.js';
import type { MediaProviderMap, UseMediaProvidersTabOptions } from '../kit-media-providers.js';

const catalogPolicy: UseMediaProvidersTabOptions['catalogPolicy'] = {
  canonicalMediaProviderId: ({ id }) => id, normalizeMediaProviderMap: ({ providers }) => ({ ...providers }),
};

it('reload merges daemon markers with local edits and retains a newly added provider absent from the daemon', async () => {
  const fetchMediaProviders = vi.fn<UseMediaProvidersTabOptions['port']['fetchMediaProviders']>()
    .mockResolvedValueOnce({ a: { apiKeyConfigured: true, apiKeyTail: '1234', model: 'old' } })
    .mockResolvedValueOnce({ a: { apiKeyConfigured: true, apiKeyTail: '5678', model: 'outside' }, remote: { model: 'remote-model' } });
  const saveMediaProviders = vi.fn<UseMediaProvidersTabOptions['port']['saveMediaProviders']>(async providers => providers);
  const port = { fetchMediaProviders, saveMediaProviders };
  const { result } = renderHook(() => fakeAdminKit().mediaProviders.useMediaProvidersTab({ port, catalogPolicy }));
  await waitFor(() => expect(result.current.load.status).toBe('ok'));
  act(() => { result.current.updateProvider('a', { model: 'local-model' }); result.current.updateProvider('new', { baseUrl: 'https://new.test' }); });
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.load.status).toBe('ok'));
  expect(result.current.providers).toEqual({
    a: { apiKeyConfigured: true, apiKeyTail: '1234', model: 'local-model' },
    remote: { model: 'remote-model' }, new: { baseUrl: 'https://new.test' },
  });
  expect([...result.current.pendingProviderIds].sort()).toEqual(['a', 'new']);
  expect(result.current.hasAnyConfigured).toBe(true);
  expect(saveMediaProviders.mock.calls).toEqual([]);
});

it('a non-Error save failure preserves pending edits and a retry adopts the authoritative saved map', async () => {
  const saved: MediaProviderMap = { a: { apiKeyConfigured: true, apiKeyTail: '7788' } };
  const saveMediaProviders = vi.fn<UseMediaProvidersTabOptions['port']['saveMediaProviders']>()
    .mockRejectedValueOnce('offline').mockResolvedValueOnce(saved);
  const port = { fetchMediaProviders: async () => ({}), saveMediaProviders };
  const { result } = renderHook(() => fakeAdminKit().mediaProviders.useMediaProvidersTab({ port, catalogPolicy }));
  await waitFor(() => expect(result.current.load.status).toBe('ok'));
  act(() => result.current.updateProvider('a', { apiKey: 'local-7788' }));
  act(() => result.current.saveChanges());
  await waitFor(() => expect(result.current.save).toEqual({ status: 'save-error', message: 'save failed' }));
  expect(result.current.providers).toEqual({ a: { apiKey: 'local-7788' } });
  expect([...result.current.pendingProviderIds]).toEqual(['a']);
  act(() => result.current.saveChanges());
  await waitFor(() => expect(result.current.save.status).toBe('saved'));
  expect(result.current.providers).toEqual(saved);
  expect([...result.current.pendingProviderIds]).toEqual([]);
  expect(saveMediaProviders.mock.calls).toEqual([[{ a: { apiKey: 'local-7788' } }], [{ a: { apiKey: 'local-7788' } }]]);
});

it('a reload during a pending clear does not recreate an undefined row for the removed local edit', async () => {
  let stored: MediaProviderMap = { a: { apiKeyConfigured: true, apiKeyTail: '1234' } };
  let finish!: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  const port: UseMediaProvidersTabOptions['port'] = {
    fetchMediaProviders: async () => ({ ...stored }),
    saveMediaProviders: vi.fn(async next => { stored = { ...next }; await saving; return { ...stored }; }),
  };
  const { result } = renderHook(() => fakeAdminKit().mediaProviders.useMediaProvidersTab({ port, catalogPolicy }));
  await waitFor(() => expect(result.current.load.status).toBe('ok'));
  act(() => result.current.updateProvider('a', { model: 'local-model' }));
  expect([...result.current.pendingProviderIds]).toEqual(['a']);
  act(() => result.current.clearProvider('a'));
  expect(result.current.providers).toEqual({});
  expect(result.current.save.status).toBe('saving');
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.load.status).toBe('ok'));
  expect(result.current.providers).toEqual({});
  expect(Object.keys(result.current.providers)).toEqual([]);
  expect(vi.mocked(port.saveMediaProviders).mock.calls).toEqual([[{}]]);
  await act(async () => { finish(); await saving; });
  await waitFor(() => expect(result.current.save.status).toBe('saved'));
  expect(result.current.providers).toEqual({});
  expect([...result.current.pendingProviderIds]).toEqual([]);
});
