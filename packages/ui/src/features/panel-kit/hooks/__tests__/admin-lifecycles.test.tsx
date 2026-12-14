import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { useSettingsSlice } from '../use-settings-slice.hooks.js';
import { SAVE_DEBOUNCE_MS, type SettingsSliceRefreshPort } from '../settings-slice.helpers.js';
import { useStandingDraftAutosave, type StandingDraftAutosavePort } from '../use-standing-draft-autosave.hooks.js';
import { createStandingDraftLocalBackup } from '../../helpers/standing-draft-local-backup.js';

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); });

describe('injected admin lifecycles', () => {
  it('reports a failed unmount save without exposing the settings or provider error', async () => {
    vi.useFakeTimers();
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    const save = vi.fn(async () => { throw new Error('upstream echoed a secret'); });
    const refreshPort: SettingsSliceRefreshPort = { publish: () => {}, subscribe: () => () => {} };
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
    try {
      const { result, unmount } = renderHook(() => useSettingsSlice({
        defaultValue: 'original', refreshPort, load: async () => 'original', save, reporter,
      }, {}));
      await act(async () => {});
      act(() => result.current.onChange('sensitive edited value'));
      unmount();
      await act(async () => {});

      expect(save.mock.calls).toEqual([[{ next: 'sensitive edited value', previous: 'original' }, {}]]);
      expect(diagnostic.mock.calls).toEqual([['[settings] Final save failed after unmount. (error ERR-1111-1111-1111-0001)']]);
      expect(reports).toHaveLength(1);
    } finally {
      diagnostic.mockRestore();
    }
  });

  it('keeps pending edits across a background refresh and diffs an unmount flush against the committed base', async () => {
    vi.useFakeTimers();
    let finishFirst!: () => void;
    const pending = new Promise<void>((resolve) => { finishFirst = resolve; });
    const writes: Array<{ next: string; previous: string }> = [];
    const refreshPort: SettingsSliceRefreshPort = { publish: () => {}, subscribe: () => () => {} };
    const { result, unmount } = renderHook(() => useSettingsSlice({
      defaultValue: 'A', refreshPort, load: async () => 'A',
      save: async (input) => {
        writes.push(input);
        if (writes.length === 1) await pending;
        return ['value'];
      },
    }, {}));
    await act(async () => {});
    act(() => result.current.onChange('B'));
    await act(async () => { vi.advanceTimersByTime(SAVE_DEBOUNCE_MS); });
    act(() => result.current.onChange('A'));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.value).toBe('A');
    unmount();
    await act(async () => { finishFirst(); });
    expect(writes).toEqual([{ next: 'B', previous: 'A' }, { next: 'A', previous: 'B' }]);
  });

  it('parks refused text under the captured principal and recovers it through the injected backup owner', async () => {
    vi.useFakeTimers();
    const backup = createStandingDraftLocalBackup({ keyPrefix: 'editor-refusal.', getStorage: () => localStorage }, {});
    let attempts = 0;
    const port: StandingDraftAutosavePort = {
      getBackupPrincipalId: () => 'operator',
      getAutosave: async () => ({ autosave: null }),
      putAutosave: async () => { attempts++; return { applied: false }; },
      discardAutosave: async () => ({ ok: true }),
    };
    const draft = { bodyFormat: 'html' as const, bodyHtml: 'unsaved text', title: 'draft', slug: 'draft', baseVersion: 1 };
    const first = renderHook(() => useStandingDraftAutosave({ port, backup, entryId: 'entry', enabled: true }, {}));
    await act(async () => {});
    act(() => first.result.current.scheduleAutosave(draft));
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(first.result.current.staleBasis?.draft).toEqual(draft);
    act(() => first.result.current.scheduleAutosave({ ...draft, title: 'next edit' }));
    await act(async () => { vi.advanceTimersByTime(15000); });
    expect(attempts).toBe(1);
    expect(backup.read({ entryId: 'entry' }, { principalId: 'different-operator' })).toBeNull();
    first.unmount();
    const second = renderHook(() => useStandingDraftAutosave({ port, backup, entryId: 'entry', enabled: true }, {}));
    await act(async () => {});
    expect(second.result.current.recoverableDraft).toMatchObject(draft);
    await act(async () => { await second.result.current.clearStandingDraft(); });
    expect(backup.read({ entryId: 'entry' }, { principalId: 'operator' })).toBeNull();
  });
});
