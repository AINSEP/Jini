import assert from "node:assert/strict";
import { test } from "vitest";
import { fakeItem } from "../../admin-http/routes/trash/__tests__/helpers.js";
import { loadTrashUsernames, type TrashUserLister } from "../presentation.js";

test("loads the workspace once and keys every displayed username by principal id", async () => {
  const calls: { workspaceId: string }[] = [];
  const userRepo: TrashUserLister = { list: async (required) => {
    calls.push(required);
    assert.deepEqual(required, { workspaceId: "editorial" });
    return [
      { principalId: "principal-z", username: "alice" },
      { principalId: "principal-a", username: "zoe" },
      { principalId: "principal-m", username: "mira" },
    ];
  } };
  const names = await loadTrashUsernames({ userRepo, workspaceId: "editorial", items: [fakeItem({ workspaceId: "editorial" })] });
  assert.deepEqual([...names], [["principal-z", "alice"], ["principal-a", "zoe"], ["principal-m", "mira"]]);
  assert.equal(names.get("deleted-principal"), undefined);
  assert.deepEqual(calls, [{ workspaceId: "editorial" }]);
});

test("an empty workspace returns an empty username map", async () => {
  const calls: { workspaceId: string }[] = [];
  const names = await loadTrashUsernames({ workspaceId: "empty", items: [fakeItem({ workspaceId: "empty" })], userRepo: { list: async required => {
    calls.push(required);
    return [];
  } } });
  assert.deepEqual([...names], []);
  assert.deepEqual(calls, [{ workspaceId: "empty" }]);
});

test("propagates a user repository failure and reads fresh names on retry", async () => {
  const failure = new Error("users unavailable");
  let attempts = 0;
  const userRepo: TrashUserLister = { list: async required => {
    assert.deepEqual(required, { workspaceId: "retry" });
    if (++attempts === 1) throw failure;
    return [{ principalId: "owner", username: "renamed-owner" }];
  } };
  await assert.rejects(loadTrashUsernames({ userRepo, workspaceId: "retry", items: [fakeItem({ workspaceId: "retry" })] }), error => error === failure);
  assert.deepEqual([...await loadTrashUsernames({ userRepo, workspaceId: "retry", items: [fakeItem({ workspaceId: "retry" })] })], [["owner", "renamed-owner"]]);
  assert.equal(attempts, 2);
});
