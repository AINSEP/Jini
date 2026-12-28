import { expect, it, vi } from "vitest";
import { createEntryRelationPolicy } from "../relation-policy.js";
import type { EntryRecord } from "../types.js";

const article: EntryRecord = {
  id: "article", workspaceId: "site", type: "article", slug: "article", title: "Article",
  status: "draft", bodyJson: null, fieldsJson: { ext: { content: { author: "author" } } },
  publishedAt: null, createdAt: "2026-01-01", updatedAt: "2026-01-01", version: 1,
};
const author = { ...article, id: "author", type: "person" };
const rulesByType = new Map([["article", [{ owner: "content", field: "author", targetType: "person" }]]]);
const input = { current: null, proposed: article, operation: "create" as const, principalId: "editor" };

it("checks new relations in the entry's workspace and applies the caller's access policy", async () => {
  const findById = vi.fn(async () => author);
  const canReference = vi.fn(async () => true);
  const policy = createEntryRelationPolicy({ rulesByType, repo: { findById }, canReference });
  await expect(policy(input)).resolves.toBeUndefined();
  expect(findById).toHaveBeenCalledExactlyOnceWith({ workspaceId: "site", id: "author" });
  expect(canReference).toHaveBeenCalledExactlyOnceWith({ principalId: "editor", target: author });
});

it.each([
  { ...author, workspaceId: "other" },
  { ...author, type: "organization" },
  { ...author, deletedAt: "2026-01-01" },
  null,
])("returns the same refusal for an unavailable target (%j)", async (target) => {
  const canReference = vi.fn(async () => true);
  const policy = createEntryRelationPolicy({ rulesByType, repo: { findById: async () => target }, canReference });
  await expect(policy(input)).resolves.toMatchObject({
    fieldErrors: [{ field: "author", reason: "The related entry is unavailable." }],
  });
  expect(canReference).not.toHaveBeenCalled();
});

it("uses the same refusal when access to an existing relation target is denied", async () => {
  const canReference = vi.fn(async () => false);
  const policy = createEntryRelationPolicy({ rulesByType, repo: { findById: async () => author }, canReference });
  await expect(policy(input)).resolves.toMatchObject({
    fieldErrors: [{ field: "author", reason: "The related entry is unavailable." }],
  });
  expect(canReference).toHaveBeenCalledExactlyOnceWith({ principalId: "editor", target: author });
});

it("leaves unchanged legacy relations alone when editing other fields", async () => {
  const findById = vi.fn(async () => null);
  const canReference = vi.fn(async () => false);
  const policy = createEntryRelationPolicy({ rulesByType, repo: { findById }, canReference });
  await expect(policy({
    ...input, operation: "update", current: article, proposed: { ...article, title: "Revised" },
  })).resolves.toBeUndefined();
  expect(findById).not.toHaveBeenCalled();
  expect(canReference).not.toHaveBeenCalled();
});
