import { arg, defineTool, type AgentToolDefinition } from "@jini-ai/core";

const ADMIN_TAXONOMY_MANAGE = "admin.taxonomy.manage";
const MUTATES_DURABLE_STATE = "mutates-durable-state";

/**
 * @file The Taxonomy agent-tool catalog — this domain's instance of the per-domain
 * `agent-tools.ts` convention `packages/cms/src/content-types/agent-tools.ts`,
 * `features/database/agent-tools.ts`, and every other domain catalog already use.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes. Every
 * WRITE entry maps 1:1 onto a real exported function of `packages/cms/src/taxonomy/write-service.ts`
 * (`createTaxonomy`, `createTerm`, `renameTerm`, `assignTerms`); the one read maps onto
 * `packages/cms/src/taxonomy/list.ts`'s `listTaxonomiesWithTerms`.
 *
 * `mergeTerm` (`merge-term.ts`) — read carefully, treated with the same scrutiny Database's
 * `migrate-forward` and Recovery's `restore` ceremonies got:
 * Merge is destructive and can silently lose pre-merge `entry_terms` assignment history for content
 * already assigned to both terms (`merge-term.ts`'s own file header: "Destructive term
 * merge" failure mode). That is why it alone, of every taxonomy mutation, gets a plan/confirm/
 * execute ceremony through `core/gated-mutations` rather than an ordinary authorize-then-write.
 * Reading `core/gated-mutations/gateway.ts` directly settles what is and is not safe to hand an
 * agent:
 * - `plan` "Never invokes `hooks.executeMutation` — a plan is read-only by construction
 * " (`gateway.ts`'s own doc comment). It authorizes `admin.taxonomy.manage`, recomputes
 * the live overlap-loss disclosure, and returns a plan. Persists nothing. Safe to wire as a
 * READ, mirroring `features/database/agent-tools.ts`'s identical `database_plan_migrate_forward`
 * precedent (same file's own comment: "the step that actually redeems a plan into a mutation
 * (confirm) can never be reached by an agent principal at all").
 * - `confirm` structurally refuses an agent: `gateway.ts`'s own body — "if (principalKind ===
 * 'agent') throw new ForbiddenError('agent principals may not confirm a gated mutation',...)"
 * — before any permission check even runs. No `taxonomy_confirm_merge_term`-equivalent tool
 * exists in this catalog.
 * - `taxonomy_execute_merge_term` (2026-09-24) asks the human in chat before it runs: the host
 * wires it with the kit's `humanConfirmedHandler`, which shows a confirm dialog and only on the
 * human's own click confirms as that human (`kind='user'`) and executes as the agent acting for
 * them — the `confirmer-must-equal-own-delegatedBy` rule. The model never sees or supplies a
 * token. A merge deletes the source term's assignments with no Trash or undo, so it is gated.
 *
 * Naming: `taxonomy_*`, matching this package's own name — distinct from `features/content-types`'
 * `collections_*` prefix (a different pairing) and from `features/entries`' own
 * `collections_entry_*` prefix.
 *
 * How it relates to the project:
 * `features/taxonomy/tool-registrations.ts` maps these entries into `@jini-ai/core`
 * `ToolRegistration`s.
 *
 * Architectural role:
 * `features/taxonomy` domain declaration. As of A2 (taxonomy plan) it imports nothing from its own
 * `write-service.ts` — `contentType` is published as an open string (see `CONTENT_TYPE_SCHEMA`
 * below), since Collections entries widened the set of legal values past the fixed `post`/`page`
 * allow-list this file used to mirror as an `enum`.
 * See docs/decisions/DR-005-ordered-taxonomy-validation.md.
 */

// A2 (taxonomy plan) — no longer imported: `CONTENT_TYPE_SCHEMA` used to build its `enum` from
// this set, which would reject a Collection key (any `contentType` other than `post`/`page`) at
// the agent's own input-schema validation, before the write-service's `contentTypeTaxonomyPolicy`
// ever gets a chance to decide eligibility. See `CONTENT_TYPE_SCHEMA`'s doc comment below.





/**
   * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
   * (`@jini-ai/core`'s `registration-kit.ts`'s `buildDomainRegistrations`, which refuses to wire any
   * tool lacking one).
   */

const TAXONOMY_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "A taxonomy id, as returned by taxonomy_create_taxonomy or taxonomy_list.",
} as const;

const TERM_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "A term id, as returned by taxonomy_create_term or taxonomy_list.",
} as const;

/** A2 (taxonomy plan) — an open string, not a fixed post/page `enum`. `post`
 * and `page` are always eligible; a Collection key (e.g. `'recipes'`) is eligible when that
 * Collection's own content-type policy allows it — a call the write-service's
 * `contentTypeTaxonomyPolicy` makes, not this schema. An `enum` here would reject a valid
 * Collection key before the request ever reached that check. */
const CONTENT_TYPE_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "'post', 'page', or a Collection key (entries of that Collection).",
} as const;

function assignmentInputSchema({ contentIdDescription, termIdsDescription }: { contentIdDescription: string; termIdsDescription: string }) {
  return {
    type: "object", additionalProperties: false, required: ["contentType", "contentId", "termIds"],
    properties: {
      contentType: CONTENT_TYPE_SCHEMA,
      contentId: { type: "string", minLength: 1, description: contentIdDescription },
      termIds: arg.array({ description: termIdsDescription, items: arg.string({ description: "One existing tag or category id." }) }),
    },
  };
}

function mergeInputSchema({ fromDescription, intoDescription }: { fromDescription: string; intoDescription: string }) {
  return {
    type: "object", additionalProperties: false, required: ["fromTermId", "intoTermId"],
    properties: {
      fromTermId: { ...TERM_ID_SCHEMA, description: fromDescription },
      intoTermId: { ...TERM_ID_SCHEMA, description: intoDescription },
    },
  };
}

export const termAssignmentActions = ["assign", "unassign"] as const;
const TERM_ASSIGNMENT_TOOL = "taxonomy_set_term_assignments";
export const termAssignmentCoverage = {
  taxonomy_assign_terms: { tool: TERM_ASSIGNMENT_TOOL, args: { action: "assign" } },
  taxonomy_unassign_terms: { tool: TERM_ASSIGNMENT_TOOL, args: { action: "unassign" } },
} as const;

/** The base catalog includes the merge planner and the separate confirmation-gated executor. */
export const taxonomyAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: "taxonomy_list",
    inputExample: {},
    purpose: "List the site’s groups of tags and categories and all their terms.",
    description: `List the site’s groups of tags and categories and all their terms.
Use when: You want to see which labels exist and how they are organized.
Don't use when: You need the labels applied to one piece of content. Use taxonomy_get_assigned_terms.
Arguments: This lists the current site’s taxonomy. It takes no arguments.
Returns: Read items for each taxonomy and its terms, including their ids.
Side effects: Reads the groups and terms without changing assignments.
Fails when: You lack permission to read taxonomy data or it cannot be loaded.`,
    sideEffects: "none",
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: { type: "object", additionalProperties: false, required: [], properties: {} },
  }),
  defineTool({
    name: "taxonomy_create_taxonomy",
    inputExample: {"name": "Topics", "hierarchical": true},
    purpose: "Create a new group for categories or tags.",
    description: `Create a new group for categories or tags.
Use when: Content needs a new way to be organized, such as nested topics or a flat list of tags.
Don't use when: You want to add a label to an existing group. Use taxonomy_create_term.
Arguments: Choose whether the group allows terms nested under parents.
Returns: Read taxonomy for the new group’s id and settings.
Side effects: Creates a group. It adds no terms or assignments.
Fails when: The group name or options are invalid, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "hierarchical"],
      properties: {
        name: { type: "string", minLength: 1, description: "Human-readable taxonomy name, e.g. 'Category' or 'Tag'." },
        hierarchical: { type: "boolean", description: "true = category-shaped (terms may nest under a parent); false = tag-shaped (flat, no parentId allowed)." },
      },
    },
  }),
  defineTool({
    name: "taxonomy_create_term",
    inputExample: {"taxonomyId": "example-taxonomy", "name": "News"},
    purpose: "Add a new tag or category to an existing group.",
    description: `Add a new tag or category to an existing group.
Use when: You need a new label such as News or a subcategory under an existing label.
Don't use when: You want to use a label that already exists. Use taxonomy_set_term_assignments.
Arguments: Get the group id from taxonomy_list. A parent must belong to the same group, and the group must allow nesting.
Returns: Read term for the new label’s id, name, and parent.
Side effects: Saves a term without applying it to content.
Fails when: The group or parent is missing, nesting is disallowed, the name is invalid, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["taxonomyId", "name"],
      properties: {
        taxonomyId: TAXONOMY_ID_SCHEMA,
        name: { type: "string", minLength: 1, description: "The term's name." },
        parentId: { type: "string", description: "An existing term id in the SAME taxonomy to nest this term under. Omit for a top-level term (required to be omitted for a non-hierarchical taxonomy)." },
      },
    },
  }),
  defineTool({
    name: "taxonomy_rename_term",
    inputExample: {"termId": "example-term", "newName": "Announcements"},
    purpose: "Change the displayed name of an existing tag or category.",
    description: `Change the displayed name of an existing tag or category.
Use when: You need to fix a typo or relabel a term already in use.
Don't use when: You need to combine two terms. Use taxonomy_plan_merge_term first.
Arguments: Get the term id from taxonomy_list or taxonomy_get_term.
Returns: Read term for the new name and saved details.
Side effects: Changes the name while keeping the id, group, parent, and assignments.
Fails when: The term is missing, the name is invalid, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["termId", "newName"],
      properties: { termId: TERM_ID_SCHEMA,
        slug: { type: "string", pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", description: "Optional unique web address within this taxonomy. Omit to keep the current slug." },
        newName: { type: "string", minLength: 1, description: "The term's new name." } },
    },
  }),
  defineTool({
    name: "taxonomy_assign_terms",
    inputExample: {"contentType": "post", "contentId": "example-post", "termIds": ["example-term"]},
    purpose: "Add existing tags or categories to one item.",
    description: `Add existing tags or categories to one item.
Use when: You want to label a post, page, or eligible collection entry with existing terms.
Don't use when: You want to remove labels. Use taxonomy_unassign_terms.
Arguments: Get term ids from taxonomy_list and the item id from its content read tool.
Returns: Read assignedTermIds for the terms requested and applied.
Side effects: Adds assignments while keeping existing labels. Repeating the same assignment makes no extra copy.
Fails when: Any term or content id is invalid, the taxonomy cannot be applied to this content, or you lack permission. The entire list is checked before any write.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: assignmentInputSchema({
      contentIdDescription: "The id of the content row to assign terms to.",
      termIdsDescription: "Term ids to assign. May be empty (a no-op).",
    }),
  }),
  defineTool({
    name: "taxonomy_unassign_terms",
    inputExample: {"contentType": "post", "contentId": "example-post", "termIds": ["example-term"]},
    purpose: "Remove existing tags or categories from one item.",
    description: `Remove existing tags or categories from one item.
Use when: You want to take labels off a post, page, or collection entry while preserving the labels themselves.
Don't use when: You want to add labels. Use taxonomy_assign_terms.
Arguments: Get the item id and the term ids from taxonomy_get_assigned_terms.
Returns: Read unassignedTermIds for removals and notAssignedTermIds for terms already absent.
Side effects: Removes assignments without deleting the terms. Repeating a removal has no additional effect.
Fails when: Any term or content id is invalid, its taxonomy cannot be used for this content, or you lack permission. The entire list is checked before any write.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: assignmentInputSchema({
      contentIdDescription: "The id of the content row to unassign terms from.",
      termIdsDescription: "Term ids to unassign. May be empty (a no-op).",
    }),
  }),
  defineTool({
    name: "taxonomy_plan_merge_term",
    inputExample: {"fromTermId": "example-old-term", "intoTermId": "example-term"},
    purpose: "Preview the impact of combining two tags or categories.",
    description: `Preview the impact of combining two tags or categories.
Use when: You want to review affected assignments before combining two labels.
Don't use when: You are ready to request the approved merge. Use taxonomy_execute_merge_term.
Arguments: Provide the source term and the term that would receive its assignments. Get both ids from taxonomy_list.
Returns: Read details for how many items already have both tags and would lose a duplicate assignment. The result includes planId and planHash.
Side effects: Computes the plan without changing terms or assignments.
Fails when: The source and destination are the same, the ids are invalid, or you lack permission.`,
    sideEffects: "none",
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: mergeInputSchema({
      fromDescription: "The term that would be merged away (deprecated) and re-pointed from.",
      intoDescription: "The term that would receive every re-pointed assignment.",
    }),
  }),
  defineTool({
    // Asks the human first — see this file's header.
    name: "taxonomy_execute_merge_term",
    inputExample: {"fromTermId": "example-old-term", "intoTermId": "example-term"},
    purpose: "Combine one tag or category into another after human confirmation.",
    description: `Combine one tag or category into another after human confirmation.
Use when: You reviewed the merge plan and want to move all affected content to the surviving term.
Don't use when: You only want to see the impact. Use taxonomy_plan_merge_term.
Arguments: Provide the same source and destination ids you reviewed in the plan.
Returns: Read merged and mergedCount for the outcome and number of moved assignments. A declined request reports cancellation.
Side effects: Moves assignments to the destination, removes duplicates, and retires the source term. This cannot be undone.
Fails when: The terms are invalid, the plan cannot be confirmed, or the user declines the confirmation.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: mergeInputSchema({
      fromDescription: "The term to merge away. It is deprecated after the merge.",
      intoDescription: "The term that receives every assignment.",
    }),
    actorClassRule: "confirmer-must-equal-own-delegatedBy",
  }),
  defineTool({
    name: TERM_ASSIGNMENT_TOOL,
    purpose: "Add or remove tags and categories on one piece of content.",
    description: `Add or remove tags and categories on one piece of content.
Use when: You want to organize a post, page, or collection entry using existing labels.
Don't use when: You need a label that does not exist yet. Use taxonomy_create_term.
Arguments: Get the item type and id from its content read tool. Get available term ids from taxonomy_list and assigned ids from taxonomy_get_assigned_terms.
Returns: Read assignedTermIds after adding labels, or unassignedTermIds and notAssignedTermIds after taking them off.
Side effects: Changes the supplied assignments only. It leaves the labels and the content itself intact.
Fails when: A term or target is missing, a taxonomy cannot be used on that content, or you lack permission. The whole list is checked before changing assignments.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_TAXONOMY_MANAGE },
    inputSchema: arg.object({ description: "An item and the labels to add or remove.", properties: {
      ...assignmentInputSchema({ contentIdDescription: "The id of the content item.", termIdsDescription: "The labels to add or remove. An empty list leaves assignments unchanged." }).properties,
      action: arg.enum({ values: termAssignmentActions, description: "assign adds the specified labels. unassign removes them without deleting the labels." }),
    } }),
    inputExample: { contentType: "post", contentId: "example-post", termIds: ["example-term"], action: "assign" },
    metadata: {
      title: "Change tags and categories",
      approval: { class: "edit", confirmation: "direct" },
      actionVariants: { inputKey: "action", values: termAssignmentActions },
      search: {
        aliases: Object.keys(termAssignmentCoverage),
        keywords: "add remove assign unassign tags categories labels terms categorize content post page collection",
        queries: [
          "Add the News category to this post.",
          "Remove the sale tag from this page.",
          "Change which labels are attached to this collection record.",
        ],
      },
    },
  }),
];

export function createTaxonomyAgentToolCatalog({ termListToolId }: { termListToolId: string }, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [...taxonomyAgentToolCatalog, defineTool({
    name: "taxonomy_get_term",
    inputExample: {"termId": "example-term"},
    purpose: "Read the details of one tag or category.",
    description: `Read the details of one tag or category.
Use when: You have a term id and want to see its name, parent, or status.
Don't use when: You need all available terms. Use ${termListToolId}.
Arguments: Get the term id from the list of terms.
Returns: Read term for the name, taxonomy id, parent id, status, and version.
Side effects: Reads one term without changing it.
Fails when: The term is missing or in the Trash, or you lack permission.`,
    sideEffects: "none", authorization: { permission: "admin.taxonomy.manage" },
    inputSchema: { type: "object", additionalProperties: false, required: ["termId"], properties: { termId: TERM_ID_SCHEMA } },
  }), defineTool({
    name: "taxonomy_get_assigned_terms",
    inputExample: {"contentType": "post", "contentId": "example-post"},
    purpose: "Read the tags and categories attached to one item.",
    description: `Read the tags and categories attached to one item.
Use when: You want to see how a post, page, or collection entry is currently labeled.
Don't use when: You want available labels across the site. Use taxonomy_list.
Arguments: Use the item’s type and id from its content read tool.
Returns: Read terms for the assigned names, ids, URL names, and groups, sorted by group and term. An item with no labels has an empty list.
Side effects: Reads assignments without changing them.
Fails when: The content type is unknown or you lack permission to manage terms and edit the content.`,
    sideEffects: "none",
    authorization: { permission: "admin.taxonomy.manage" },
    inputSchema: { type: "object", additionalProperties: false, required: ["contentType", "contentId"], properties: {
      contentType: CONTENT_TYPE_SCHEMA,
      contentId: arg.string({ description: "The id of the item whose tags and categories you want to read." }, { minLength: 1 }),
    } },
  })];
}
