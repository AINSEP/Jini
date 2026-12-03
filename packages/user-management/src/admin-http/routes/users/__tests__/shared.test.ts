import { describe, expect, it } from "vitest";
import {
  GrantExceedsIssuerError,
  IdentityConflictError,
  IdentityForbiddenError,
  IdentityNotFoundError,
  IdentityValidationError,
  OwnerRequiredError,
} from "../../../../core/errors.js";
import {
  adminUserForPrincipal, hostRung, principalIdParam, rejectUserError, USER_CONFLICT_OWN_CODE, USER_FORBIDDEN, USER_GRANT_EXCEEDS_ISSUER, USER_NOT_FOUND,
  USER_NOT_FOUND_CODELESS, USER_OWNER_REQUIRED, USER_USERNAME_CONFLICT, USER_VALIDATION, userActorId,
} from "../shared.js";
import { HostSelfDeleteError, refusalOf, seededIdentity, WORKSPACE_ID } from "./helpers.js";

describe("users route shared rungs", () => {
  const cases: Array<[string, unknown, Parameters<typeof rejectUserError>[0]["rungs"][number], { status: number; body: unknown }]> = [
    ["forbidden", new IdentityForbiddenError({ message: "no", permission: "user.manage", reason: "missing" }), USER_FORBIDDEN,
      { status: 403, body: { error: "You do not have permission to make this access change. (error ERR-0000-0000-0000-0000)", code: "FORBIDDEN", details: { permission: "user.manage", reason: "missing" } } }],
    ["grant clamp", new GrantExceedsIssuerError({ message: "clamp", offendingPermissions: ["a", "b"] }), USER_GRANT_EXCEEDS_ISSUER,
      { status: 403, body: { error: "Remove permissions that your own account cannot grant. (error ERR-0000-0000-0000-0000)", code: "GRANT_EXCEEDS_ISSUER", details: { offendingPermissions: ["a", "b"] } } }],
    ["validation", new IdentityValidationError({ message: "bad" }), USER_VALIDATION, { status: 400, body: { error: "Check the account or permission settings and try again. (error ERR-0000-0000-0000-0000)", code: "VALIDATION_ERROR" } }],
    ["not found", new IdentityNotFoundError({ message: "gone" }), USER_NOT_FOUND, { status: 404, body: { error: "This account or access record could not be found. Refresh the list. (error ERR-0000-0000-0000-0000)", code: "RESOURCE_NOT_FOUND" } }],
    ["code-less not found", new IdentityNotFoundError({ message: "gone" }), USER_NOT_FOUND_CODELESS, { status: 404, body: { error: "This account or access record could not be found. Refresh the list. (error ERR-0000-0000-0000-0000)" } }],
    ["owner required", new OwnerRequiredError({ message: "owner" }), USER_OWNER_REQUIRED, { status: 409, body: { error: "An owner must make this account change. (error ERR-0000-0000-0000-0000)", code: "OWNER_REQUIRED" } }],
    ["username conflict", new IdentityConflictError({ message: "dup", code: "USER_IN_TRASH" }), USER_USERNAME_CONFLICT,
      { status: 409, body: { error: "This account or access record conflicts with an existing one. Check the existing records. (error ERR-0000-0000-0000-0000)", code: "RESOURCE_CONFLICT", details: { field: "username" } } }],
    ["own-code conflict", new IdentityConflictError({ message: "dup", code: "USER_IN_TRASH" }), USER_CONFLICT_OWN_CODE,
      { status: 409, body: { error: "Restore the account from Trash before making this change. (error ERR-0000-0000-0000-0000)", code: "USER_IN_TRASH", details: { field: "username" } } }],
    ["own-code conflict without a code", new IdentityConflictError({ message: "dup" }), USER_CONFLICT_OWN_CODE,
      { status: 409, body: { error: "This account or access record conflicts with an existing one. Check the existing records. (error ERR-0000-0000-0000-0000)", code: "RESOURCE_CONFLICT", details: { field: "username" } } }],
    ["host predicate", new HostSelfDeleteError("self"), hostRung({ matches: ({ err }) => err instanceof HostSelfDeleteError, status: 409, code: "SELF_DELETE" }),
      { status: 409, body: { error: "You cannot make this change to your own account here. (error ERR-0000-0000-0000-0000)", code: "SELF_DELETE" } }],
  ];
  for (const [name, err, rung, expected] of cases) {
    it(`maps ${name} to its exact flat body, key order included`, async () => {
      const refusal = await refusalOf(() => rejectUserError({ err, rungs: [rung] }));
      expect(refusal).toEqual(expected);
      expect(JSON.stringify(refusal.body)).toBe(JSON.stringify(expected.body));
    });
  }

  it("uses the first matching rung and rethrows an unmapped error unchanged", async () => {
    const err = new IdentityValidationError({ message: "bad" });
    expect((await refusalOf(() => rejectUserError({ err, rungs: [USER_NOT_FOUND, USER_VALIDATION, hostRung({ matches: () => true, status: 500 })] }))).status).toBe(400);
    const unmapped = new Error("db down");
    expect(() => rejectUserError({ err: unmapped, rungs: [USER_FORBIDDEN] })).toThrow(unmapped);
  });

  it("answers a matched non-Error throw with fixed copy", async () => {
    const rung = hostRung({ matches: ({ err }) => err === "quota-exceeded", status: 503, code: "HOST_BUSY" });
    expect(await refusalOf(() => rejectUserError({ err: "quota-exceeded", rungs: [rung] }))).toEqual({ status: 503, body: { error: "Could not update access. Check the current records before trying again. (error ERR-0000-0000-0000-0000)", code: "HOST_BUSY" } });
  });

  it("adminUserForPrincipal answers the paired user with grants and refuses a principal without a users row", async () => {
    const { repos, ownerId } = await seededIdentity();
    const owner = (await repos.principals.findById({ workspaceId: WORKSPACE_ID, id: ownerId }))!;
    expect(await adminUserForPrincipal({ repos, workspaceId: WORKSPACE_ID, principal: owner })).toMatchObject({ principalId: ownerId, username: "admin" });
    const ghost = { ...owner, id: "ghost-1" };
    const refusal = adminUserForPrincipal({ repos, workspaceId: WORKSPACE_ID, principal: ghost });
    await expect(refusal).rejects.toBeInstanceOf(IdentityNotFoundError);
    await expect(refusal).rejects.toThrow("user 'ghost-1' was not found");
  });

  it("reads the actor id and the principal id param, failing closed without a principal", () => {
    expect(userActorId({ context: { id: "p1" } })).toBe("p1");
    expect(() => userActorId({ context: undefined })).toThrow(/no authenticated principal/);
    expect(principalIdParam({ principalId: "p1" })).toBe("p1");
    expect(principalIdParam({})).toBe("");
  });
});
