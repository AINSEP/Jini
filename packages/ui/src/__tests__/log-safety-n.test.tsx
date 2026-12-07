// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { useSettingsSlice } from '../features/panel-kit/hooks/use-settings-slice.hooks.js';

const secret = 'SENTINEL_PRIVATE_N';
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('keeps the final unmount save queued and reports its rejection once', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const save = vi.fn(() => Promise.reject(new Error(secret)));
  const { result, unmount } = renderHook(() => useSettingsSlice({ defaultValue: 'default', load: async () => 'loaded', save,
    refreshPort: { publish: () => {}, subscribe: () => () => {} } }, {}));
  await waitFor(() => expect(result.current.value).toBe('loaded'));
  act(() => result.current.onChange('edited'));
  expect(save).not.toHaveBeenCalled(); unmount();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls.flat().join(' ')).not.toContain(secret);
});


it('warns once when the default icon stylesheet is missing and releases its marker', async () => {
  vi.resetModules();
  const { ensureRemixIconStylesheet, REMIXICON_STYLESHEET_MARKER } = await import('../react/components/RemixIcon.stylesheet.js');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const report = createConsoleLogger({ prefix: '' });
  document.querySelectorAll(`[${REMIXICON_STYLESHEET_MARKER}]`).forEach(element => element.remove());
  ensureRemixIconStylesheet({}, { report });
  const link = document.querySelector(`[${REMIXICON_STYLESHEET_MARKER}]`)!;
  link.dispatchEvent(new Event('error')); link.dispatchEvent(new Event('error'));
  ensureRemixIconStylesheet({}, { report });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(document.querySelector(`[${REMIXICON_STYLESHEET_MARKER}]`)).toBeNull();
});
