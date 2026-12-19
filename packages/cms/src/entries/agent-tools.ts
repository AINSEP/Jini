import { arg, defineTool, type AgentToolDefinition } from "@jini-ai/core";
/**
 * @file The Entries agent-tool catalog — this domain's instance of the per-domain `agent-tools.ts`
 * convention `packages/cms/src/content-types/agent-tools.ts`, `packages/core/src/settings/agent-tools.ts`, and every
 * other domain catalog already use.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes. Every
 * entry maps 1:1 onto a real exported function of `packages/cms/src/entries/write-service.ts` (`createEntry`,
 * `updateEntry`, `publishEntry`, `unpublishEntry`) or the injected entry list port —
 * this catalog never names an operation the domain cannot perform.
 *
 * Naming and scope — a real discrepancy from this dispatch's own brief, disclosed rather than
 * silently reconciled: the brief framed this domain as "backing the Pages, Posts, and Collections
 * admin sections", but reading the actual admin routes shows that is only true for Collections.
 * `server/routes/admin/entries/{create,update,lifecycle,list}.ts` (`/api/admin/v1/entries`, gated by
 * `admin.collections.manage`/`admin.collections.read`) are the ONLY routes backed by THIS package's
 * `write-service.ts`/`list.ts` — exactly what this catalog wraps. Pages and Posts
 * (`server/routes/admin/pages/*`, `server/routes/admin/posts/*`) are, in this codebase's CURRENT
 * state, backed by a wholly separate legacy `features/post` module (`createPost`/`updatePost`/
 * `getAdminPostById`/`listAdminPages`, its own `post` table, routed through `core/commands`'s
 * `executeCommand` gateway, gated by `content.write`/`content.read` — a different permission
 * namespace entirely). `features/entries` has no relationship to that module at all: no shared
 * table, no shared write chokepoint, no shared permission. So this catalog's tools name their
 * resource `collections_entry_*` (pairing with `packages/cms/src/content-types/agent-tools.ts`'s own
 * `collections_content_type_*` prefix — the two packages are "one cohesive domain" per
 * the host app's `src/server/inbound/admin-http/routes/content-types/deps.ts`'s own file header), not `entry_*`/`page_*`/`post_*` —
 * a name that could be misread as covering Pages/Posts. Wiring Pages/Posts agent tools would mean
 * wrapping `features/post`, a different backend this dispatch was not asked to touch and has not
 * inspected for the same safety discipline this catalog applies here.
 *
 * Deliberate absences (the point of a catalog, not an oversight):
 * - There is no delete/purge tool: `write-service.ts` exposes no delete function at all (confirmed
 * by reading the whole file) — there is nothing to wrap or exclude on that front.
 * - `collections_entry_update`'s schema omits `bodyJson` even though `updateEntry` itself accepts an
 * optional `bodyJson` (used internally by `widgets/embed-service.ts`'s own guardrailed
 * mutation path). The generic Collections admin route (`entries/update.ts`) never forwards
 * `body.bodyJson` at all — only `title`/`fieldsJson`/`expectedVersion` — so exposing it here would
 * invent capability beyond what the human admin UI's own Collections editor exposes. Omitting it
 * from the input is enough: `updateEntry` leaves `bodyJson` unchanged whenever the field is
 * `undefined`, so this exclusion changes nothing about what a call can still do.
 * - `collections_entry_list`'s schema omits `status`/`orderBy`/`limit` even though
 * `EntryListPort.listByWorkspace` supports all three (added for `widgets/resolvers/recent-entries.ts`'s
 * own bounded-query need) — the host app's `src/server/inbound/admin-http/routes/entries/list.ts` only ever forwards `type` from
 * its query string, so the other three are not part of what the Collections admin list screen
 * itself can do; adding them here would again exceed the human surface this catalog mirrors.
 *
 * What IS included, and why it is safe: all four write-service functions are `admin.collections.*`
 * self-enforcing (each opens with its own `deps.authorize` call before any other side effect —
 * confirmed by reading `write-service.ts` directly), and `publishEntry`/`unpublishEntry` are ordinary,
 * fully reversible status flips with a full revision trail (`entryRepo.appendRevision`) — publishing
 * and unpublishing are each other's own undo.
 *
 * How it relates to the project:
 * `features/entries/tool-registrations.ts` maps these entries into `@jini-ai/core` `ToolRegistration`s.
 *
 * Architectural role:
 * `features/entries` domain declaration. No dependencies.
 * See docs/decisions/DR-002-content-lifecycle-and-cleanup.md.
 *
 *
   * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
   * (`@jini-ai/core`'s `registration-kit.ts`'s `buildDomainRegistrations`, which refuses to wire any
   * tool lacking one).
   */

const ENTRY_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The entry's id, as returned by collections_entry_create or collections_entry_list.",
} as const;

const EXPECTED_VERSION_SCHEMA = {
  type: "integer",
  description:
    "The entry's current 'version', for optimistic concurrency. Read it first (collections_entry_list, or the previous write's own response) — a stale value is rejected with a version conflict naming the current version.",
} as const;

const FIELDS_JSON_SCHEMA = {
  type: "object",
  description:
    "The entry's field-extension bag, wrapped as { ext: { site: {...} } } envelope. Must conform to the owning content type's CURRENT field schema — an unrecognized key, a wrong-kind value, or a missing required field is rejected with every failing field named, before anything is written.",
} as const;

const ENTRY_VISIBILITY_TOOL = "collection_entry_set_visibility";
export const entryVisibilityActions = ["publish", "unpublish"] as const;
export const entryVisibilityCoverage = {
  collections_entry_publish: { tool: ENTRY_VISIBILITY_TOOL, args: { action: "publish" } },
  collections_entry_unpublish: { tool: ENTRY_VISIBILITY_TOOL, args: { action: "unpublish" } },
} as const;

/** The Entries domain's fixed agent-tool catalog: the Collections authoring surface's 4 writes
 * (create/update/publish/unpublish) plus its 1 read (list) — see this file's header for the
 * Pages/Posts naming disclosure and the 3 deliberate scope exclusions. */
export const entriesAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: "collections_entry_list",
    inputExample: { type: "books" },
    purpose: "List the saved records in one or all collections.",
    description: `List the saved records in one or all collections.
Use when: You want to browse a collection or get an entry id and version before editing.
Don't use when: You want to see the collection types or the fields they accept. Use collections_content_type_list.
Arguments: The type is the collection’s key. Omit it to include every collection. This list has no date, status, or size filter.
Returns: Read items for each entry’s id, status, fields, body, and version.
Side effects: Reads saved records without making changes.
Fails when: You lack permission to read collection records or the list cannot be loaded.`,
    sideEffects: "none",
    authorization: { permission: "admin.collections.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        type: { type: "string", description: "Narrow the list to one content type's entries (its 'key'). Omit to list every type." },
      },
    },
  }),
  defineTool({
    name: "collections_entry_create",
    inputExample: { type: "books", slug: "the-secret-garden", title: "The Secret Garden", fieldsJson: { author: "Frances Hodgson Burnett" } },
    purpose: "Create a draft record in an existing collection.",
    description: `Create a draft record in an existing collection.
Use when: You have a new product, event, testimonial, or other item to add.
Don't use when: You first need to define a collection or change its fields. Use collections_content_type_define or collections_content_type_update_fields.
Arguments: Get the key and current field rules from collections_content_type_list. Choose a URL name that is unique in that collection.
Returns: Read entry for the new id and version. Use collections_entry_publish when it is ready to go live.
Side effects: Saves a new draft. The draft stays off the public site until published.
Fails when: The collection is missing or retired, the URL name is taken, a required field is missing, or you lack permission.`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.collections.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["type", "slug", "title"],
      properties: {
        type: { type: "string", minLength: 1, description: "The owning content type's key. Must be an ACTIVE content type already registered in this workspace." },
        slug: { type: "string", minLength: 1, description: "URL-safe slug, unique per (type). A second entry with the same (type, slug) is rejected as a conflict." },
        title: arg.string({ description: "The name displayed for this item." }, { minLength: 1 }),
        fieldsJson: { ...FIELDS_JSON_SCHEMA, description: `${FIELDS_JSON_SCHEMA.description} Omit for an empty { ext: { site: {} } } envelope.` },
        bodyJson: { description: "Optional rich-text body document (TipTap JSON). Not schema-validated." },
      },
    },
  }),
  defineTool({
    name: "collections_entry_update",
    inputExample: { id: "example-book", expectedVersion: 1, title: "The Secret Garden" },
    purpose: "Change the title or fields of an existing collection record.",
    description: `Change the title or fields of an existing collection record.
Use when: You need to correct or replace values on a saved item.
Don't use when: You want to create an item or change whether it is public. Use collections_entry_create, collections_entry_publish, or collections_entry_unpublish.
Arguments: Get the current id and version from collections_entry_list. If you supply fieldsJson, include the complete set of values you want to keep.
Returns: Read entry for the saved values and current version.
Side effects: Updates the title or the submitted field values without changing the rich-text body or publishing status.
Fails when: The entry is missing, its collection is marked for deletion, the values are invalid, the version is stale, or you lack permission. A retired collection still allows edits.`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.collections.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "expectedVersion"],
      properties: {
        id: ENTRY_ID_SCHEMA,
        expectedVersion: EXPECTED_VERSION_SCHEMA,
        title: { type: "string", minLength: 1, description: "New title. Omit to leave the current title unchanged." },
        fieldsJson: { ...FIELDS_JSON_SCHEMA, description: `COMPLETE replacement field-extension bag. ${FIELDS_JSON_SCHEMA.description} Omit to leave fields unchanged.` },
      },
    },
  }),
  defineTool({
    name: "collections_entry_publish",
    inputExample: { id: "example-book", expectedVersion: 1 },
    purpose: "Make a saved collection record public.",
    description: `Make a saved collection record public.
Use when: A product listing, testimonial, event, or another collection item is ready to go live.
Don't use when: You need to edit the saved fields first. Use collections_entry_update.
Arguments: Get the item’s id and version from collections_entry_list.
Returns: Read entry for the published status, publish time, and new version.
Side effects: Makes the record public and sets its publish time to now. It can later be unpublished.
Fails when: The entry is missing, its collection is marked for deletion, the version is stale, or you lack permission.`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.collections.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "expectedVersion"],
      properties: { id: ENTRY_ID_SCHEMA, expectedVersion: EXPECTED_VERSION_SCHEMA },
    },
  }),
  defineTool({
    name: "collections_entry_unpublish",
    inputExample: { id: "example-book", expectedVersion: 1 },
    purpose: "Take a collection record offline without deleting it.",
    description: `Take a collection record offline without deleting it.
Use when: You want to hide a public product, event, testimonial, or other item and keep its data.
Don't use when: You want to edit the item while it remains available. Use collections_entry_update.
Arguments: Get the item’s id and version from collections_entry_list.
Returns: Read entry for its unpublished status and new version.
Side effects: Removes the item from public view. It keeps the original publish time and can be published again.
Fails when: The entry is missing, its collection is marked for deletion, the version is stale, or you lack permission.`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.collections.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "expectedVersion"],
      properties: { id: ENTRY_ID_SCHEMA, expectedVersion: EXPECTED_VERSION_SCHEMA },
    },
  }),
  defineTool({
    name: ENTRY_VISIBILITY_TOOL,
    purpose: "Publish or unpublish a saved collection record.",
    description: `Publish or unpublish a saved collection record.
Use when: You want a product, event, testimonial, or another collection item to go live or come offline.
Don't use when: You need to change the item’s values. Use collections_entry_update.
Arguments: Read the item’s id and version from collections_entry_list.
Returns: Read entry for the new status, publish time, and version.
Side effects: Publish makes the item public and sets its publish time to now. Unpublish takes it offline and preserves that time.
Fails when: The entry is missing, its collection is marked for deletion, the version is stale, or you lack permission.`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.collections.manage" },
    inputSchema: arg.object({ description: "A collection item and its new public visibility.", properties: {
      id: ENTRY_ID_SCHEMA,
      expectedVersion: EXPECTED_VERSION_SCHEMA,
      action: arg.enum({ values: entryVisibilityActions, description: "publish makes the item public now. unpublish takes it offline and keeps its data." }),
    } }),
    inputExample: { id: "example-book", expectedVersion: 1, action: "publish" },
    metadata: {
      title: "Set collection item visibility",
      actionVariants: { inputKey: "action", values: entryVisibilityActions },
      approval: { class: "edit", confirmation: "direct" },
      search: {
        aliases: Object.keys(entryVisibilityCoverage),
        keywords: "publish unpublish collection entry item product listing public live hide offline visibility release",
        queries: [
          "Publish this collection item on the site.",
          "Take this collection record offline without deleting it.",
          "Change whether this product listing is visible to visitors.",
        ],
      },
    },
  }),
];
