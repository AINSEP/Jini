import { expect, it } from "vitest";
import { compileCommandValidator } from "../../__tests__/command-conformance.js";
import { createPostAgentToolCatalog } from "../agent-tools.js";
it("catalog preserves ordered IDs and uses the supplied authoring vocabulary and schema", () => {
  const tiptapDocSchema = { type: "object", description: "host document", properties: { type: { const: "custom-doc" } } };
  const featuredImageSchema = { type: "object", description: "host image" };
  const postIdSchema = { type: "string", pattern: "^host-id$" };
  const catalog = createPostAgentToolCatalog({ editGuidance: "HOST EDIT GUIDANCE", featuredImageSchema, postIdSchema, tiptapDocSchema, postIdExample: "host-id",
    copy: { contentPostRead: "articles.inspect", navigate: "browser.go", menuRead: "nav.read", updateMenuTree: "nav.write", fetchPublishedPage: "page.fetch", postPreview: "article.preview", trashRestoreItem: "trash.restore" } });
  expect(catalog.map(t => t.name)).toEqual(["content_post_search", "content_post_list", "content_post_get", "content_post_create", "content_post_update", "content_post_delete"]);
  expect(catalog[0]?.description).toContain("browser.go");
  expect(catalog[0]?.description).toContain("articles.inspect");
  expect(catalog[0]?.description).not.toContain("content_read.content_post");
  const update = catalog[4];
  expect(update?.description).toContain("HOST EDIT GUIDANCE");
  expect(update?.inputSchema).toMatchObject({ properties: { id: postIdSchema, bodyJson: { ...tiptapDocSchema, description: expect.stringContaining("host document") }, featuredImage: { description: expect.stringContaining("host image") }, template: { type: ["string", "null"] } } });
  expect(catalog[3]?.inputExample).toMatchObject({ title: "Example article" });
  for (const entry of [catalog[2]!, catalog[3]!, update!, catalog[5]!]) {
    const { name: id, inputSchema, inputExample } = entry;
    expect(compileCommandValidator({ id, inputSchema, inputExample: inputExample! }, { generateExample: false }).validate(inputExample)).toEqual([]);
  }
  expect(catalog[2]?.inputExample).toEqual({ id: "host-id" });
  expect(catalog[5]?.inputExample).toEqual({ id: "host-id" });
  // Approval copy comes from the effective host policy, which can vary by caller.
  expect(catalog[5]?.description).toContain("Moves one post or page to Trash with {id}.");
  expect(catalog[5]?.description).toContain("can be restored through trash.restore");
  expect(catalog[5]?.description).not.toMatch(/approval/i);
  expect(update?.inputExample).toMatchObject({ id: "host-id", expectedVersion: 1 });
});

it.each([
  { postIdExample: undefined, postIdSchema: { type: "string" }, expected: undefined },
  { postIdExample: undefined, postIdSchema: { type: "string", format: "uuid" }, expected: undefined },
  { postIdExample: "invalid-id", postIdSchema: { type: "string", format: "uuid" }, expected: undefined },
  { postIdExample: "invalid-id", postIdSchema: { type: "string", pattern: "^host-", examples: [123, "invalid-id", "host-schema"] }, expected: "host-schema" },
  { postIdExample: "host-hint", postIdSchema: { type: "string", pattern: "^host-", examples: ["host-schema"] }, expected: "host-hint" },
  { postIdExample: undefined, postIdSchema: { type: "string", examples: ["host-schema"] }, expected: "host-schema" },
])("publishes only the host-approved $expected for schema $postIdSchema", ({ postIdExample, postIdSchema, expected }) => {
  const catalog = createPostAgentToolCatalog({ editGuidance: "Edit by ID", featuredImageSchema: { description: "Asset" },
    postIdSchema, ...(postIdExample === undefined ? {} : { postIdExample }), tiptapDocSchema: { description: "Document" },
    copy: { contentPostRead: "articles.inspect", navigate: "browser.go", menuRead: "nav.read", updateMenuTree: "nav.write", fetchPublishedPage: "page.fetch", postPreview: "article.preview", trashRestoreItem: "trash.restore" } });
  const update = catalog.find(tool => tool.name === "content_post_update")!;
  if (expected === undefined) {
    expect(update.inputExample).toBeUndefined();
    return;
  }
  expect(update.inputExample).toMatchObject({ id: expected, expectedVersion: 1 });
  expect(compileCommandValidator({ id: update.name, inputSchema: update.inputSchema, inputExample: update.inputExample! }, { generateExample: false }).validate(update.inputExample)).toEqual([]);
});

it("publishes the host's title limit on create and leaves the update limit to the server", () => {
  const catalog = createPostAgentToolCatalog({ editGuidance: "Edit by ID", featuredImageSchema: { description: "Asset" }, postIdSchema: { type: "string" }, tiptapDocSchema: { description: "Document" },
    copy: { contentPostRead: "articles.inspect", navigate: "browser.go", menuRead: "nav.read", updateMenuTree: "nav.write", fetchPublishedPage: "page.fetch", postPreview: "article.preview", trashRestoreItem: "trash.restore" } }, { maxTitleLength: 80 });
  const title = (name: string) => (catalog.find(tool => tool.name === name)!.inputSchema as { properties: { title: Record<string, unknown> } }).properties.title;
  expect(title("content_post_create")).toMatchObject({ maxLength: 80 });
  expect(title("content_post_update")).not.toHaveProperty("maxLength");
});
