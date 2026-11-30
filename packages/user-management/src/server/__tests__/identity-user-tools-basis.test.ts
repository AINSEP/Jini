import { expect, it } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import { buildIdentityRegistrations } from "../agent-tool-registrations.js";
import { updateUser } from "../admin-crud-service.js";
import { renameHarness } from "./username-change.fixture.js";

// JB13: profile tools must save against the model's read, just like role and policy edits.
function context({ callerId, input }: { callerId: string; input: Record<string, unknown> }): ToolExecutionContext {
  return { executionId: "e", run: { id: "r" }, principal: { id: callerId }, input, signal: new AbortController().signal };
}

const edits = [
  { toolId: "identity_user_update_email", change: { email: "new@example.test" } },
  { toolId: "identity_user_change_username", change: { username: " RENAMED " } },
];

for (const { toolId, change } of edits) {
  it(`${toolId} refuses a missing basis before changing the profile`, async () => {
    const h = await renameHarness();
    const target = await h.user("target");
    const tool = buildIdentityRegistrations(h.tools).find(row => row.descriptor.id === toolId)!;
    await expect(tool.handler(context({ callerId: h.ownerPrincipalId, input: { principalId: target.principalId, ...change } })))
      .rejects.toThrow(`identity tool '${toolId}' needs 'expectedVersion': call identity_user_list first`);
    expect(await h.repos.users.findByPrincipalId({ workspaceId: "w", principalId: target.principalId })).toEqual(target);
    expect(h.audit).toEqual([]);
  });

  it(`${toolId} refuses a stale basis and preserves the other editor's profile`, async () => {
    const h = await renameHarness();
    const target = await h.user("target");
    const tool = buildIdentityRegistrations(h.tools).find(row => row.descriptor.id === toolId)!;
    const saved = await updateUser({ deps: h.deps, input: {
      workspaceId: "w", callerPrincipalId: h.ownerPrincipalId, principalId: target.principalId,
    } }, { email: "first@example.test", expectedVersion: target.version });
    const pending = tool.handler(context({ callerId: h.ownerPrincipalId, input: {
      principalId: target.principalId, ...change, expectedVersion: target.version,
    } }));
    await expect(pending).rejects.toBeInstanceOf(RecordVersionConflictError);
    await expect(pending).rejects.toMatchObject({ expectedVersion: target.version, currentVersion: saved.user.version });
    expect(await h.repos.users.findByPrincipalId({ workspaceId: "w", principalId: target.principalId })).toEqual(saved.user);
    expect(h.audit).toEqual([]);
  });
}

it("user create, list and profile edits return the version needed by the next editor", async () => {
  const h = await renameHarness();
  const tools = buildIdentityRegistrations(h.tools);
  const call = ({ toolId, input }: { toolId: string; input: Record<string, unknown> }) =>
    tools.find(row => row.descriptor.id === toolId)!.handler(context({ callerId: h.ownerPrincipalId, input }));
  const created = await call({ toolId: "identity_user_create", input: { username: "target", password: "test-password" } }) as {
    user: { principalId: string; version: number };
  };
  expect(created.user.version).toBe(1);
  const listed = await call({ toolId: "identity_user_list", input: {} }) as { users: typeof created.user[] };
  expect(listed.users.find(user => user.principalId === created.user.principalId)).toEqual(created.user);
  const email = await call({ toolId: "identity_user_update_email", input: {
    principalId: created.user.principalId, expectedVersion: created.user.version, email: "kept@example.test",
  } });
  expect(email).toEqual({ user: { principalId: created.user.principalId, username: "target", email: "kept@example.test", status: "active", roleIds: [], version: 2 } });
  const renamed = await call({ toolId: "identity_user_change_username", input: {
    principalId: created.user.principalId, expectedVersion: 2, username: " RENAMED ",
  } });
  expect(renamed).toEqual({ user: { principalId: created.user.principalId, username: "renamed", email: "kept@example.test", status: "active", roleIds: [], version: 3 } });
  const stored = await h.repos.users.findByPrincipalId({ workspaceId: "w", principalId: created.user.principalId });
  expect(stored).toMatchObject({ username: "renamed", email: "kept@example.test", passwordHash: "test-hash", version: 3 });
  expect(h.audit).toHaveLength(1);
});
