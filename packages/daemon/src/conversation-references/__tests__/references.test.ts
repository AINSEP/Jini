import { expect, it } from 'vitest';
import { createConversationReferences, type ConversationReference, type ReferenceScope } from '../index.js';
import { fixture, reference, scope } from './fixture.js';

it.each(['library-file', 'source-note', 'generated-draft'] as const)(
  'issues a typed %s citation only after the host verifies the selection', async kind => {
    const f = fixture();
    const selected: ConversationReference = { ...reference, kind };
    f.verifySelection.mockResolvedValue({ reference: selected, title: 'Selected source' });
    const grant = await f.issue();
    expect(f.verifySelection).toHaveBeenCalledExactlyOnceWith({ scope, selectionId: 'host-picker-receipt' });
    expect(grant).toEqual({ id: 'grant-1', scope, reference: selected, title: 'Selected source', issuedAt: 42 });
    expect(await f.references.list({ scope })).toEqual([grant]);
    expect(f.read).not.toHaveBeenCalled();
    f.read.mockResolvedValueOnce({ reference: selected, title: 'Selected source', text: 'Source content' });
    const citation = { grantId: grant.id, reference: selected };
    expect(await f.references.resolve({ scope, citation })).toEqual({ status: 'resolved', citation,
      source: { reference: selected, title: 'Selected source', text: 'Source content' } });
  },
);

it('does not issue a grant for an unverified selection or a selection verifier failure', async () => {
  const f = fixture();
  f.verifySelection.mockResolvedValueOnce(null);
  await expect(f.issue()).rejects.toThrow('selection');
  f.verifySelection.mockRejectedValueOnce(new Error('picker unavailable'));
  await expect(f.issue()).rejects.toThrow('picker unavailable');
  expect(await f.references.list({ scope })).toEqual([]);
});

it.each<ReferenceScope>([
  { ...scope, conversationId: 'chat-b' }, { ...scope, principalId: 'other' },
])('does not list, resolve or revoke another scope: %j', async foreign => {
  const f = fixture();
  const grant = await f.issue();
  const citation = { grantId: grant.id, reference };
  expect(await f.references.list({ scope: foreign })).toEqual([]);
  expect(await f.references.resolve({ scope: foreign, citation })).toEqual({ status: 'unavailable', citation });
  expect(await f.references.revoke({ scope: foreign, grantId: grant.id })).toBe(false);
  expect(await f.references.list({ scope })).toEqual([grant]);
  expect(f.read).not.toHaveBeenCalled();
});

it('resolves the same citation across turns and from a review card, then refuses it after revocation', async () => {
  const f = fixture();
  const grant = await f.issue();
  const citation = { grantId: grant.id, reference };
  const expected = { status: 'resolved', citation, source: {
    reference, title: 'Earlier file', text: 'Review this content', href: '/library/file-1',
  } };
  expect(await f.references.resolve({ scope, citation })).toEqual(expected);
  expect(await f.references.resolve({ scope, citation })).toEqual(expected);
  expect(f.read).toHaveBeenCalledWith({ scope, reference });
  expect(await f.references.revoke({ scope, grantId: grant.id })).toBe(true);
  expect(await f.references.resolve({ scope, citation })).toEqual({ status: 'unavailable', citation });
  expect(await f.references.list({ scope })).toEqual([]);
  expect(f.read).toHaveBeenCalledTimes(2);
});

it.each([
  { ...reference, id: 'unselected' }, { ...reference, kind: 'source-note' as const },
  { ...reference, revision: 'v2' },
])('refuses a modified citation before reading: %j', async changed => {
  const f = fixture();
  const grant = await f.issue();
  const citation = { grantId: grant.id, reference: changed };
  expect(await f.references.resolve({ scope, citation })).toEqual({ status: 'unavailable', citation });
  expect(f.read).not.toHaveBeenCalled();
});

it('returns unavailable when a selected source was deleted or changed revision', async () => {
  const f = fixture();
  const grant = await f.issue();
  const citation = { grantId: grant.id, reference };
  f.read.mockResolvedValueOnce(null);
  expect(await f.references.resolve({ scope, citation })).toEqual({ status: 'unavailable', citation });
  f.read.mockResolvedValueOnce({ reference: { ...reference, revision: 'v2' }, title: 'Changed', text: 'private' });
  expect(await f.references.resolve({ scope, citation })).toEqual({ status: 'unavailable', citation });
});

it('rechecks a grant after an asynchronous read so revoking an in-flight read withholds its content', async () => {
  const f = fixture();
  const grant = await f.issue();
  const citation = { grantId: grant.id, reference };
  let finish!: (value: Awaited<ReturnType<typeof f.read>>) => void;
  let entered!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  f.read.mockImplementationOnce(() => { entered(); return new Promise<Awaited<ReturnType<typeof f.read>>>(resolve => { finish = resolve; }); });
  const pending = f.references.resolve({ scope, citation });
  await reading;
  await f.references.revoke({ scope, grantId: grant.id });
  finish({ reference, title: 'Withheld', text: 'private' });
  expect(await pending).toEqual({ status: 'unavailable', citation });
});

it('preserves individual grants when another selection is revoked', async () => {
  const f = fixture();
  const first = await f.issue();
  const second = await f.issue();
  await f.references.revoke({ scope, grantId: first.id });
  expect(await f.references.list({ scope })).toEqual([second]);
  expect(await f.references.resolve({ scope, citation: { grantId: second.id, reference } }))
    .toMatchObject({ status: 'resolved', source: { text: 'Review this content' } });
});

it('never reuses a revoked identifier and keeps grants detached from host or caller mutations', async () => {
  const f = fixture();
  const selected = { reference: { ...reference }, title: 'Before' };
  f.verifySelection.mockResolvedValue(selected);
  const grant = await f.issue();
  selected.reference.id = 'changed';
  selected.title = 'After';
  expect(await f.references.list({ scope })).toEqual([{ id: grant.id, scope, reference, title: 'Before', issuedAt: 42 }]);
  await f.references.revoke({ scope, grantId: grant.id });
  const duplicate = createConversationReferences({ store: f.store, verifySelection: f.verifySelection,
    read: f.read, mintId: () => grant.id, now: () => 42 });
  await expect(duplicate.issue({ scope, selectionId: 'new-selection' })).rejects.toThrow('identifier');
});

it('rejects empty scopes and malformed references even when a host callback supplies them', async () => {
  const f = fixture();
  await expect(f.references.issue({ scope: { ...scope, conversationId: '' }, selectionId: 'receipt' })).rejects.toThrow('scope');
  expect(f.verifySelection).not.toHaveBeenCalled();
  f.verifySelection.mockResolvedValueOnce({ reference: { ...reference, revision: '' }, title: 'Broken' });
  await expect(f.issue()).rejects.toThrow('reference');
  expect(await f.references.list({ scope })).toEqual([]);
});

it('reuses injected grant storage across service instances without restoring revoked authority', async () => {
  const f = fixture();
  const grant = await f.issue();
  const next = createConversationReferences({ store: f.store, verifySelection: f.verifySelection,
    read: f.read, mintId: () => 'fresh-id', now: () => 99 });
  const citation = { grantId: grant.id, reference };
  expect(await next.resolve({ scope, citation })).toMatchObject({ status: 'resolved' });
  await next.revoke({ scope, grantId: grant.id });
  expect(await f.references.resolve({ scope, citation })).toEqual({ status: 'unavailable', citation });
  expect(await next.revoke({ scope, grantId: grant.id })).toBe(false);
});

it('fails closed on grant storage errors and does not fabricate a missing citation', async () => {
  const f = fixture();
  const missing = { grantId: 'missing', reference };
  expect(await f.references.resolve({ scope, citation: missing })).toEqual({ status: 'unavailable', citation: missing });
  const broken = createConversationReferences({ store: { ...f.store, get: () => { throw new Error('offline'); } },
    verifySelection: f.verifySelection, read: f.read, mintId: () => 'id', now: () => 42 });
  await expect(broken.resolve({ scope, citation: missing })).rejects.toThrow('offline');
  expect(f.read).not.toHaveBeenCalled();
});

it('captures citation and scope before waiting for storage', async () => {
  const f = fixture();
  const grant = await f.issue();
  const inputScope = { ...scope };
  const citation = { grantId: grant.id, reference: { ...reference } };
  const pending = f.references.resolve({ scope: inputScope, citation });
  inputScope.conversationId = 'chat-b';
  citation.reference.id = 'other';
  citation.grantId = 'other';
  expect(await pending).toEqual({ status: 'resolved', citation: { grantId: grant.id, reference }, source: {
    reference, title: 'Earlier file', text: 'Review this content', href: '/library/file-1',
  } });
});
