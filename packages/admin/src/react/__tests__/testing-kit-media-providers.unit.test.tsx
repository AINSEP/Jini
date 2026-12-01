import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { fakeAdminKit } from '../testing-kit.js';
import type { MediaProviderMap, MediaProvidersPort, UseMediaProvidersTabOptions } from '../kit-media-providers.js';

const catalogPolicy: UseMediaProvidersTabOptions['catalogPolicy'] = {
  canonicalMediaProviderId: ({ id }) => id,
  normalizeMediaProviderMap: ({ providers }) => ({ ...providers }),
};

it('reconciles daemon credentials while preserving edited fields and locally added providers', async () => {
  const initial = { existing: { apiKeyTail: 'old1', baseUrl: 'https://old.test' }, stale: { apiKeyTail: 'gone' } };
  const daemon = { existing: { apiKeyTail: 'new2', baseUrl: 'https://remote.test', source: 'daemon' }, fresh: { model: 'fresh-model' } };
  const fetchMediaProviders = vi.fn<MediaProvidersPort['fetchMediaProviders']>()
    .mockResolvedValueOnce(initial).mockResolvedValueOnce(daemon);
  let saved: MediaProviderMap = {};
  const saveMediaProviders = vi.fn<MediaProvidersPort['saveMediaProviders']>(async next => { saved = next; return next; });
  const port = { fetchMediaProviders, saveMediaProviders };
  const { mediaProviders } = fakeAdminKit();
  const { result } = renderHook(() => mediaProviders.useMediaProvidersTab({ port, catalogPolicy }));
  await waitFor(() => expect(result.current.load).toEqual({ status: 'ok' }));
  act(() => {
    result.current.updateProvider('existing', { baseUrl: 'https://local.test' });
    result.current.updateProvider('local-only', { apiKey: 'local-secret' });
  });
  act(() => result.current.reload());
  const expected = {
    existing: { apiKeyTail: 'old1', baseUrl: 'https://local.test', source: 'daemon' },
    fresh: { model: 'fresh-model' }, 'local-only': { apiKey: 'local-secret' },
  };
  await waitFor(() => expect(result.current.providers).toEqual(expected));
  expect(result.current.pendingProviderIds).toEqual(new Set(['existing', 'local-only']));
  act(() => result.current.saveChanges());
  await waitFor(() => expect(result.current.save).toEqual({ status: 'saved' }));
  expect(saved).toEqual(expected);
  expect(result.current.pendingProviderIds).toEqual(new Set());
  expect(saveMediaProviders.mock.calls).toEqual([[expected]]);
  expect(fetchMediaProviders.mock.calls).toEqual([[], []]);
});

it.each([
  { failure: new Error('Save refused'), message: 'Save refused' },
  { failure: 'offline', message: 'save failed' },
])('a failed clear reports $message and a reload does not resurrect a missing local edit', async ({ failure, message }) => {
  const port: MediaProvidersPort = {
    fetchMediaProviders: vi.fn(async () => ({})),
    saveMediaProviders: vi.fn<MediaProvidersPort['saveMediaProviders']>().mockRejectedValueOnce(failure).mockResolvedValue({}),
  };
  const { mediaProviders } = fakeAdminKit();
  const { result } = renderHook(() => mediaProviders.useMediaProvidersTab({ port, catalogPolicy }));
  await waitFor(() => expect(result.current.load).toEqual({ status: 'ok' }));
  act(() => result.current.updateProvider('local-only', { apiKey: 'unsaved-key' }));
  expect(result.current.providers).toEqual({ 'local-only': { apiKey: 'unsaved-key' } });
  act(() => result.current.clearProvider('local-only'));
  await waitFor(() => expect(result.current.save).toEqual({ status: 'save-error', message }));
  expect(result.current.providers).toEqual({});
  act(() => result.current.reload());
  await waitFor(() => expect(port.fetchMediaProviders).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.load).toEqual({ status: 'ok' }));
  expect(result.current.providers).toEqual({});
  act(() => result.current.saveChanges());
  await waitFor(() => expect(result.current.save).toEqual({ status: 'saved' }));
  expect(result.current.pendingProviderIds).toEqual(new Set());
  expect(port.saveMediaProviders).toHaveBeenNthCalledWith(1, {});
  expect(port.saveMediaProviders).toHaveBeenNthCalledWith(2, {});
});
