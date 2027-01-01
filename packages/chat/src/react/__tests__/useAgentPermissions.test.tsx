import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import * as policy from '@jini-ai/agent-runtime/agent-permissions';
import { useAgentPermissions } from '../hooks/useAgentPermissions.js';

it('shows stored switches, everything else on, and saves a change', async () => {
  const save = vi.fn(async () => undefined);
  const store = { load: async () => ({ web: false }), save };
  const view = renderHook(() => useAgentPermissions({ store, policy }));
  expect(view.result.current.canEdit).toBe(false);
  expect(view.result.current.nativeToolPolicy).toBeUndefined();
  await waitFor(() => expect(view.result.current.canEdit).toBe(true));
  expect(view.result.current.capabilities?.filter(item => !item.enabled).map(item => item.key)).toEqual(['web']);
  await act(async () => view.result.current.onChange({ key: 'shell', enabled: false }));
  expect(save).toHaveBeenCalledWith({ capabilities: expect.objectContaining({ shell: false, web: false, fileWrite: true }) });
  expect(view.result.current.nativeToolPolicy?.nativeCapabilities?.shell).toBe(false);
});

it('says why the switches could not be read', async () => {
  const store = { load: async () => { throw new Error('settings.json is not readable'); }, save: async () => undefined };
  const view = renderHook(() => useAgentPermissions({ store, policy }));
  await waitFor(() => expect(view.result.current.error)
    .toBe('Could not load Agent permissions: settings.json is not readable'));
  expect(view.result.current.enabled).toBe(false);
});

it('removes credentials and control sequences from a failed save', async () => {
  const store = {
    load: async () => ({}),
    save: async () => { throw new Error(`Write was refused; password=fixture-secret ${String.fromCharCode(27)}[31mretry`); },
  };
  const view = renderHook(() => useAgentPermissions({ store, policy }));
  await waitFor(() => expect(view.result.current.canEdit).toBe(true));
  await act(async () => view.result.current.onChange({ key: 'shell', enabled: false }));
  expect(view.result.current.error).toBe('Could not save Agent permissions: Write was refused; password=[redacted] retry');
});

it('does not read or watch the store while permissions are unavailable, and does once they are', async () => {
  const load = vi.fn(async () => ({}));
  const subscribe = vi.fn(() => () => undefined);
  const store = { load, subscribe, save: async () => undefined };
  const view = renderHook(({ reason }: { reason?: string | undefined }) =>
    useAgentPermissions({ store, policy }, { unavailableReason: reason }), { initialProps: { reason: 'Hosted model' } as { reason?: string | undefined } });
  expect(load).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  view.rerender({ reason: undefined });
  await waitFor(() => expect(view.result.current.canEdit).toBe(true));
  expect(subscribe).toHaveBeenCalledOnce();
});

it('keeps saved permissions on a failed refresh and allows a retry', async () => {
  let refresh!: () => void;
  const load = vi.fn(async () => ({ web: false }));
  const store = { load, save: async () => undefined, subscribe(listener: () => void) {
    refresh = listener;
    return () => undefined;
  } };
  const view = renderHook(() => useAgentPermissions({ store, policy }));
  await waitFor(() => expect(view.result.current.canEdit).toBe(true));
  load.mockRejectedValueOnce(new Error('offline'));
  await act(async () => refresh());
  expect(view.result.current.error).toContain('offline');
  expect(view.result.current.nativeToolPolicy?.nativeCapabilities?.web).toBe(false);
  load.mockResolvedValueOnce({ web: true });
  await act(async () => view.result.current.retry!());
  expect(view.result.current.error).toBeNull();
  expect(view.result.current.nativeToolPolicy?.nativeCapabilities?.web).toBe(true);
});
