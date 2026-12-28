import { expect, it, vi } from "vitest";
import { createEntryFieldWritePolicy } from "../field-write-policy.js";
import type { EntryRecord } from "../types.js";

const saved: EntryRecord = {
  id: "entry", workspaceId: "site", type: "article", slug: "example", title: "Example",
  status: "draft", bodyJson: null, fieldsJson: { ext: { editorial: { review: { state: "approved", revision: 2 } } } },
  publishedAt: null, createdAt: "2026-01-01", updatedAt: "2026-01-01", version: 1,
};
const rulesByType = new Map([["article", [{ owner: "editorial", field: "review" }]]]);
const input = { current: saved, operation: "update" as const, principalId: "writer" };

it("checks the saved record when an editor changes or removes a protected field", async () => {
  const canWrite = vi.fn(async () => false);
  const policy = createEntryFieldWritePolicy({ rulesByType, canWrite });
  await expect(policy({ ...input, proposed: { ...saved, fieldsJson: { ext: { editorial: {} } } } }))
    .resolves.toMatchObject({ name: "ForbiddenError" });
  await expect(policy({ ...input, proposed: {
    ...saved, fieldsJson: { ext: { editorial: { review: { state: "draft", revision: 2 } } } },
  } })).resolves.toMatchObject({ name: "ForbiddenError" });
  expect(canWrite.mock.calls).toEqual(Array.from({ length: 2 }, () => [{
    principalId: "writer", entry: saved, rule: { owner: "editorial", field: "review" },
  }]));
});

it("allows updates to other fields when protected JSON retains the same value", async () => {
  const canWrite = vi.fn(async () => false);
  const policy = createEntryFieldWritePolicy({ rulesByType, canWrite });
  const proposed = { ...saved, title: "Updated", fieldsJson: { ext: { editorial: { review: { revision: 2, state: "approved" } } } } };
  await expect(policy({ ...input, proposed })).resolves.toBeUndefined();
  expect(canWrite).not.toHaveBeenCalled();
});
