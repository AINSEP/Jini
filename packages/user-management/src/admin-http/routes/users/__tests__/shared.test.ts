import { routePolicyVerdict } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { describe, expect, it, vi } from "vitest";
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
      { status: 403, body: { error: "no", code: "FORBIDDEN", details: { permission: "user.manage", reason: "missing" } } }],
    ["grant clamp", new GrantExceedsIssuerError({ message: "clamp", offendingPermissions: ["a", "b"] }), USER_GRANT_EXCEEDS_ISSUER,
      { status: 403, body: { error: "clamp", code: "GRANT_EXCEEDS_ISSUER", details: { offendingPermissions: ["a", "b"] } } }],
    ["validation", new IdentityValidationError({ message: "bad" }), USER_VALIDATION, { status: 400, body: { error: "bad", code: "VALIDATION_ERROR" } }],
    ["not found", new IdentityNotFoundError({ message: "gone" }), USER_NOT_FOUND, { status: 404, body: { error: "gone", code: "RESOURCE_NOT_FOUND" } }],
    ["code-less not found", new IdentityNotFoundError({ message: "gone" }), USER_NOT_FOUND_CODELESS, { status: 404, body: { error: "gone" } }],
    ["owner required", new OwnerRequiredError({ message: "owner" }), USER_OWNER_REQUIRED, { status: 409, body: { error: "owner", code: "OWNER_REQUIRED" } }],
    ["username conflict", new IdentityConflictError({ message: "dup", code: "USER_IN_TRASH" }), USER_USERNAME_CONFLICT,
      { status: 409, body: { error: "dup", code: "RESOURCE_CONFLICT", details: { field: "username" } } }],
    ["own-code conflict", new IdentityConflictError({ message: "dup", code: "USER_IN_TRASH" }), USER_CONFLICT_OWN_CODE,
      { status: 409, body: { error: "dup", code: "USER_IN_TRASH", details: { field: "username" } } }],
    ["own-code conflict without a code", new IdentityConflictError({ message: "dup" }), USER_CONFLICT_OWN_CODE,
      { status: 409, body: { error: "dup", code: "RESOURCE_CONFLICT", details: { field: "username" } } }],
    ["host predicate", new HostSelfDeleteError("self"), hostRung({ matches: ({ err }) => err instanceof HostSelfDeleteError, status: 409, code: "SELF_DELETE" }),
      { status: 409, body: { error: "self", code: "SELF_DELETE" } }],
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

  it("a typed refusal keeps its own text, carries no incident id and records nothing, even with a reporter", async () => {
    const record = vi.fn(() => ({ errorId: "ERR-0123-4567-89AB-CDEF" }));
    const refusal = await refusalOf(() => rejectUserError({ err: new IdentityValidationError({ message: "built-in target" }), rungs: [USER_VALIDATION] }, { reporter: { record } }));
    expect(refusal).toEqual({ status: 400, body: { error: "built-in target", code: "VALIDATION_ERROR" } });
    expect(JSON.stringify(refusal)).not.toContain("ERR-");
    expect(record).not.toHaveBeenCalled();
  });

  it("records one host incident and returns the typed words, code and reference for a server failure", async () => {
    class Unsupported extends Error {}
    const err = new Unsupported("Trash is unavailable");
    const record = vi.fn(() => ({ errorId: "ERR-0123-4567-89AB-CDEF" }));
    const rung = hostRung({ matches: ({ err }) => err instanceof Unsupported, status: 501, code: "NOT_SUPPORTED" });
    expect(await refusalOf(() => rejectUserError({ err, rungs: [rung] }, { reporter: { record } }))).toEqual({
      status: 501, body: { error: "Trash is unavailable (NOT_SUPPORTED, error ERR-0123-4567-89AB-CDEF)", code: "NOT_SUPPORTED" },
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ error: err }));
  });

  it("answers a matched non-Error throw with its string form as the error text", async () => {
    const rung = hostRung({ matches: ({ err }) => err === "quota-exceeded", status: 503, code: "HOST_BUSY" });
    expect(await refusalOf(() => rejectUserError({ err: "quota-exceeded", rungs: [rung] }))).toEqual({ status: 503, body: { error: "quota-exceeded", code: "HOST_BUSY" } });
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

it("records one incident when the host answers the unsupported user deletion refusal", async () => {
  const reporter = { record: vi.fn(() => ({ errorId: "ERR-0123-4567-89AB-CDEF" })) };
  const err = new Error("Trash is unavailable");
  const rung = hostRung({ matches: (input) => input.err === err, status: 501, code: "NOT_SUPPORTED" });
  const refusal = await refusalOf(() => rejectUserError({ err, rungs: [rung] }, { reporter }));
  expect(refusal.status).toBe(501);
  const answer = Response.json(refusal.body, { status: refusal.status });
  expect(routePolicyVerdict({ answer, status: answer.status, error: new RouteRefusalError(refusal), reporter }))
    .toEqual({ outcome: "failed", failed: true });
  expect(reporter.record).toHaveBeenCalledTimes(1);
});
