import assert from "node:assert/strict";
import { test } from "vitest";
import { checkToolDescription } from "@jini-ai/core";
import { readToolCatalog } from "../read-tools.js";

/** The names after `Required:` or `Optional:` on the Arguments line, sorted. */
function listed(line: string, heading: "Required" | "Optional"): string[] {
  const names = new RegExp(`${heading}: ([^.]+)\\.`).exec(line)?.[1];
  return names === undefined ? [] : names.split(", ").sort();
}

test("every read tool description passes the description standard", () => {
  assert.ok(readToolCatalog.length > 0);
  for (const tool of readToolCatalog) assert.deepEqual(checkToolDescription(tool), [], tool.name);
});

// Each description is a literal, so its Arguments line can drift from the schema built from the routes.
test("each Arguments line names exactly the inputs its schema accepts", () => {
  for (const { name, description, inputSchema } of readToolCatalog) {
    const line = /^Arguments: .*$/m.exec(description)?.[0] ?? "";
    const schema = inputSchema as { properties: Record<string, unknown>; required?: readonly string[] };
    const required = [...(schema.required ?? [])].sort();
    const optional = Object.keys(schema.properties).filter(key => !required.includes(key)).sort();
    assert.deepEqual(listed(line, "Required"), required, name);
    assert.deepEqual(listed(line, "Optional"), optional, name);
    if (required.length + optional.length === 0) assert.equal(line, "Arguments: Takes no arguments.", name);
  }
});
