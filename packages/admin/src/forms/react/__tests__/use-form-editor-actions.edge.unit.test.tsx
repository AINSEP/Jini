import { act, renderHook } from './harness.js';
import { expect, it, vi } from 'vitest';
import { createFormEditorController } from '../../controllers/form-editor.controller.js';
import { createMemoryFormsApi } from '../../adapters/memory.js';
import { fakeFormsCatalog } from '../../__tests__/fakes/forms-catalog.js';
import { useFormEditorActions, useFormEditorMutations, useFormEditorSetters } from '../hooks/use-form-editor-parts.hooks.js';
import { useFormEditorGeneration } from '../hooks/use-form-editor-refresh.hooks.js';
import type { AdminFormDefinition } from '../../models.js';

const form: AdminFormDefinition = {
  id: 'f1', name: 'Contact', slug: 'contact', status: 'active', version: 1, fields: [],
  notify: { enabled: false, recipients: [] }, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
};

it.each(['absent', 'unseeded'] as const)('adopts a status response when the optional controller is %s', async kind => {
  const api = createMemoryFormsApi({}, { forms: [form] });
  const controller = kind === 'absent' ? null : createFormEditorController({ catalog: fakeFormsCatalog() });
  const snapshotController = createFormEditorController({ catalog: fakeFormsCatalog() });
  snapshotController.seed({ form });
  const state = snapshotController.getSnapshot();
  const setForm = vi.fn();
  const applyIncoming = vi.fn(() => 'ignore' as const);
  const afterWrite = vi.fn();
  const { result } = renderHook(() => useFormEditorActions({
    isNew: false, state, stateController: controller,
    setters: { ...useFormEditorSetters({ stateController: controller }), setForm },
    mutations: useFormEditorMutations({ port: api, formId: form.id }),
    generation: useFormEditorGeneration({ formId: form.id }),
    refresh: { applyIncoming, afterWrite, conflict: vi.fn() }, navigate: vi.fn(), t: key => key, clipboard: undefined,
  }));
  await act(async () => { await result.current.handleStatusToggle(); });
  const saved = await api.getFormDefinition({ id: form.id });
  expect(saved.status).toBe('disabled');
  expect(saved.version).toBe(2);
  expect(setForm.mock.calls).toEqual([[saved]]);
  expect(applyIncoming.mock.calls).toEqual([]);
  expect(afterWrite.mock.calls).toEqual([[]]);
});

it('persists a save without an optional controller and settles the refresh once', async () => {
  const api = createMemoryFormsApi({}, { forms: [form] });
  const seeded = createFormEditorController({ catalog: fakeFormsCatalog() });
  seeded.seed({ form });
  const state = { ...seeded.getSnapshot(), name: 'Authored draft' };
  const afterWrite = vi.fn();
  const { result } = renderHook(() => useFormEditorActions({
    isNew: false, state, stateController: null, setters: useFormEditorSetters({ stateController: null }),
    mutations: useFormEditorMutations({ port: api, formId: form.id }),
    generation: useFormEditorGeneration({ formId: form.id }),
    refresh: { applyIncoming: () => 'ignore', afterWrite, conflict: vi.fn() }, navigate: vi.fn(), t: key => key, clipboard: undefined,
  }));
  await act(async () => { await result.current.handleSave(); });
  expect(await api.getFormDefinition({ id: form.id })).toMatchObject({ id: 'f1', name: 'Authored draft', version: 2 });
  expect(afterWrite.mock.calls).toEqual([[]]);
});
