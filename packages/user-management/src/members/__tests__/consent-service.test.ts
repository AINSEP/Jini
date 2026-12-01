import { expect, it, vi } from 'vitest';
import { checkConsent, confirmConsent, requestConsent, revokeConsent, type ConsentServiceDeps } from '../consent-service.js';
import { InMemoryMemberConsentRepo, InMemoryMemberRepo } from '../repo.memory.js';
import { MemberNotFoundError, type MemberConsentRecord } from '../types.js';

const at = '2026-11-01T00:00:00.000Z';
const later = '2026-11-02T00:00:00.000Z';
const scope = { workspaceId: 'ws', memberId: 'member', purpose: 'newsletter' };
const input = { ...scope, evidence: { source: 'signup', consentTextHash: 'copy-v2' }, originModule: 'newsletter' };

function fixture({ memberExists = true }: { memberExists?: boolean } = {}) {
  let now = Date.parse(at);
  const ids = vi.fn(() => 'consent-1');
  const members = new InMemoryMemberRepo({}, { initialRows: memberExists ? [{
    id: 'member', workspaceId: 'ws', email: 'member@example.test', status: 'active', createdAt: at, updatedAt: at, version: 1,
  }] : [] });
  const consents = new InMemoryMemberConsentRepo();
  const deps: ConsentServiceDeps = { members, consents, clock: { nowMs: () => now }, ids: { newId: ids } };
  return { deps, consents, ids, advance: () => { now = Date.parse(later); } };
}

function storedConsent({ status }: { status: MemberConsentRecord['status'] }): MemberConsentRecord {
  return { id: 'consent-1', ...scope, status, evidence: { source: 'old-form' }, createdAt: at, updatedAt: at, version: 1,
    ...(status === 'granted' ? { grantedAt: at } : {}), ...(status === 'revoked' ? { grantedAt: at, revokedAt: at } : {}) };
}

it('requests pending consent and appends attributed evidence in the same transaction', async () => {
  const f = fixture();
  let inTransaction = false;
  const order: string[] = [];
  const save = f.consents.save.bind(f.consents);
  const append = f.consents.appendRevision.bind(f.consents);
  vi.spyOn(f.consents, 'transaction').mockImplementation(async ({ fn }) => {
    inTransaction = true;
    try { return await fn(); } finally { inTransaction = false; }
  });
  vi.spyOn(f.consents, 'save').mockImplementation(async row => {
    if (!inTransaction) throw new Error('save escaped transaction');
    order.push('save'); await save(row);
  });
  vi.spyOn(f.consents, 'appendRevision').mockImplementation(async row => {
    if (!inTransaction) throw new Error('revision escaped transaction');
    order.push('revision'); return append(row);
  });
  const expected = { id: 'consent-1', ...scope, status: 'pending', evidence: input.evidence, createdAt: at, updatedAt: at, version: 1 };
  expect(await requestConsent({ deps: f.deps, input })).toEqual({ consent: expected });
  expect(await f.consents.findByMemberAndPurpose(scope)).toEqual(expected);
  expect(await f.consents.listRevisions(scope)).toEqual([{ seq: 1, ...scope, consentId: 'consent-1', op: 'consent_request',
    beforeJson: null, afterJson: { status: 'pending' }, originModule: 'newsletter', createdAt: at }]);
  expect(order).toEqual(['save', 'revision']);
  expect(f.ids.mock.calls).toEqual([[]]);
});

it.each(['pending', 'granted', 'revoked'] as const)('a new request resets %s consent while retaining identity and creation time', async status => {
  const f = fixture();
  await f.consents.save(storedConsent({ status }));
  f.advance();
  const expected = { ...storedConsent({ status }), status: 'pending', evidence: input.evidence,
    grantedAt: undefined, revokedAt: undefined, updatedAt: later, version: 2 };
  expect(await requestConsent({ deps: f.deps, input })).toEqual({ consent: expected });
  expect(await f.consents.findByMemberAndPurpose(scope)).toEqual(expected);
  expect(await f.consents.listRevisions(scope)).toEqual([{ seq: 1, ...scope, consentId: 'consent-1', op: 'consent_request',
    beforeJson: { status }, afterJson: { status: 'pending' }, originModule: 'newsletter', createdAt: later }]);
  expect(f.ids.mock.calls).toEqual([]);
});

it.each([requestConsent, confirmConsent])('requires an existing member before requesting or confirming consent (%#)', async write => {
  const f = fixture({ memberExists: false });
  const result = write({ deps: f.deps, input });
  await expect(result).rejects.toBeInstanceOf(MemberNotFoundError);
  await expect(result).rejects.toHaveProperty('message', "member 'member' was not found");
  expect(await f.consents.findByMemberAndPurpose(scope)).toBeNull();
  expect(await f.consents.listRevisions(scope)).toEqual([]);
  expect(f.ids.mock.calls).toEqual([]);
});

it('confirmation grants only the requested purpose and records replacement evidence and grant time', async () => {
  const f = fixture();
  await requestConsent({ deps: f.deps, input });
  f.advance();
  const evidence = { source: 'confirmation', confirmTokenId: 'token-9' };
  const expected = { id: 'consent-1', ...scope, status: 'granted', evidence, grantedAt: later, createdAt: at, updatedAt: later, version: 2 };
  expect(await confirmConsent({ deps: f.deps, input: { ...input, evidence } })).toEqual({ consent: expected });
  expect(await f.consents.findByMemberAndPurpose(scope)).toEqual(expected);
  expect((await f.consents.listRevisions(scope)).find(row => row.op === 'consent_confirm')).toEqual({
    seq: 2, ...scope, consentId: 'consent-1', op: 'consent_confirm', beforeJson: { status: 'pending' },
    afterJson: { status: 'granted' }, originModule: 'newsletter', createdAt: later,
  });
  expect(await checkConsent({ deps: f.deps, input: scope })).toEqual({ status: 'granted' });
  expect(await checkConsent({ deps: f.deps, input: { ...scope, purpose: 'marketing' } })).toEqual({ status: 'none' });
});

it.each(['none', 'granted', 'revoked'] as const)('refuses to confirm %s consent without altering its record or ledger', async status => {
  const f = fixture();
  const before = status === 'none' ? null : storedConsent({ status });
  if (before) await f.consents.save(before);
  await expect(confirmConsent({ deps: f.deps, input })).rejects.toThrow(new MemberNotFoundError(
    "no pending consent request found for member 'member' / purpose 'newsletter'"));
  expect(await f.consents.findByMemberAndPurpose(scope)).toEqual(before);
  expect(await f.consents.listRevisions(scope)).toEqual([]);
});

it.each(['pending', 'granted'] as const)('revokes %s consent once and preserves the first revocation on repeat', async status => {
  const f = fixture();
  await f.consents.save(storedConsent({ status }));
  f.advance();
  const expected = { ...storedConsent({ status }), status: 'revoked', revokedAt: later, updatedAt: later, version: 2 };
  expect(await revokeConsent({ deps: f.deps, input: scope })).toEqual({ consent: expected });
  expect(await revokeConsent({ deps: f.deps, input: scope })).toEqual({ consent: expected });
  expect(await f.consents.findByMemberAndPurpose(scope)).toEqual(expected);
  expect(await f.consents.listRevisions(scope)).toEqual([{ seq: 1, ...scope, consentId: 'consent-1', op: 'consent_revoke',
    beforeJson: { status }, afterJson: { status: 'revoked' }, originModule: 'members', createdAt: later }]);
  expect(await checkConsent({ deps: f.deps, input: scope })).toEqual({ status: 'revoked' });
});

it('rejects revoking an unknown purpose without creating a consent or revision', async () => {
  const f = fixture();
  await expect(revokeConsent({ deps: f.deps, input: scope })).rejects.toThrow(new MemberNotFoundError(
    "no consent record found for member 'member' / purpose 'newsletter'"));
  expect(await f.consents.findByMemberAndPurpose(scope)).toBeNull();
  expect(await f.consents.listRevisions(scope)).toEqual([]);
});

it('reads pending consent within its workspace without consulting member existence', async () => {
  const f = fixture({ memberExists: false });
  await f.consents.save(storedConsent({ status: 'pending' }));
  vi.spyOn(f.deps.members, 'findById').mockImplementation(async () => { throw new Error('Consent reads do not look up members'); });
  expect(await checkConsent({ deps: f.deps, input: scope })).toEqual({ status: 'pending' });
  expect(await checkConsent({ deps: f.deps, input: { ...scope, workspaceId: 'other' } })).toEqual({ status: 'none' });
});
