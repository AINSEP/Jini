import { describe, expect, it } from 'vitest';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import type { AdminFormDefinition } from '../models.js';
import { formDraftIsDirty, formRefreshDecision, formSaveInput, isVersionConflict, sameFormDefinition, type FormEditorWriteState } from '../form-editor-refresh.js';

function form({ patch = {} }: { patch?: Partial<AdminFormDefinition> } = {}): AdminFormDefinition {
  return { id: 'contact-id', name: 'Contact', slug: 'contact', status: 'active',
    fields: [{ id: 'email', label: 'Email', type: 'email', required: true }], notify: { enabled: false, recipients: [] },
    createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', ...patch };
}

function state({ applied }: { applied: AdminFormDefinition | null }): FormEditorWriteState {
  return { form: applied, provider: applied?.provider ?? { id: 'builtin', config: {} }, mode: applied?.mode ?? 'builder',
    html: applied?.html ?? '', name: applied?.name ?? '', slug: applied?.slug ?? '', fields: applied?.fields ?? [],
    notify: applied?.notify ?? { enabled: false, recipients: [] } };
}

describe('form definition refresh contracts', () => {
  it('an unloaded draft has no saved baseline, while an edit to a loaded definition is dirty', () => {
    expect(formDraftIsDirty({ state: { ...state({ applied: null }), name: 'Typed before load' } })).toBe(false);
    const applied = form();
    expect(formDraftIsDirty({ state: state({ applied }) })).toBe(false);
    expect(formDraftIsDirty({ state: { ...state({ applied }), name: 'Local title' } })).toBe(true);
  });

  it.each([
    { incoming: form(), force: false, dirty: false, decision: 'ignore' },
    { incoming: form(), force: true, dirty: true, decision: 'seed' },
    { incoming: form({ patch: { status: 'disabled' } }), force: false, dirty: false, decision: 'seed' },
    { incoming: form({ patch: { name: 'Remote title' } }), force: false, dirty: true, decision: 'offer' },
    { incoming: form({ patch: { version: 1 } }), force: false, dirty: false, decision: 'seed' },
  ])('legacy refresh decides $decision (force=$force, dirty=$dirty)', ({ incoming, force, dirty, decision }) => {
    expect(formRefreshDecision({ applied: form(), incoming, dirty }, { force })).toBe(decision);
  });

  it.each([
    { incoming: form(), force: true, decision: 'ignore' },
    { incoming: form({ patch: { version: 2 } }), force: true, decision: 'ignore' },
    { incoming: form({ patch: { version: 3 } }), force: false, decision: 'ignore' },
    { incoming: form({ patch: { version: 3 } }), force: true, decision: 'seed' },
    { incoming: form({ patch: { id: 'other-id', version: 4 } }), force: true, decision: 'ignore' },
    { incoming: form({ patch: { version: 4 } }), force: false, decision: 'offer' },
  ])('a numbered draft accepts only its own eligible basis ($decision, force=$force)', ({ incoming, force, decision }) => {
    expect(formRefreshDecision({ applied: form({ patch: { version: 3 } }), incoming, dirty: true }, { force })).toBe(decision);
  });

  it('the first read seeds despite unsaved inputs and definition equality includes notification recipients', () => {
    const applied = form();
    expect(formRefreshDecision({ applied: null, incoming: applied, dirty: true })).toBe('seed');
    expect(sameFormDefinition({ a: applied, b: { ...applied, status: 'disabled', version: 20 } })).toBe(true);
    expect(sameFormDefinition({ a: applied, b: { ...applied, notify: { enabled: true, recipients: ['ops@example.test'] } } })).toBe(false);
  });

  it('new built-in builder saves omit identity, revision and authoring fields; an explicit provider is carried unchanged', () => {
    const draft = { ...state({ applied: null }), name: 'Reservations' };
    expect(formSaveInput({ state: draft })).toEqual({ patch: { name: 'Reservations', fields: [], notify: { enabled: false, recipients: [] } } });
    const provider = { id: 'webhook', config: { endpoint: 'https://forms.example.test' } };
    expect(formSaveInput({ state: { ...draft, provider, mode: 'html', html: '<form>Reserve</form>' } })).toEqual({ patch: {
      name: 'Reservations', fields: [], notify: { enabled: false, recipients: [] }, mode: 'html', html: '<form>Reserve</form>', provider,
    } });
  });

  it('switching a stored HTML form to builder preserves its real ID, basis, notification and explicit built-in provider', () => {
    const provider = { id: 'builtin', config: {} };
    const applied = form({ patch: { mode: 'html', html: '<form>Old</form>', version: 8, provider, notify: { enabled: true, recipients: ['ops@example.test'] } } });
    expect(formSaveInput({ state: { ...state({ applied }), mode: 'builder', name: 'Edited' } })).toEqual({ id: 'contact-id', patch: {
      name: 'Edited', fields: [{ id: 'email', label: 'Email', type: 'email', required: true }],
      notify: { enabled: true, recipients: ['ops@example.test'] }, provider, mode: 'builder', expectedVersion: 8,
    } });
  });

  it('only the typed version-conflict code classifies a save as stale', () => {
    expect(isVersionConflict({ error: new AdminApiError({ message: 'Changed elsewhere', status: 409 }, { code: 'VERSION_CONFLICT' }) })).toBe(true);
    expect(isVersionConflict({ error: new AdminApiError({ message: 'VERSION_CONFLICT', status: 409 }, { code: 'FORBIDDEN' }) })).toBe(false);
    expect(isVersionConflict({ error: { code: 'VERSION_CONFLICT', message: 'Changed elsewhere' } })).toBe(false);
  });
});
