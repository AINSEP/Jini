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

it('shows a diagnostic reference when the switches could not be read', async () => {
  const error = new Error('settings.json is not readable');
  const store = { load: async () => { throw error; }, save: async () => undefined };
  const reporter = { record: vi.fn(() => ({ errorId: 'ERR-1234-5678-9abc-def0' })) };
  const view = renderHook(() => useAgentPermissions({ store, policy }, { reporter }));
  await waitFor(() => expect(view.result.current.error)
    .toBe('Could not load Agent permissions. (error ERR-1234-5678-9abc-def0)'));
  expect(reporter.record).toHaveBeenCalledWith({
    error,
    step: 'Could not load Agent permissions.',
    operation: 'chat.agent-permissions',
  });
  expect(view.result.current.error).not.toContain(error.message);
  expect(view.result.current.enabled).toBe(false);
});
