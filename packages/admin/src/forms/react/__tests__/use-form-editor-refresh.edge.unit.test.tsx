import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createFormEditorController } from '../../controllers/form-editor.controller.js';
import { fakeFormsCatalog } from '../../__tests__/fakes/forms-catalog.js';
import type { AdminFormDefinition } from '../../models.js';
import { useFormEditorGeneration, useFormEditorRefresh, type TaggedFormRead } from '../hooks/use-form-editor-refresh.hooks.js';

const definition: AdminFormDefinition = { id: 'f1', name: 'Contact', slug: 'contact', status: 'active', version: 1,
  fields: [], notify: { enabled: false, recipients: [] }, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' };

it('a missing controller refuses to apply a definition and a reload still requests a fresh read', () => {
  const refetch = vi.fn();
  const { result } = renderHook(() => {
    const generation = useFormEditorGeneration({ formId: 'f1' });
    return useFormEditorRefresh({ stateController: null, formId: 'f1', isNew: false,
      list: { data: undefined, isFetching: false, refetch }, generation });
  });
  expect(result.current.applyIncoming({ form: definition })).toBe('ignore');
  act(() => result.current.reload.request());
  expect(refetch.mock.calls).toEqual([[]]);
  expect(result.current.reload).toMatchObject({ pending: true, confirmOpen: false, available: false });
});

it('a tagged result for a different route never seeds the current controller or schedules another read', () => {
  const controller = createFormEditorController({ catalog: fakeFormsCatalog() });
  controller.seed({ form: definition });
  const refetch = vi.fn();
  const initialProps: { data: TaggedFormRead | undefined } = { data: undefined };
  const { result, rerender } = renderHook(({ data }: { data: TaggedFormRead | undefined }) => {
    const generation = useFormEditorGeneration({ formId: 'f1' });
    const refresh = useFormEditorRefresh({ stateController: controller, formId: 'f1', isNew: false,
      list: { data, isFetching: false, refetch }, generation });
    return { generation, refresh };
  }, { initialProps });
  const read = { ...result.current.generation.readTag(), formId: 'other' };
  rerender({ data: { read, data: { ...definition, id: 'other', name: 'Wrong route' } } });
  expect(controller.getSnapshot().form).toEqual(definition);
  expect(controller.getSnapshot().name).toBe('Contact');
  expect(result.current.refresh.reload.available).toBe(false);
  expect(refetch.mock.calls).toEqual([]);
});

it('refresh requests made during overlapping writes are coalesced until the last write settles', () => {
  const controller = createFormEditorController({ catalog: fakeFormsCatalog() });
  const refetch = vi.fn();
  const listeners = new Set<() => void>();
  const events = { subscribe: ({ onRefresh }: { onRefresh: () => void }) => { listeners.add(onRefresh); return () => { listeners.delete(onRefresh); }; } };
  const { result, unmount } = renderHook(() => {
    const generation = useFormEditorGeneration({ formId: 'f1' });
    return { generation, refresh: useFormEditorRefresh({ stateController: controller, formId: 'f1', isNew: false,
      list: { data: undefined, isFetching: false, refetch }, generation, events }) };
  });
  const first = result.current.generation.beginWrite();
  const second = result.current.generation.beginWrite();
  act(() => { listeners.forEach(listener => listener()); listeners.forEach(listener => listener()); });
  expect(refetch.mock.calls).toEqual([]);
  result.current.generation.settleWrite(first);
  act(() => result.current.refresh.afterWrite());
  expect(refetch.mock.calls).toEqual([]);
  result.current.generation.settleWrite(second);
  act(() => result.current.refresh.afterWrite());
  expect(refetch.mock.calls).toEqual([[]]);
  act(() => result.current.refresh.afterWrite());
  expect(refetch.mock.calls).toEqual([[]]);
  unmount();
  expect(listeners.size).toBe(0);
});
