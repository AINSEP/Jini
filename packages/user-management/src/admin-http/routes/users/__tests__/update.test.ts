import { describe, expect, it } from "vitest";
import { updateUser } from "../../../../server/admin-crud-service.js";
import { userUpdateRoute } from "../update.js";
import { addUser, raw, refusalOf, seededIdentity, signal, trashIndex, WORKSPACE_ID, HostInTrashError } from "./helpers.js";

async function updateDeps() {
  const { services, ownerId } = await seededIdentity();
  const alice = await addUser({ services, ownerId, username: "alice" });
  const trash = trashIndex();
  return { deps: { workspaceId: WORKSPACE_ID, updateUser, identityServices: () => services, isInTrash: trash.isInTrash, isUserInTrashError: ({ err }: { err: unknown }) => err instanceof HostInTrashError }, services, ownerId, alice, trash };
}
const input = (principalId: string, overrides: Partial<{ email: string | undefined; username: string | undefined; usernameIsInvalid: boolean; expectedVersion: unknown }> = {}) =>
  ({ principalId, email: undefined, username: undefined, usernameIsInvalid: false, ...overrides });

describe("userUpdateRoute", () => {
  it("keeps the method, path and default success status", () => {
    expect(userUpdateRoute.method).toBe("patch");
    expect(userUpdateRoute.path).toBe("/api/admin/v1/workspaces/:workspaceId/users/:principalId");
    expect(userUpdateRoute.successStatus).toBeUndefined();
    expect(userUpdateRoute.maxBodyBytes).toBeUndefined();
  });

  it("parses the PATCH fields, leaving omitted ones undefined, and flags a non-string username", () => {
    expect(userUpdateRoute.parse(raw({ principalId: "p1" }, { email: 7, username: "bo" }))).toEqual({ ok: true, value: input("p1", { email: "7", username: "bo" }) });
    expect(userUpdateRoute.parse(raw({}, undefined))).toEqual({ ok: true, value: input("") });
    // `raw` defaults an undefined body to {}, so a JSON null body is what reaches the route's own `?? {}`.
    expect(userUpdateRoute.parse(raw({ principalId: "p2" }, null))).toEqual({ ok: true, value: input("p2") });
    for (const username of [5, null, {}]) {
      expect(userUpdateRoute.parse(raw({ principalId: "p1" }, { username }))).toEqual({ ok: true, value: input("p1", { usernameIsInvalid: true }) });
    }
  });

  it("refuses a non-string username with the host's 400 body", async () => {
    const { deps, ownerId, alice } = await updateDeps();
    expect(await refusalOf(() => userUpdateRoute.handle({ input: input(alice, { usernameIsInvalid: true }), deps, context: { id: ownerId } }))).toEqual({
      status: 400, body: { error: "username must be a string", code: "VALIDATION_ERROR" },
    });
  });

  it("refuses a trashed target with 409 USER_IN_TRASH before validating the body", async () => {
    const { deps, ownerId, alice, trash } = await updateDeps();
    trash.trashed.add(alice);
    expect(await refusalOf(() => userUpdateRoute.handle({ input: input(alice, { usernameIsInvalid: true }), deps, context: { id: ownerId } }))).toEqual({
      status: 409, body: { error: "this user is in the Trash; restore them first", code: "USER_IN_TRASH" },
    });
  });

  it("updates the email, keeps it when omitted, and answers the full admin user", async () => {
    const { deps, ownerId, alice } = await updateDeps();
    const changed = await userUpdateRoute.handle({ input: input(alice, { email: "new@example.test" }), deps, context: { id: ownerId } }, { signal });
    expect(changed.ok && changed.value.user).toMatchObject({ principalId: alice, email: "new@example.test", roleIds: [], policyIds: [] });
    const kept = await userUpdateRoute.handle({ input: input(alice), deps, context: { id: ownerId } });
    expect(kept.ok && kept.value.user.email).toBe("new@example.test");
  });

  it("carries the client's basis unparsed and refuses a malformed one 400 before any write", async () => {
    expect(userUpdateRoute.parse(raw({ principalId: "p1" }, { expectedVersion: "3" }))).toEqual({ ok: true, value: input("p1", { expectedVersion: "3" }) });
    const { deps, services, ownerId, alice } = await updateDeps();
    expect(await refusalOf(() => userUpdateRoute.handle({ input: input(alice, { email: "x@example.test", expectedVersion: "3" }), deps, context: { id: ownerId } })))
      .toEqual({ status: 400, body: { error: "'expectedVersion' must be a non-negative integer when present", code: "VALIDATION_ERROR" } });
    expect((await services.repos.users.findByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: alice }))?.email).not.toBe("x@example.test");
  });

  it("answers the second profile editor from the same version 409 VERSION_CONFLICT and keeps the first save", async () => {
    const { deps, services, ownerId, alice } = await updateDeps();
    const opened = (await services.repos.users.findByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: alice }))!;
    const first = await userUpdateRoute.handle({ input: input(alice, { email: "first@example.test", expectedVersion: opened.version }), deps, context: { id: ownerId } });
    expect(first.ok && first.value.user).toMatchObject({ email: "first@example.test", version: opened.version + 1 });
    expect(await refusalOf(() => userUpdateRoute.handle({ input: input(alice, { email: "second@example.test", expectedVersion: opened.version }), deps, context: { id: ownerId } })))
      .toMatchObject({ status: 409, body: { code: "VERSION_CONFLICT" } });
    expect((await services.repos.users.findByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: alice }))?.email).toBe("first@example.test");
  });

  it("maps a missing target to 404 and an unauthorized caller to 403", async () => {
    const { deps, services, ownerId, alice } = await updateDeps();
    const missing = await refusalOf(() => userUpdateRoute.handle({ input: input("nobody", { email: "x@example.test" }), deps, context: { id: ownerId } }));
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    const bob = await addUser({ services, ownerId, username: "bob" });
    const forbidden = await refusalOf(() => userUpdateRoute.handle({ input: input(alice, { email: "x@example.test" }), deps, context: { id: bob } }));
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toMatchObject({ code: "FORBIDDEN" });
  });

  it("answers 404 naming the principal when it is gone by the time the response is assembled", async () => {
    const { deps, services, alice } = await updateDeps();
    const aliceUser = (await services.repos.users.findByPrincipalId({ workspaceId: WORKSPACE_ID, principalId: alice }))!;
    const seen: unknown[] = [];
    // The injected update succeeds for an id whose principal row no longer exists (deleted concurrently).
    const vanishing: typeof deps.updateUser = async (required, optional) => { seen.push([required.input, optional]); return { user: aliceUser }; };
    const refusal = await refusalOf(() => userUpdateRoute.handle({ input: input("ghost-3", { email: "g@example.test" }), deps: { ...deps, updateUser: vanishing }, context: { id: alice } }));
    expect(seen).toEqual([[{ workspaceId: WORKSPACE_ID, callerPrincipalId: alice, principalId: "ghost-3" }, { email: "g@example.test", username: undefined, expectedVersion: undefined }]]);
    expect(refusal).toEqual({ status: 404, body: { error: "This account or access record could not be found. Refresh the list. (error ERR-0000-0000-0000-0000)", code: "RESOURCE_NOT_FOUND" } });
  });

  it("rethrows an unmapped failure and fails closed without a principal", async () => {
    const { deps, alice } = await updateDeps();
    await expect(userUpdateRoute.handle({ input: input(alice), deps: { ...deps, isInTrash: async () => { throw new Error("trash down"); } }, context: { id: "x" } })).rejects.toThrow("trash down");
    await expect(userUpdateRoute.handle({ input: input(alice), deps, context: undefined })).rejects.toThrow(/no authenticated principal/);
  });

  it("maps the host's own in-Trash error (thrown by its Trash index) to 409 USER_IN_TRASH with its message", async () => {
    const { deps, ownerId, alice } = await updateDeps();
    const throwing = { ...deps, isInTrash: async () => { throw new HostInTrashError("trashed"); } };
    expect(await refusalOf(() => userUpdateRoute.handle({ input: input(alice), deps: throwing, context: { id: ownerId } }))).toEqual({
      status: 409, body: { error: "Restore the account from Trash before making this change. (error ERR-0000-0000-0000-0000)", code: "USER_IN_TRASH" },
    });
  });
});
