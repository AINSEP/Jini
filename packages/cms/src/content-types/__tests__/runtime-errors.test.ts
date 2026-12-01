import { expect, test } from "vitest";
import { ContentTypeAlreadyExistsError, InvalidFieldKindError } from "../errors.js";
import { resolveFieldIndexTransition } from "../index-provisioning.js";

test("invalid index kinds retain useful error text without specification suffixes", () => {
  const kinds = "text|integer|real|boolean|datetime|relation";
  expect(() => resolveFieldIndexTransition({ before: undefined, after: { kind: "json", queryable: true } }))
    .toThrow(new InvalidFieldKindError({ message: `storage-only kind 'json' reached index provisioning; only (${kinds}) may be queryable` }));
});

test("duplicate tombstone errors retain their guidance without spec IDs", () => {
  expect(new ContentTypeAlreadyExistsError({ key: "article", tombstoned: true }).message)
    .toBe("content type 'article' was permanently deleted; its key can't be reused");
});
