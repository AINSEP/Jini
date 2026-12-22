import { defineTool } from "@jini-ai/core";
import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import type { TrashEntityType } from "./ports.js";

/**
 * @file The Trash domain's agent-tool catalog: `trash_list_items` and `trash_restore_item`.
 *
 * Permanent removal belongs to a separate permanent-delete contributor and requires a human
 * confirmation. Admin routes and the retention sweeper retain their own permanent-removal
 * capability. A host's purge-ban test can ensure model-supplied confirmation cannot authorize that
 * service.
 *
 * A `trash_item` tool lives at the host's own post-processing seam and delegates to each domain's
 * built handler. A generic writer here would skip those domains' permission, confirmation and
 * transactional index gates. Delegation preserves those owners; this catalog itself lists and
 * restores.
 *
 * What this catalog owns is the half no domain owns: reading the Trash, and undoing a delete from it.
 *
 * The catalog is built from reachable kinds per call. A fixed enum would conceal live registry
 * kinds from the model even when list/restore handlers support them. buildTrashAgentToolCatalog
 * receives the same live kinds the host's policy uses for permission and restoration resolution.
 */

type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: "none" | "mutates-durable-state" };

function entityTypeProperty(kinds: readonly TrashEntityType[]) {
  return {
    type: "string",
    enum: [...kinds],
    description: "Which kind of thing this is, exactly as trash_list_items reported it.",
  } as const;
}

function listInputSchema(kinds: readonly TrashEntityType[]) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      entityTypes: {
        type: "array",
        items: entityTypeProperty(kinds),
        minItems: 1,
        description: "Optional filter. Omit it to see everything the caller is allowed to see.",
      },
      limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Rows per page. Default 25." },
      cursor: {
        type: "string",
        minLength: 1,
        description: "The nextCursor from a previous call. Omit it for the first page.",
      },
    },
  } as const;
}

function restoreInputSchema(kinds: readonly TrashEntityType[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["entityType", "entityId"],
    properties: {
      entityType: entityTypeProperty(kinds),
      entityId: {
        type: "string",
        minLength: 1,
        description: "The entityId trash_list_items reported — the thing's own id, not the trash row's id.",
      },
    },
  } as const;
}

/**
 * Builds the two-tool catalog against `kinds` — every entity type the caller can currently list or
 * restore. Called fresh by `tool-registrations.ts` on each `buildTrashToolRegistrations`, with the
 * host policy's `catalogKinds()`, so the published enum always matches what the host's registry
 * actually holds that call.
 *
 * @complexity O(k) in `kinds.length` to build the two schemas.
 */
export function buildTrashAgentToolCatalog({ kinds }: { kinds: readonly TrashEntityType[] }, _optional: Record<string, never> = {}): readonly AgentToolDefinition[] {
  const [entityType] = kinds;
  return [
    defineTool({
      name: "trash_list_items",
      inputExample: { limit: 10 },
      purpose: "List recently deleted items you can restore from the Trash.",
      description: [
        "List recently deleted items you can restore from the Trash.",
        "Use when: You need to find a deleted item or see when it will be automatically removed.",
        "Don't use when: You already have the item's type and id and want to recover it. Use trash_restore_item.",
        "Arguments: Filter by the kind of item if needed. Pass nextCursor from the previous page to continue.",
        "Returns: Visible Trash rows newest first, with the original title, who deleted the item, when, and the removal date. Use entityType and entityId to restore, or trashItemId to purge.",
        "Side effects: Reads Trash records without opening or changing the deleted content.",
        "Fails when: Access is denied or the filter or cursor is invalid. The list omits expired items and items you are not allowed to restore.",
        "Use trash_purge_item or trash_empty for permanent deletion if available to you; otherwise link /admin/trash. Secrets, credentials and MCP connections have no Trash screen. Items here are removed automatically on the date shown.",
      ].join("\n"),
      sideEffects: "none",
      // The entry gate only. Each row is then filtered by the permission that would be needed to
      // restore THAT row's kind, so this never widens what a principal can see — see the policy's
      // `filterVisible` in `tool-registrations.ts`.
      authorization: { permission: "content.read" },
      inputSchema: listInputSchema(kinds),
    }),
    defineTool({
      name: "trash_restore_item",
      ...(entityType === undefined ? {} : { inputExample: { entityType, entityId: "example-trashed-item" } }),
      purpose: "Bring one item back out of the Trash.",
      description: [
        "Bring one item back out of the Trash.",
        "Use when: You want to recover a deleted item such as a page, comment, image, or menu.",
        "Don't use when: You want permanent removal. Use trash_purge_item if available, or direct the user to the Trash screen.",
        "Arguments: Pass entityType and entityId from trash_list_items. Use the item's own id.",
        "Returns: restored true on success, or restored false with the reason.",
        "Side effects: Makes the item live again. It can be moved to the Trash again.",
        "Fails when: The item is missing from Trash (not-found), changed since deletion (version-changed), its feature is unavailable (adapter-unavailable), or access is denied.",
      ].join("\n"),
      sideEffects: "mutates-durable-state",
      // Resolved per entity type at the handler; this declares the floor, and the handler checks the
      // permission that domain's own delete tool checked on the way in.
      authorization: { permission: "content.read" },
      inputSchema: restoreInputSchema(kinds),
    }),
  ];
}
