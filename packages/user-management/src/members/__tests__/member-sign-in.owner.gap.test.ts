import { describe, expect, it } from "vitest";
import { IdentityForbiddenError } from "../../core/errors.js";
import {
  InMemoryPolicyPermissionRepo,
  InMemoryPrincipalPolicyRepo,
  InMemoryPrincipalRepo,
  InMemoryPrincipalRoleRepo,
  InMemoryRolePolicyRepo,
} from "../../server/repo.memory.js";
import { createMember } from "../member-sign-in.js";
import { signInWithPassword } from "../password-auth.js";
import { MemberConflictError, MemberValidationError } from "../types.js";
import { fakeHash, memberAuthHarness, memberRow, T0, WS } from "./member-auth.gap-harness.js";

const password = " owner-set password ";
const email = "new@example.com";

async function authorizationRepos(permissions: readonly string[]) {
  const repos = {
    principals: new InMemoryPrincipalRepo({}),
    principalRoles: new InMemoryPrincipalRoleRepo({}),
    rolePolicies: new InMemoryRolePolicyRepo({}),
    principalPolicies: new InMemoryPrincipalPolicyRepo({}),
    policyPermissions: new InMemoryPolicyPermissionRepo({}),
  };
  const principalId = "caller";
  const policyId = "policy";
  await repos.principals.save({ id: principalId, workspaceId: WS, kind: "user", displayName: "Operator", status: "active", createdAt: T0 });
  await repos.principalPolicies.save({ id: "link", workspaceId: WS, principalId, policyId });
  for (const permission of permissions) {
    await repos.policyPermissions.save({ id: permission, workspaceId: WS, policyId, permission, resourceType: null, constraintJson: null });
  }
  return { repos, callerPrincipalId: principalId };
}

describe("owner member provisioning", () => {
  it("creates an active member with a hashed password, without mail, inbox proof or a session", async () => {
    const h = memberAuthHarness();
    const owner = await authorizationRepos(["*"]);
    const result = await createMember({ deps: h.deps, input: { workspaceId: WS, email } }, {
      name: "  New member  ",
      ownerProvisioning: { ...owner, password },
    });

    expect(result).toEqual({ member: expect.objectContaining({ workspaceId: WS, email, status: "active", name: "New member" }) });
    const { member } = result;
    expect(member).not.toHaveProperty("passwordHash");
    expect(member).not.toHaveProperty("emailVerifiedAt");
    expect(h.principalSaves).toEqual([expect.objectContaining({ id: member.id, kind: "member" })]);
    expect(await h.members.findPasswordHash({ workspaceId: WS, memberId: member.id })).toBe(fakeHash(password));
    expect(await h.sessions.listByMember({ workspaceId: WS, memberId: member.id })).toEqual([]);
    expect(h.created).toEqual([{ workspaceId: WS, memberId: member.id, creationSource: "operator", initialState: "active" }]);
    expect((await signInWithPassword({ deps: h.deps, input: { workspaceId: WS, email, password } })).member.id).toBe(member.id);
  });

  it.each([["member manager", ["member.manage"], WS], ["owner of another workspace", ["*"], "other"]] as const)(
    "denies the %s before looking up the member or touching credentials",
    async (_role, permissions, workspaceId) => {
      const h = memberAuthHarness();
      const caller = await authorizationRepos(permissions);
      const original = h.members.findByEmail;
      h.members.findByEmail = async () => { throw new Error("Do not look up a member before authorization."); };
      const attempt = createMember({ deps: h.deps, input: { workspaceId, email } }, {
        ownerProvisioning: { ...caller, password },
      });
      await expect(attempt).rejects.toBeInstanceOf(IdentityForbiddenError);
      await expect(attempt).rejects.toMatchObject({
        message: "You need permission to manage users to create a member with a password.",
        permission: "user.manage",
      });
      h.members.findByEmail = original;
      expect(h.hasherCalls).toEqual([]);
      expect(h.principalSaves).toEqual([]);
    },
  );

  it("rechecks the owner's permission after hashing and before creating a member", async () => {
    const h = memberAuthHarness();
    const owner = await authorizationRepos(["*"]);
    h.hooks.onHash = async () => {
      const caller = await owner.repos.principals.findById({ workspaceId: WS, id: owner.callerPrincipalId });
      if (!caller) throw new Error("The test owner is missing.");
      await owner.repos.principals.save({ ...caller, status: "disabled" });
    };
    await expect(createMember({ deps: h.deps, input: { workspaceId: WS, email } }, {
      ownerProvisioning: { ...owner, password },
    })).rejects.toBeInstanceOf(IdentityForbiddenError);
    expect(await h.members.findByEmail({ workspaceId: WS, email })).toBeNull();
    expect(h.principalSaves).toEqual([]);
    expect(h.created).toEqual([]);
  });

  it("refuses an existing email and leaves that member's credentials unchanged", async () => {
    const existing = memberRow({ email, status: "pending" });
    const h = memberAuthHarness({ members: [existing] });
    const owner = await authorizationRepos(["*"]);
    await expect(createMember({ deps: h.deps, input: { workspaceId: WS, email } }, {
      ownerProvisioning: { ...owner, password },
    })).rejects.toBeInstanceOf(MemberConflictError);
    expect(await h.members.findByEmail({ workspaceId: WS, email })).toEqual(existing);
    expect(await h.members.findPasswordHash({ workspaceId: WS, memberId: existing.id })).toBeNull();
    expect(h.created).toEqual([]);
  });

  it("fails without a credential transaction and does not create a member", async () => {
    const h = memberAuthHarness({ lifecycle: false });
    const owner = await authorizationRepos(["*"]);
    await expect(createMember({ deps: h.deps, input: { workspaceId: WS, email } }, {
      ownerProvisioning: { ...owner, password },
    })).rejects.toBeInstanceOf(MemberValidationError);
    expect(h.hasherCalls).toEqual([]);
    expect(h.principalSaves).toEqual([]);
  });
});
