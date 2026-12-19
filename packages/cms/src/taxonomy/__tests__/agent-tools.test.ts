import assert from "node:assert/strict";
import { test } from "vitest";
import { createTaxonomyAgentToolCatalog } from "../index.js";

const taxonomyAgentToolCatalog = createTaxonomyAgentToolCatalog({ termListToolId: "content_read.taxonomy" }).slice(0, -2);

/**
 * @file The taxonomy agent-tool catalog's published contract: which tools exist, which are reads,
 * that the destructive merge only runs behind a human confirmation, and that every input schema is
 * closed and self-consistent (a host's registration kit publishes these schemas to the model).
 */

type Schema = { type: string; additionalProperties: boolean; required: string[]; properties: Record<string, { type?: string; enum?: unknown }> };
const byName = new Map(taxonomyAgentToolCatalog.map((tool) => [tool.name, tool]));

test("the catalog publishes exactly the reads, direct mutations and confirm-gated merge", () => {
  assert.deepEqual([...byName.keys()], [
    "taxonomy_list", "taxonomy_create_taxonomy", "taxonomy_create_term", "taxonomy_rename_term",
    "taxonomy_assign_terms", "taxonomy_unassign_terms", "taxonomy_plan_merge_term", "taxonomy_execute_merge_term", "taxonomy_set_term_assignments",
  ]);
  assert.equal(byName.has("taxonomy_confirm_merge_term"), false, "an agent can never confirm a gated mutation itself");
});

test("only the list and the merge plan are side-effect free; everything else mutates durable state", () => {
  const reads = taxonomyAgentToolCatalog.filter((tool) => tool.sideEffects === "none").map((tool) => tool.name);
  assert.deepEqual(reads, ["taxonomy_list", "taxonomy_plan_merge_term"]);
  for (const tool of taxonomyAgentToolCatalog) {
    if (!reads.includes(tool.name)) assert.equal(tool.sideEffects, "mutates-durable-state", tool.name);
    assert.deepEqual(tool.authorization, { permission: "admin.taxonomy.manage" }, tool.name);
  }
});

test("the destructive merge is the only tool that requires the human's own confirmation", () => {
  const gated = taxonomyAgentToolCatalog.filter((tool) => tool.actorClassRule !== undefined);
  assert.deepEqual(gated.map((tool) => [tool.name, tool.actorClassRule]), [["taxonomy_execute_merge_term", "confirmer-must-equal-own-delegatedBy"]]);
});

test("every input schema is a closed object whose required keys are all declared properties", () => {
  for (const tool of taxonomyAgentToolCatalog) {
    const schema = tool.inputSchema as Schema;
    assert.equal(schema.type, "object", tool.name);
    assert.equal(schema.additionalProperties, false, tool.name);
    for (const key of schema.required) assert.ok(Object.hasOwn(schema.properties, key), `${tool.name}.${key}`);
    assert.ok(tool.description.length > 0, tool.name);
  }
});

test("contentType is an open string, so a Collection key reaches the write-service's own eligibility policy", () => {
  for (const name of ["taxonomy_assign_terms", "taxonomy_unassign_terms"]) {
    const contentType = (byName.get(name)!.inputSchema as Schema).properties.contentType!;
    assert.equal(contentType.type, "string");
    assert.equal(contentType.enum, undefined, name);
  }
});

test("both merge tools describe their two term ids distinctly while sharing the term-id shape", () => {
  for (const name of ["taxonomy_plan_merge_term", "taxonomy_execute_merge_term"]) {
    const { fromTermId, intoTermId } = (byName.get(name)!.inputSchema as Schema).properties as Record<string, { type: string; minLength: number; description: string }>;
    assert.deepEqual([fromTermId!.type, fromTermId!.minLength, intoTermId!.type, intoTermId!.minLength], ["string", 1, "string", 1]);
    assert.notEqual(fromTermId!.description, intoTermId!.description);
  }
});

test("the full catalog appends both reads without changing the base catalog", () => {
  const full = createTaxonomyAgentToolCatalog({ termListToolId: "content_read.taxonomy" });
  assert.deepEqual(full.slice(0, -2), taxonomyAgentToolCatalog);
  assert.deepEqual(full.slice(-2).map(tool => tool.name), ["taxonomy_get_term", "taxonomy_get_assigned_terms"]);
  assert.equal(taxonomyAgentToolCatalog.length, 9);
  const assignment = full.find(tool => tool.name === "taxonomy_assign_terms")!.inputSchema as Schema;
  const read = full.find(tool => tool.name === "taxonomy_get_assigned_terms")!.inputSchema as Schema;
  assert.deepEqual(read.properties.contentType, assignment.properties.contentType);
});

test("read descriptions preserve the host copy and inject only the term discovery ID", () => {
  const reads = createTaxonomyAgentToolCatalog({ termListToolId: "content_read.taxonomy" }).slice(-2);
  assert.equal(reads[0]!.description, `Read the details of one tag or category.
Use when: You have a term id and want to see its name, parent, or status.
Don't use when: You need all available terms. Use content_read.taxonomy.
Arguments: Get the term id from the list of terms.
Returns: Read term for the name, taxonomy id, parent id, status, and version.
Side effects: Reads one term without changing it.
Fails when: The term is missing or in the Trash, or you lack permission.`);
  assert.equal(reads[1]!.description, `Read the tags and categories attached to one item.
Use when: You want to see how a post, page, or collection entry is currently labeled.
Don't use when: You want available labels across the site. Use taxonomy_list.
Arguments: Use the item’s type and id from its content read tool.
Returns: Read terms for the assigned names, ids, URL names, and groups, sorted by group and term. An item with no labels has an empty list.
Side effects: Reads assignments without changing them.
Fails when: The content type is unknown or you lack permission to manage terms and edit the content.`);
  assert.equal(createTaxonomyAgentToolCatalog({ termListToolId: "terms_read" }).at(-2)!.description, reads[0]!.description.replace("content_read.taxonomy", "terms_read"));
});
