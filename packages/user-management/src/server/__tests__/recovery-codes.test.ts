import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { AuthServiceDeps, MfaFactor } from "@jini-ai/core/contracts/site/user-management-server";
import { IdentityValidationError } from '../../core/errors.js';
import { createSessionForPrincipal, login } from '../auth-service.js';
import { seedIdentity } from '../seed.js';
import { NodeSessionTokens } from '../session-tokens.js';
import { createTransactionalInMemoryIdentityRepos } from '../repo.memory-transactions.js';
import * as memory from '../repo.memory.js';
import { issueRecoveryCodes, recoverOwner, resetOwnerPassword, type RecoveryCodeStore, resolveOwnerResetTarget } from '../recovery-codes.js';

/** Real identity transitions, with deterministic clock/hash seams and a rollback-capable kit store. */
async function fixture() {
  const repos = createTransactionalInMemoryIdentityRepos({ repos: {
    principals: new memory.InMemoryPrincipalRepo({}), users: new memory.InMemoryUserRepo({ assertVersionedWrite }),
    sessions: new memory.InMemorySessionRepo({}), roles: new memory.InMemoryRoleRepo({ assertVersionedWrite }),
    policies: new memory.InMemoryPolicyRepo({ assertVersionedWrite }), policyPermissions: new memory.InMemoryPolicyPermissionRepo({}),
    rolePolicies: new memory.InMemoryRolePolicyRepo({}), principalRoles: new memory.InMemoryPrincipalRoleRepo({}),
    principalPolicies: new memory.InMemoryPrincipalPolicyRepo({}),
  } });
  let id = 0;
  let failVerification = false;
  const auth: AuthServiceDeps = { repos, tokens: new NodeSessionTokens({}),
    idGen: { newId: () => `id-${++id}` }, clock: { nowMs: () => 1_800_000_000_000 },
    hasher: { hash: async ({ password }) => `hashed:${password}`,
      verify: async ({ hash, password }) => !failVerification && hash === `hashed:${password}` },
  };
  let stored: Record<string, string[]> = {};
  let factor: MfaFactor | null = null;
  const mfaStore: NonNullable<AuthServiceDeps['mfaStore']> = {
    factor: async () => factor,
    saveFactor: async value => { factor = value; },
    pending: async () => null,
    savePending: async () => { throw new Error('This fixture does not enroll MFA'); },
    clearPending: async () => {},
    clear: async () => { factor = null; },
  };
  auth.mfaStore = mfaStore;
  const key = (scope: { workspaceId: string; principalId: string }) => JSON.stringify([scope.workspaceId, scope.principalId]);
  const codes: RecoveryCodeStore = {
    replace: async scope => { stored[key(scope)] = [...scope.hashes]; },
    contains: async scope => (stored[key(scope)] ?? []).includes(scope.hash),
    clear: async scope => { delete stored[key(scope)]; },
  };
  const transactions = repos.transactions;
  repos.transactions = { run: input => transactions.run({ ...input, execute: async () => {
    const snapshot = structuredClone({ stored, factor });
    try { return await input.execute(); } catch (error) { ({ stored, factor } = snapshot); throw error; }
  } }) };
  const { ownerPrincipalId } = await seedIdentity({ deps: auth,
    input: { workspaceId: 'a', ownerUsername: 'renamed-owner', ownerPassword: 'old' } });
  const deps = { auth, codes, seededOwnerPrincipalId: ownerPrincipalId };
  const scope = { workspaceId: 'a', principalId: ownerPrincipalId };
  return { auth, deps, scope, mfaStore, stored: () => structuredClone(stored),
    failVerification: () => { failVerification = true; } };
}

test('issues exactly ten distinct 256-bit codes and stores only scoped hashes; rotation invalidates the old kit', async () => {
  const f = await fixture();
  const kit = await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  assert.equal(kit.codes.length, 10);
  assert.equal(new Set(kit.codes).size, 10);
  for (const code of kit.codes) {
    assert.match(code, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(f.stored()).includes(code));
  }
  await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  await assert.rejects(recoverOwner({ deps: f.deps, input: { ...f.scope, code: kit.codes[0]!, password: 'new' } }, {}));
});

test('two simultaneous redemptions have one winner, revoke sessions, and invalidate every remaining code', async () => {
  const f = await fixture();
  const session = await createSessionForPrincipal({ deps: f.auth, input: f.scope });
  const kit = await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  const outcomes = await Promise.allSettled([kit.codes[0]!, kit.codes[1]!].map(code =>
    recoverOwner({ deps: f.deps, input: { ...f.scope, code, password: 'new' } }, {})));
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.deepEqual(f.stored(), {});
  assert.ok((await f.auth.repos.sessions.findById({ workspaceId: 'a', id: session.session.id }))?.revokedAt);
  await login({ deps: f.auth, input: { workspaceId: 'a', username: 'renamed-owner', password: 'new' } });
  await assert.rejects(login({ deps: f.auth, input: { workspaceId: 'a', username: 'renamed-owner', password: 'old' } }));
});

test.each(['reset', 'recover'] as const)('failed read-back verification rolls back %s', async action => {
  const f = await recoveryState();
  f.failVerification();
  const operations = { reset: resetOwnerPassword, recover: recoverOwner };
  await assert.rejects(operations[action]({ deps: f.deps, input: f.recoveryInput }, {}), {
    code: 'owner-reset-verification',
    message: 'The new owner password could not be verified. No recovery changes were saved. Ask the host operator to check password hashing. Details: owner-reset-verification',
  });
  await assertRecoveryState(f);
});

test('a code cannot recover another workspace or another owner', async () => {
  const f = await fixture();
  const kit = await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  const other = await seedIdentity({ deps: f.auth, input: { workspaceId: 'b', ownerUsername: 'other', ownerPassword: 'other' } });
  await assert.rejects(recoverOwner({ deps: f.deps, input: {
    workspaceId: 'b', principalId: other.ownerPrincipalId, code: kit.codes[0]!, password: 'new',
  } }, {}));
  assert.equal((await f.auth.repos.users.findByPrincipalId({ workspaceId: 'b', principalId: other.ownerPrincipalId }))?.passwordHash, 'hashed:other');
});

test('kit issuance requires the current password; direct owner reset refuses staff without promoting them', async () => {
  const f = await fixture();
  await assert.rejects(issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'wrong' } }, {}));
  await f.auth.repos.principals.save({ id: 'staff', workspaceId: 'a', kind: 'user', displayName: 'Staff', status: 'active', createdAt: '2026-01-01T00:00:00Z' });
  await assert.rejects(resetOwnerPassword({ deps: f.deps, input: { workspaceId: 'a', principalId: 'staff', password: 'new' } }, {}));
  assert.deepEqual(await f.auth.repos.principalRoles.listByPrincipalId({ workspaceId: 'a', principalId: 'staff' }), []);
});

test('host reset resolves a renamed owner by identity and refuses an explicit staff username', async () => {
  const f = await fixture();
  assert.equal((await resolveOwnerResetTarget({ deps: f.deps, input: f.scope }, {})).username, 'renamed-owner');
  await assert.rejects(resolveOwnerResetTarget({ deps: f.deps, input: { ...f.scope, username: 'staff' } }, {}));
});


test('kit issuance verifies an existing credential even when it exceeds the new-password policy', async () => {
  const f = await fixture();
  const password = 'p'.repeat(513);
  const owner = (await f.auth.repos.users.findByPrincipalId(f.scope))!;
  await f.auth.repos.users.save({ ...owner, passwordHash: `hashed:${password}` });
  assert.equal((await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password } }, {})).codes.length, 10);
});

test('an owner id with no active principal row is refused as unavailable', async () => {
  const f = await fixture();
  const deps = { ...f.deps, seededOwnerPrincipalId: 'ghost' };
  await assert.rejects(issueRecoveryCodes({ deps, input: { workspaceId: 'a', principalId: 'ghost', password: 'old' } }, {}),
    { message: 'The owner account is unavailable. Ask the host operator to check the owner account.' });
  assert.deepEqual(f.stored(), {});
});

test.each([false, true])('broken entropy stores no replacement kit (existing kit: %s)', async existing => {
  const f = await fixture();
  // Exercise both initial issuance and a rotation that must retain the existing kit.
  if (existing) await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  const before = f.stored();
  const session = await createSessionForPrincipal({ deps: f.auth, input: f.scope });
  const factor = { ...f.scope, sealedSecret: 'sealed-factor', lastStep: 123 };
  await f.mfaStore.saveFactor(factor);
  const real = f.auth.tokens;
  for (const newToken of [() => 'a'.repeat(64), (() => { let n = 0; return () => `${++n}`.padStart(64, 'z'); })()]) {
    const auth = { ...f.auth, tokens: { newToken, hashToken: real.hashToken.bind(real) } };
    const deps = {
      ...f.deps, auth,
      mfa: {
        auth, seededOwnerPrincipalId: f.scope.principalId, store: f.mfaStore,
        secrets: { seal: async ({ secret }: { secret: string }) => secret, open: async () => 'fixture-secret' },
        totp: { generate: () => 'fixture-secret', uri: () => 'otpauth://test', verify: async ({ code }: { code: string }) => code === '123456' ? 124 : null },
      },
    };
    await assert.rejects(issueRecoveryCodes({ deps, input: { ...f.scope, password: 'old', code: '123456' } }, {}),
      { code: 'recovery-entropy', message: 'Recovery code generation failed. Try again after the host operator checks the entropy source. Details: recovery-entropy' });
  }
  assert.deepEqual(f.stored(), before);
  assert.equal((await f.auth.repos.users.findByPrincipalId(f.scope))?.passwordHash, 'hashed:old');
  assert.deepEqual(await f.mfaStore.factor(f.scope), factor);
  assert.equal((await f.auth.repos.sessions.findById({ workspaceId: f.scope.workspaceId, id: session.session.id }))?.revokedAt, undefined);
});

test('a code that is not 64 lowercase hex characters is refused before any lookup or password change', async () => {
  const f = await fixture();
  await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  const before = f.stored();
  for (const code of ['', 'A'.repeat(64), 'a'.repeat(63), `${'a'.repeat(64)}\n`]) {
    await assert.rejects(recoverOwner({ deps: f.deps, input: { ...f.scope, code, password: 'new' } }, {}),
      { message: 'The recovery code was not accepted. Use an unused code from your latest download.' });
  }
  assert.deepEqual(f.stored(), before);
  await login({ deps: f.auth, input: { workspaceId: 'a', username: 'renamed-owner', password: 'old' } }, {});
});

const STORE_MISSING = 'Ask the host operator to check the recovery-code store. Details: owner-recovery-store-missing';

test('a missing recovery-code store issues no kit and names the missing store', async () => {
  const f = await fixture();
  const deps = { ...f.deps, codes: undefined as unknown as RecoveryCodeStore };
  await assert.rejects(issueRecoveryCodes({ deps, input: { ...f.scope, password: 'old' } }, {}),
    { code: 'owner-recovery-store-missing', message: `Owner recovery storage is unavailable, so no recovery codes were issued. ${STORE_MISSING}` });
  assert.deepEqual(f.stored(), {});
});

test('a missing recovery-code store refuses the owner password reset before hashing or saving a new password', async () => {
  const f = await fixture();
  let hashes = 0;
  const hasher = { ...f.auth.hasher, hash: async (input: Parameters<typeof f.auth.hasher.hash>[0]) => { hashes++; return f.auth.hasher.hash(input); } };
  const deps = { ...f.deps, auth: { ...f.auth, hasher }, codes: undefined as unknown as RecoveryCodeStore };
  await assert.rejects(resetOwnerPassword({ deps, input: { ...f.scope, password: 'new' } }, {}),
    { code: 'owner-recovery-store-missing', message: `Owner recovery storage is unavailable, so the owner password was not reset. ${STORE_MISSING}` });
  assert.equal(hashes, 0);
  assert.equal((await f.auth.repos.users.findByPrincipalId(f.scope))?.passwordHash, 'hashed:old');
  assert.deepEqual(f.stored(), {});
});

test('a missing recovery-code store refuses owner recovery before redeeming a valid code', async () => {
  const f = await fixture();
  const kit = await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  const before = f.stored();
  const deps = { ...f.deps, codes: undefined as unknown as RecoveryCodeStore };
  await assert.rejects(recoverOwner({ deps, input: { ...f.scope, code: kit.codes[0]!, password: 'new' } }, {}),
    { code: 'owner-recovery-store-missing', message: `Owner recovery storage is unavailable, so the owner account was not recovered. ${STORE_MISSING}` });
  assert.deepEqual(f.stored(), before);
  assert.equal((await f.auth.repos.users.findByPrincipalId(f.scope))?.passwordHash, 'hashed:old');
});

test('a recovery-code store missing a needed method is refused like an absent one', async () => {
  const f = await fixture();
  const partial = (codes: Partial<RecoveryCodeStore>) => ({ ...f.deps, codes: codes as RecoveryCodeStore });
  await assert.rejects(issueRecoveryCodes({ deps: partial({ contains: f.deps.codes.contains, clear: f.deps.codes.clear }), input: { ...f.scope, password: 'old' } }, {}),
    { code: 'owner-recovery-store-missing', message: `Owner recovery storage is unavailable, so no recovery codes were issued. ${STORE_MISSING}` });
  let hashes = 0;
  const hasher = { ...f.auth.hasher, hash: async (input: Parameters<typeof f.auth.hasher.hash>[0]) => { hashes++; return f.auth.hasher.hash(input); } };
  await assert.rejects(resetOwnerPassword({ deps: { ...partial({ replace: f.deps.codes.replace }), auth: { ...f.auth, hasher } }, input: { ...f.scope, password: 'new' } }, {}),
    { code: 'owner-recovery-store-missing', message: `Owner recovery storage is unavailable, so the owner password was not reset. ${STORE_MISSING}` });
  assert.equal(hashes, 0);
  assert.deepEqual(f.stored(), {});
});

async function recoveryState() {
  const f = await fixture();
  const session = await createSessionForPrincipal({ deps: f.auth, input: f.scope });
  const kit = await issueRecoveryCodes({ deps: f.deps, input: { ...f.scope, password: 'old' } }, {});
  const factor = { ...f.scope, sealedSecret: 'sealed-factor', lastStep: 123 };
  await f.mfaStore.saveFactor(factor);
  return {
    ...f, factor, storedBefore: f.stored(),
    sessionKey: { workspaceId: f.scope.workspaceId, id: session.session.id },
    recoveryInput: { ...f.scope, code: kit.codes[0]!, password: 'new' },
  };
}

async function assertRecoveryState(f: Awaited<ReturnType<typeof recoveryState>>) {
  assert.equal((await f.auth.repos.users.findByPrincipalId(f.scope))?.passwordHash, 'hashed:old');
  assert.deepEqual(f.stored(), f.storedBefore);
  assert.deepEqual(await f.mfaStore.factor(f.scope), f.factor);
  const session = await f.auth.repos.sessions.findById(f.sessionKey);
  assert.ok(session);
  assert.equal(session.revokedAt, undefined);
}

test.each([
  { action: 'issue', present: ['contains', 'clear'], refused: 'no recovery codes were issued' },
  { action: 'reset', present: ['replace', 'contains'], refused: 'the owner password was not reset' },
  { action: 'recover', present: ['replace', 'clear'], refused: 'the owner account was not recovered' },
  { action: 'recover', present: ['replace', 'contains'], refused: 'the owner account was not recovered' },
] as const)('$action preserves all recovery state with missing methods (present: $present)', async ({ action, present, refused }) => {
  const f = await recoveryState();
  const operations = { issue: issueRecoveryCodes, reset: resetOwnerPassword, recover: recoverOwner };
  for (const codes of [undefined, Object.fromEntries(present.map(method => [method, f.deps.codes[method]]))]) {
    // Model runtime composition that does not satisfy the declared port.
    const deps = { ...f.deps, codes: codes as unknown as RecoveryCodeStore };
    const input = { ...f.recoveryInput, password: action === 'issue' ? 'old' : 'new' };
    await assert.rejects(operations[action]({ deps, input }, {}), error => {
      assert.ok(error instanceof IdentityValidationError);
      assert.deepEqual({
        code: 'code' in error ? error.code : undefined, message: error.message,
      }, {
        code: 'owner-recovery-store-missing',
        message: `Owner recovery storage is unavailable, so ${refused}. ${STORE_MISSING}`,
      });
      return true;
    });
    await assertRecoveryState(f);
  }
});
