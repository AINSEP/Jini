import { expect, it, vi } from 'vitest';
import { save, verify } from '../hooks/publish-credential-writes.js';
import { rowFormStateFor } from '../hooks/publish-credential-draft.js';

type SaveState = Parameters<typeof save>[0];
const connected = {
  id: 'docs-key', providerId: 'docs', credentialType: 'vendor' as const, worksFor: ['docs'],
  label: 'default', configured: true as const, isDefault: true, accountLabel: null,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
};

function writeState({ credentials, targets }: Pick<SaveState, 'credentials' | 'targets'>) {
  let stored = credentials;
  let forms: SaveState['formStates'] = { docs: { ...rowFormStateFor({}, 'docs'), values: { token: ' key\n' } } };
  const createCredential = vi.fn<SaveState['port']['createCredential']>(async () => connected);
  const updateCredential = vi.fn<SaveState['port']['updateCredential']>(async () => connected);
  const verifyCredential = vi.fn<SaveState['port']['verifyCredential']>(async () => ({ status: 'valid', message: 'Valid', checkedAt: '2026-11-01T00:00:00Z' }));
  const state: SaveState = {
    providerId: 'docs', credentials, targets, t: key => key, locale: 'en', formStates: forms,
    savingRef: { current: new Set() },
    setCredentials: next => { stored = typeof next === 'function' ? next(stored) : next; },
    setFormStates: next => { forms = typeof next === 'function' ? next(forms) : next; },
    port: { createCredential, updateCredential, verifyCredential, listCredentials: async () => { throw new Error('unexpected list'); }, deleteCredential: async () => { throw new Error('unexpected delete'); } },
    deps: {
      credentialDraftError: () => null, classifyCredentialSubmitError: () => ({ kind: 'generic' }),
      translateCredentialMessage: ({ message }) => message, describeApiError: ({ fallback }) => fallback,
      publishCredentialSaveErrorMessage: ({ error }) => error, publishCredentialsLoadErrorMessage: ({ error }) => error,
      publishCredentialSelectErrorMessage: ({ error }) => error, publishCredentialVerifyErrorMessage: ({ error }) => error,
    },
  };
  return { state, createCredential, updateCredential, verifyCredential, read: () => ({ stored, forms }) };
}

const targets: SaveState['targets'] = [{ id: 'docs', label: 'Docs', configFields: [], credential: {
  tokenField: 'token', fields: [{ name: 'token', label: 'Token', required: true, secret: true }],
} }];

it('creates into an unloaded list without losing the returned connection or its token bytes', async () => {
  const f = writeState({ credentials: undefined, targets });
  await save(f.state);
  expect(f.createCredential.mock.calls).toEqual([[{ label: 'default', connection: { providerId: 'docs', token: ' key\n' } }]]);
  expect(f.read().stored).toEqual([connected]);
  expect(f.read().forms.docs).toEqual({ values: {}, saving: false, error: null, verifying: false,
    verification: undefined, verifyError: null, verifiedCredentialId: null });
  expect(f.state.savingRef.current.size).toBe(0);
});

it.each([{ targets: undefined }, { targets: [] }, { targets: [{ id: 'docs', label: 'Docs', configFields: [] }] }])('does not write until credential metadata is available (%#)', async ({ targets }) => {
  const f = writeState({ credentials: undefined, targets });
  await save(f.state);
  expect(f.createCredential).not.toHaveBeenCalled();
  expect(f.updateCredential).not.toHaveBeenCalled();
  expect(f.read().stored).toBeUndefined();
  expect(f.read().forms.docs?.values).toEqual({ token: ' key\n' });
  expect(f.state.savingRef.current.size).toBe(0);
});

it('does not verify before credentials load', async () => {
  const f = writeState({ credentials: undefined, targets });
  await verify(f.state);
  expect(f.verifyCredential).not.toHaveBeenCalled();
  expect(f.read().stored).toBeUndefined();
  expect(f.read().forms.docs?.verifying).toBe(false);
});

it('replaces only the saved connection when another provider has a row', async () => {
  const foreign = { ...connected, id: 'archive-key', providerId: 'archive', accountLabel: 'Archive owner' };
  const previous = { ...connected, accountLabel: 'Old owner' };
  const f = writeState({ credentials: [previous, foreign], targets });
  await save(f.state);
  expect(f.updateCredential.mock.calls).toEqual([[{ id: 'docs-key', input: { connection: { providerId: 'docs', token: ' key\n' } } }]]);
  expect(f.read().stored).toEqual([connected, foreign]);
  expect(f.createCredential).not.toHaveBeenCalled();
});
