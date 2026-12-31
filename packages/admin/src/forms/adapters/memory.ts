import type { FormProviderDescription } from '@jini-ai/core/contracts/forms';
import type { AdminFormsPort, AdminFormDefinition, AdminFormSubmission, AdminFormUpdatePatch } from '../../core/ports/forms.js';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import type { FormsTrashPort } from '../ports.js';
// Keep this disposable browser fixture independent of the CMS runtime.
const DEFAULT_PROVIDERS: readonly FormProviderDescription[] = [{ id: 'builtin', label: 'Built-in', fields: [], answers: "Answers are saved in this site's inbox.", validation: "Answers are checked against your form's fields.", frameOrigins: [], available: true }];
// The contract excludes slug; runtime callers cannot smuggle it through a cast either.
const PATCHABLE_KEYS = ['name', 'fields', 'notify', 'status', 'mode', 'html', 'provider'] as const;
/** The allowlisted patch keys the caller actually supplied (an explicit `undefined` is not a value). */
function suppliedPatch(patch: AdminFormUpdatePatch, current: AdminFormDefinition): AdminFormUpdatePatch {
  const supplied = Object.fromEntries(PATCHABLE_KEYS.filter(key => patch[key] !== undefined).map(key => [key, patch[key]]));
  // A legacy host may edit the defaults without knowing about routes. Only [] clears them.
  if (patch.notify && patch.notify.routes === undefined && current.notify.routes) {
    return { ...supplied, notify: { ...patch.notify, routes: current.notify.routes } };
  }
  return supplied;
}
const VERSION_CONFLICT_MESSAGE = 'This form changed since you opened it. Reload it before saving.';
/** Matches the versioned PUT route: a conditional definition write is never paired with a status
 * change, and a basis with nothing to write is refused rather than treated as a read. The basis
 * itself is compared here and never persisted (it is not in `PATCHABLE_KEYS`). */
function assertVersionBasis({ current, patch, supplied }: { current: AdminFormDefinition; patch: AdminFormUpdatePatch; supplied: AdminFormUpdatePatch }): void {
  if (patch.expectedVersion === undefined) return;
  if (supplied.status !== undefined) throw new AdminApiError({ message: 'Save the form and change its status as two separate actions.', status: 400 }, { code: 'VALIDATION_ERROR' });
  if (Object.keys(supplied).length === 0) throw new AdminApiError({ message: 'Change at least one form setting before saving.', status: 400 }, { code: 'VALIDATION_ERROR' });
  if (current.version !== patch.expectedVersion) throw new AdminApiError({ message: VERSION_CONFLICT_MESSAGE, status: 409 }, { code: 'VERSION_CONFLICT' });
}
/** An unversioned legacy row gains version 1 on its first actual write; an empty patch is no write. */
function nextVersion({ current, supplied }: { current: AdminFormDefinition; supplied: AdminFormUpdatePatch }): Pick<AdminFormDefinition, 'version'> {
  if (Object.keys(supplied).length === 0) return current.version === undefined ? {} : { version: current.version };
  return { version: (current.version ?? 0) + 1 };
}
/** The core contract's add/edit-only invariant: a fields replacement must keep every current id. */
function assertNoFieldRemoved({ current, patch }: { current: AdminFormDefinition; patch: AdminFormUpdatePatch }): void {
  if (!patch.fields) return;
  const incomingIds = new Set(patch.fields.map(field => field.id));
  if (current.fields.some(field => !incomingIds.has(field.id))) {
    throw new AdminApiError({ message: 'existing form fields cannot be removed', status: 400 }, { code: 'FORMS_FIELD_VALIDATION_ERROR' });
  }
}
function createMemoryFormWriters(
  definitions: AdminFormDefinition[],
  { now, nextId, nextFakeId, missing }: { now: () => string; nextId: (() => string) | undefined; nextFakeId: () => string; missing: (id: string) => never },
): Pick<AdminFormsPort, 'createFormDefinition' | 'updateFormDefinition'> {
  return {
    async createFormDefinition(input, options = {}) {
      if (definitions.some(form => form.slug === input.slug)) throw new AdminApiError({ message: 'form slug already exists', status: 409 });
      let id = nextId?.() ?? nextFakeId();
      if (!nextId) while (definitions.some(form => form.id === id)) id = nextFakeId();
      if (definitions.some(form => form.id === id)) throw new AdminApiError({ message: 'form id already exists', status: 409 });
      const created: AdminFormDefinition = { ...structuredClone(input), id, notify: structuredClone(options.notify ?? { enabled: false, recipients: [] }), status: 'active', createdAt: now(), updatedAt: now(), version: 1 };
      definitions.push(created);
      return structuredClone(created);
    },
    async updateFormDefinition({ id }, patch = {}) {
      const current = definitions.find(form => form.id === id) ?? missing(id);
      const supplied = suppliedPatch(patch, current);
      assertVersionBasis({ current, patch, supplied });
      assertNoFieldRemoved({ current, patch });
      const updated = { ...current, ...structuredClone(supplied), updatedAt: now(), ...nextVersion({ current, supplied }) };
      definitions[definitions.indexOf(current)] = updated;
      return structuredClone(updated);
    },
  };
}

function createMemoryFormLookup(definitions: AdminFormDefinition[]) {
  const missing = (id: string, { kind = 'form definition' }: { kind?: 'form definition' | 'form submission' } = {}): never => {
    throw new AdminApiError({ message: `${kind} '${id}' was not found`, status: 404 });
  };
  const find = (id: string) => definitions.find(form => form.slug === id) ?? definitions.find(form => form.id === id) ?? missing(id);
  const definitionId = (id: string) => definitions.find(form => form.slug === id)?.id ?? id;
  return { missing, find, definitionId };
}

/** A scoped, deterministic in-memory API with the core contract's add/edit-only invariant. */
export function createMemoryFormsApi(
  _required: Record<string, never> = {},
  { forms = [], submissions = [], providers = DEFAULT_PROVIDERS, now = () => new Date(0).toISOString(), nextId }: {
    forms?: readonly AdminFormDefinition[]; submissions?: readonly AdminFormSubmission[]; providers?: readonly FormProviderDescription[];
    now?: () => string; nextId?: () => string;
  } = {},
): AdminFormsPort & { readonly forms: AdminFormDefinition[]; readonly submissions: AdminFormSubmission[]; readonly trash: FormsTrashPort } {
  const descriptions = structuredClone([...providers]);
  const definitions = structuredClone([...forms]);
  const answers = structuredClone([...submissions]);
  let sequence = definitions.length;
  const nextFakeId = () => { sequence += 1; return `fake-${sequence}`; };
  const { missing, find, definitionId } = createMemoryFormLookup(definitions);
  const findSubmission = (formId: string, id: string) => {
    const resolvedId = definitionId(formId);
    return answers.find(item => item.id === id && item.formDefinitionId === resolvedId && item.status !== 'trash') ?? missing(id, { kind: 'form submission' });
  };
  const remove = (type: 'form' | 'form_submission', id: string) => {
    const rows = type === 'form' ? definitions : answers;
    const index = rows.findIndex(row => row.id === id);
    if (index < 0) missing(id, { kind: type === 'form' ? 'form definition' : 'form submission' });
    // The fixture retains submission payloads just as the generic Trash owner does. Definitions
    // keep their existing separate fixture projection; the core has no definition-delete method.
    if (type === 'form_submission') answers[index] = { ...answers[index]!, status: 'trash' };
    else rows.splice(index, 1);
  };
  return {
    forms: definitions, submissions: answers,
    async listFormProviders(_required, _optional = {}) { return structuredClone(descriptions); },
    async listFormDefinitions(_required, _optional = {}) { return structuredClone(definitions); },
    async getFormDefinition({ id }, _optional = {}) { return structuredClone(find(id)); },
    ...createMemoryFormWriters(definitions, { now, nextId, nextFakeId, missing }),
    // O(n log n) time/O(n) space over the fixture submissions; one filtered cursor page,
    // no per-row I/O. This adapter is a disposable contract fixture, not a production store.
    async listFormSubmissions({ formId }, { cursor, limit = 50 } = {}) {
      const resolvedId = definitionId(formId);
      const sorted = answers.filter(item => item.formDefinitionId === resolvedId && item.status !== 'trash').sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || b.id.localeCompare(a.id));
      const start = cursor ? sorted.findIndex(item => item.id === cursor) + 1 : 0;
      if (cursor && start === 0) throw new AdminApiError({ message: 'invalid submissions cursor', status: 400 });
      if (!Number.isInteger(limit) || limit < 1) throw new AdminApiError({ message: 'invalid submissions limit', status: 400 });
      const items = sorted.slice(start, start + limit);
      return { items: structuredClone(items), nextCursor: start + limit < sorted.length ? items.at(-1)!.id : null };
    },
    async getFormSubmission({ formId, submissionId }, _optional = {}) { return structuredClone(findSubmission(formId, submissionId)); },
    async deleteFormSubmission({ formId, submissionId }, _optional = {}) {
      const found = findSubmission(formId, submissionId);
      remove('form_submission', found.id);
    },
    trash: { async trash({ type, id }, _optional = {}) { remove(type, id); return { ok: true, version: null }; } },
  };
}
