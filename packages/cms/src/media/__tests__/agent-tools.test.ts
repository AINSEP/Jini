import assert from "node:assert/strict";
import { test } from "vitest";

import { mediaAgentToolCatalog } from "../agent-tools.js";
import { MEDIA_MAX_DESCRIPTION_LENGTH } from "../media-service.js";

function tool(name: string) {
  const found = mediaAgentToolCatalog.find((entry) => entry.name === name);
  assert.ok(found?.inputSchema, `${name} must be in the catalog with an input schema`);
  return { description: found.description, properties: found.inputSchema.properties as Record<string, Record<string, unknown>> };
}

/** Media descriptions for semantic search: agents can write a description and are told search reads it. */
test("media_update_metadata accepts a bounded plain-language description", () => {
  assert.deepEqual(tool("media_update_metadata").properties.description, {
    type: "string",
    maxLength: MEDIA_MAX_DESCRIPTION_LENGTH,
    description: "Plain-language description of what the media shows, used by search.",
  });
});

test("media_list_assets tells agents that search matches the description", () => {
  const list = tool("media_list_assets");
  assert.match(list.description, /\bdescription\b/);
  assert.match(String(list.properties.query?.description), /\bdescription\b/);
});

test("metadata writes publish the observed-version guard and explain description clears", () => {
  const update = tool("media_update_metadata");
  assert.deepEqual(update.properties.expectedVersion, {
    type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER,
    description: "The version returned by media_view_image or media_list_assets. If it changed, nothing is saved; inspect the current image and metadata before deciding whether to retry.",
  });
  assert.match(update.description, /expectedVersion/);
  assert.match(update.description, /empty string.*explicit clear/);
  assert.match(update.description, /human.*description/);
});
