import assert from "node:assert/strict";
import { assertVersionedWrite } from "@jini-ai/core/optimistic-concurrency";
import { test } from "vitest";
import {
  buildIdentityRegistrations, seedIdentity, NodeSessionTokens,
  InMemoryPolicyPermissionRepo, InMemoryPolicyRepo, InMemoryPrincipalPolicyRepo, InMemoryPrincipalRepo,
  InMemoryPrincipalRoleRepo, InMemoryRolePolicyRepo, InMemoryRoleRepo, InMemorySessionRepo, InMemoryUserRepo,
} from "../index.js";
import { createTransactionalInMemoryIdentityRepos } from "../repo.memory-transactions.js";

test("BUG Q-JB04-23: cancelling during password hashing leaves no user or principal", async () => {
  const workspaceId = "ws";
  const repos = createTransactionalInMemoryIdentityRepos({ repos: {
    principals: new InMemoryPrincipalRepo({}), users: new InMemoryUserRepo({ assertVersionedWrite }),
    sessions: new InMemorySessionRepo({}), roles: new InMemoryRoleRepo({ assertVersionedWrite }),
    policies: new InMemoryPolicyRepo({ assertVersionedWrite }), policyPermissions: new InMemoryPolicyPermissionRepo({}),
    rolePolicies: new InMemoryRolePolicyRepo({}), principalRoles: new InMemoryPrincipalRoleRepo({}),
    principalPolicies: new InMemoryPrincipalPolicyRepo({}),
  } });
  const clock = { nowMs: () => 0 };
  let nextId = 0;
  const idGen = { newId: () => `id-${++nextId}` };
  const hasher = { hash: async () => "fixture-hash", verify: async () => false };
  const { ownerPrincipalId } = await seedIdentity({
    deps: { repos, clock, idGen, hasher },
    input: { workspaceId, ownerUsername: "owner", ownerPassword: "fixture-owner-password" },
  });
  const originalPrincipals = await repos.principals.list({ workspaceId });
  const controller = new AbortController();
  const createUser = buildIdentityRegistrations({
    workspaceId, clock, idGen, ownerPrincipalId: Promise.resolve(ownerPrincipalId),
    transactions: repos.transactions, tokens: new NodeSessionTokens({}),
    principalRepo: repos.principals, userRepo: repos.users, sessionRepo: repos.sessions, roleRepo: repos.roles,
    policyRepo: repos.policies, policyPermissionRepo: repos.policyPermissions, rolePolicyRepo: repos.rolePolicies,
    principalRoleRepo: repos.principalRoles, principalPolicyRepo: repos.principalPolicies,
    passwordHasher: { ...hasher, hash: async () => {
      controller.abort();
      return "new-user-hash";
    } },
  }).find(tool => tool.descriptor.id === "identity_user_create")!;

  await createUser.handler({
    executionId: "exec", principal: { id: ownerPrincipalId }, run: { id: "run" },
    input: { username: "new-user", password: "fixture-user-password" }, signal: controller.signal,
  }).catch(error => { if (error !== controller.signal.reason) throw error; });

  assert.equal(controller.signal.aborted, true);
  assert.deepEqual({
    user: await repos.users.findByUsername({ workspaceId, username: "new-user" }),
    principals: await repos.principals.list({ workspaceId }),
  }, { user: null, principals: originalPrincipals });
});
