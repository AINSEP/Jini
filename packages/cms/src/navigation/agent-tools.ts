import { defineTool } from "@jini-ai/core";
import { MAX_MENU_HTML_LENGTH } from "./menu-html.js";
import type { AgentToolDefinition } from "@jini-ai/core";
/**
 * @file The Navigation (Menus) agent-tool catalog — this domain's instance of the
 * per-domain `agent-tools.ts` convention `forms/agent-tools.ts` and `packages/user-management/src/server/agent-tools.ts`
 * already use.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission each carries. Every entry maps 1:1 onto a real exported function of
 * `navigation/menu-service.ts` (plus two pure reads over `MenuRepoPort`) — this catalog never names
 * an operation the domain cannot perform.
 *
 * Deliberate absence (the point of a catalog, not an oversight):
 * - There is NO `menus_delete_menu` (nor a separate trash-only tool). `deleteMenu` is ONE function
 *   that performs BOTH steps of the deletion ladder, keyed off the menu's CURRENT status:
 *   a first call trashes (safe, unconditional), but a second call against an already-trashed menu
 *   PURGES it — a hard, irreversible delete, blocked only by a still-bound-location guard that
 *   itself can be bypassed with `force` (gated behind the separate `admin.menus.delete.force`
 *   permission). Unlike `widgets`/`media` (which expose trash and purge as two SEPARATE domain
 *   functions, letting a catalog safely wire trash alone), navigation has no decomposed trash-only
 *   entrypoint to call — the very same tool call, made twice, silently escalates from a reversible
 *   soft-delete into a permanent one. That is exactly the shape of risk `packages/user-management/src/server/agent-tools.ts`
 *   excludes `resetUserPassword` for: a single lever whose second pull does something categorically
 *   more dangerous than its first, reachable by an agent re-invoking a tool it already called once
 *   (e.g. after losing track of a prior call, or via prompt injection through ordinary operator
 *   content). Left human-UI-only.
 *
 * How it relates to the project:
 * A host's own tool-registration layer maps these entries into `ToolRegistration`s (see
 * `tool-registrations.ts`). Unlike Forms/Identity/Widgets, `menu-service.ts`'s functions perform NO
 * internal `authorize()` call of their own (confirmed: `CreateMenuDeps`/`UpdateMenuTreeDeps`/
 * `AssignLocationDeps` carry no `authorize` field) — every admin HTTP route a host builds is expected
 * to check `deps.authorize(...)` inline, before calling the service function (mirrors `media`'s
 * identical gap, see `media/agent-tools.ts`'s header). `tool-registrations.ts` therefore performs
 * that SAME inline `authorize()` call itself (the identical permission string and `entityType:
 * "menu"` the HTTP route uses) rather than relying on a domain-layer gate that does not exist for
 * this library.
 *
 * Architectural role:
 * `navigation` domain declaration. Imports only `VALID_TARGET_KINDS`-equivalent constants are not
 * exported from `menu-service.ts` as public data (the target-kind allowlist is enforced, not
 * published, there), so the target schema below is hand-authored against `types.ts`'s `NavTarget`
 * union and cross-checked by this catalog's own contract test rather than imported.
 */

import { ALLOWED_HREF_SHAPES_DESCRIPTION } from "./href.js";
import { MENU_REL_TOKENS } from "./link-rel.js";





/**
   * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
   * (a host's own tool-registration layer, which refuses to wire any tool lacking one).
   *
   * Deliberately not widened to `| undefined` (unlike most optional fields in this port) — this
   * type flows into `@jini-ai/core`'s `registration-kit.ts`'s `AgentToolDefinition`, which declares both
   * this field and `actorClassRule` below without `| undefined`. Widening only this catalog's copy
   * would make it structurally incompatible with that shared interface under
   * `exactOptionalPropertyTypes`, which is exactly what identity's own `agent-tools.ts` avoids for
   * the same reason.
   */

const MENU_ID_SCHEMA = {
  type: "string",
  description: "The menu's id, as returned by menus_list_menus, menus_get_menu, or menus_create_menu.",
} as const;

/** HTML mode (2026-10-08, `menu-html.ts`): the same two fields on create and update. */
const MENU_MODE_SCHEMA = {
  type: "string",
  enum: ["items", "html"],
  description: "What the site renders for this menu: 'items' (the item tree, the default) or 'html' (the menu's own 'html'). Switching keeps the other mode's data. Omit to leave unchanged.",
} as const;

const MENU_HTML_SCHEMA = {
  type: "string",
  maxLength: MAX_MENU_HTML_LENGTH,
  description: "The menu's own HTML for 'html' mode — any markup and classes, e.g. '<ul class=\"nav\"><li><a href=\"/\">Home</a></li></ul>'. " +
    "Rendered inside the theme element that holds the menu's marker. Needs raw-HTML permission (admins/owners). Omit to leave unchanged.",
} as const;

/**
 * A link target, published as a `oneOf` over the 4 v1 kinds `menu-service.ts`'s `validateTarget`
 * accepts (`entryRef`/`termRef`/`url`/`route`) — `dynamicQuery`/`content` are named-but-rejected
 * reserved seams and are deliberately absent from this enum so the model is never
 * invited to try them.
 */
const NAV_TARGET_SCHEMA = {
  description: "The item's link target — exactly one of the 4 supported kinds below.",
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "entryId"],
      properties: {
        kind: { const: "entryRef", description: "A link to a page or post." },
        entryId: { type: "string", description: "Target entry id (e.g. a page or post)." },
        // Declared so a read can be echoed back unchanged: these were stored on page links but absent
        // here, so every agent save dropped them (dry run 2026-10-05). The save also keeps the stored
        // value when omitted for the same item id + entryId (`carryForwardEntryHints`).
        entryType: { type: "string", description: "Content-type hint, e.g. 'page' or 'post'. Copy it unchanged from the read; omit for a new link." },
        lastKnownHref: { type: "string", description: "The entry's last known public URL, e.g. '/about'. Copy it unchanged from the read; omit for a new link." },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "termId", "taxonomy"],
      properties: {
        kind: { const: "termRef", description: "A link to a category or another named group." },
        termId: { type: "string", description: "Target taxonomy term id." },
        taxonomy: { type: "string", description: "The taxonomy the term belongs to." },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "href"],
      properties: {
        kind: { const: "url", description: "A link to a fixed address." },
        href: {
          type: "string",
          // Derived from `menu-service.ts`'s own `ALLOWED_HREF_SHAPES_DESCRIPTION` (the single
          // source of truth `isAllowedHref`'s rejection message also draws from) rather than
          // hand-copied, so this schema description cannot drift out of sync with the real check.
          description: `Accepted shapes: ${ALLOWED_HREF_SHAPES_DESCRIPTION}. Anything else — including 'javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', a protocol-relative '//...' URL, or a bare relative path with no leading '/' — is rejected.`,
        },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "route"],
      properties: {
        kind: { const: "route", description: "A link to a built-in site page." },
        route: { type: "string", description: "A named core route (e.g. 'home', 'search')." },
        params: { type: "object", description: "Optional static params passed to the route resolver." },
      },
    },
  ],
} as const;

/**
 * One node of a menu's item tree, published as a `$ref`-recursive JSON Schema (`$defs.navItem`) —
 * the tree nests via `children`, so this is the one catalog schema in this task that is genuinely
 * recursive. Enforcement of depth/count/id-uniqueness bounds happens server-side in
 * `validateAndCloneTree`, not by this published schema; the schema documents the accepted shape,
 * the domain function is still the authority.
 */
const NAV_ITEM_NODE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id", "target"],
  properties: {
    id: { type: "string", minLength: 1, description: "Stable id, minted once and preserved across edits. Required and unique within the whole tree." },
    label: { type: "string", description: "Display label. Omit to fall back to an empty string (target-title fallback is not implemented)." },
    target: NAV_TARGET_SCHEMA,
    attrs: {
      type: "object",
      description:
        "Optional presentational attributes: openInNewTab (boolean), rel (string), cssClass (string), description (string), icon (string). " +
        `rel keeps only these space-separated tokens: ${[...MENU_REL_TOKENS].join(", ")}; other tokens are dropped. ` +
        "When openInNewTab is true, noopener noreferrer is always added to rel.",
    },
    children: { type: "array", items: { $ref: "#/$defs/navItem" }, description: "Nested child items. Max nesting depth 5 (root = depth 1); max 500 total items across the whole tree." },
  },
} as const;

/** The `items` property shared by create and update — the complete tree, per node above. */
const ITEMS_TREE_SCHEMA = {
  type: "array",
  items: { $ref: "#/$defs/navItem" },
  description: "The COMPLETE item tree (whole-document replace — there is no per-item patch operation). Every node's id must be unique within the tree.",
  $defs: { navItem: NAV_ITEM_NODE_SCHEMA },
} as const;

const EXAMPLE_MENU_ITEMS = [{
  id: "example-home", label: "Home", target: { kind: "url", href: "/" },
  children: [{ id: "example-contact", label: "Contact", target: { kind: "url", href: "/contact" } }],
}];

/**
 * The Navigation domain's fixed agent-tool catalog — the 5 operations a host's admin HTTP surface
 * (`server/routes/admin/menus/*.ts`) exposes that are safe to wrap, out of its 6 total (see file
 * header for why `delete` is the one exclusion).
 *
 * Ordered read-first, matching `packages/user-management/src/server/agent-tools.ts`'s convention: a model needs a menu's id
 * before it can update or assign one, and `menus_list_menus` is how it learns one for an existing menu.
 */
const MENU_DELETE_HINT = "To delete a menu, use trash_item with entityType 'menu' (it moves to the Trash and can be restored).";

export const menusAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: "menus_list_menus",
    inputExample: {},
    purpose: "List all navigation menus on the site.",
    description: `List all navigation menus on the site.
Use when: You want to see every menu and where each one appears.
Don't use when: You have one menu id and need its details. Use menus_get_menu.
Arguments: This reads the current site. It takes no arguments.
Returns: Read menus for each id, title, items, location, status, and version.
Side effects: Reads existing menus without making any changes.
Fails when: The caller cannot read menus or the list cannot be loaded. ${MENU_DELETE_HINT}`,
    sideEffects: "none",
    authorization: { permission: "admin.menus.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {},
    },
  }),
  defineTool({
    name: "menus_get_menu",
    inputExample: { menuId: "example-menu" },
    purpose: "Read one navigation menu and its full set of links.",
    description: `Read one navigation menu and its full set of links.
Use when: You need to inspect a particular menu or get its version before editing.
Don't use when: You need to find a menu by browsing everything. Use menus_list_menus.
Arguments: Copy the menu id from menus_list_menus or menus_create_menu.
Returns: Read menu for the title, nested links, locations, and current version.
Side effects: Reads a menu without changing it.
Fails when: The menu does not exist here or you cannot read it.`,
    sideEffects: "none",
    authorization: { permission: "admin.menus.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["menuId"],
      properties: { menuId: MENU_ID_SCHEMA },
    },
  }),
  defineTool({
    name: "menus_create_menu",
    purpose: "Create a new draft navigation menu.",
    description: `Create a new draft navigation menu.
Use when: You want to build a fresh set of links before assigning it to the site.
Don't use when: You need to edit an existing menu or put one in a header or footer. Use menus_update_menu_tree or menus_assign_location.
Arguments: Choose a unique slug. You may supply initial links or the menu’s own HTML.
Returns: Read menu for the new id and version.
Side effects: Saves a draft. It appears on the site only after you assign it to a location.
Fails when: The slug is taken, the menu content is invalid, or you lack permission. ${MENU_DELETE_HINT}`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.menus.create" },
    inputExample: { title: "Example menu", slug: "example-menu", items: EXAMPLE_MENU_ITEMS },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "slug"],
      properties: {
        title: { type: "string", minLength: 1, description: "Human-readable menu name." },
        slug: { type: "string", pattern: "^[a-z0-9-]+$", description: "Stable machine handle. Lowercase letters, digits, and hyphens only." },
        items: { ...ITEMS_TREE_SCHEMA, description: "Optional initial item tree. Defaults to an empty menu if omitted." },
        mode: MENU_MODE_SCHEMA,
        html: MENU_HTML_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "menus_update_menu_tree",
    purpose: "Change an existing menu’s links or custom HTML.",
    description: `Change an existing menu’s links or custom HTML.
Use when: You need to add, remove, or reorder links, or switch a menu’s display mode.
Don't use when: You want to move the menu to a header or footer. Use menus_assign_location.
Arguments: Read the menu first and copy its version. Send the full link tree and preserve every unchanged item. For an HTML-only update, send html and omit items to keep the stored links.
Returns: Read menu for the updated content and new version.
Side effects: Saves the submitted menu changes. When you send a tree, it replaces the previous one.
Fails when: The version is stale, the slug is already taken, the input is invalid, or you lack permission. ${MENU_DELETE_HINT}`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.menus.update" },
    inputExample: { id: "example-menu", expectedVersion: 1, items: EXAMPLE_MENU_ITEMS },
    usageNotes: "Read the menu for its current ID and version, and include every item you intend to keep in the replacement tree.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "expectedVersion"],
      properties: {
        id: MENU_ID_SCHEMA,
        expectedVersion: { type: "integer", description: "The menu's current 'version', as last returned by a read or write on it — the optimistic-concurrency guard. A stale value is rejected with a conflict naming the current version." },
        title: { type: "string", description: "New title. Omit to leave unchanged." },
        slug: { type: "string", pattern: "^[a-z0-9-]+$", description: "New slug. Omit to leave unchanged. Must not collide with another menu's slug." },
        items: { ...ITEMS_TREE_SCHEMA, description: "The full replacement item tree. Omit to keep the stored tree (e.g. an HTML-only edit); send at least one of items, html or mode." },
        mode: MENU_MODE_SCHEMA,
        html: MENU_HTML_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "menus_assign_location",
    inputExample: { menuId: "example-menu", locationKey: "primary" },
    purpose: "Put a navigation menu in a location on the site.",
    description: `Put a navigation menu in a location on the site.
Use when: You want a menu to appear in the header, footer, or another theme location.
Don't use when: You need to change the links inside a menu. Use menus_update_menu_tree.
Arguments: Get the menu id from menus_list_menus and use the theme location key.
Returns: Read binding for the assignment and displacedMenu for the menu that previously occupied the location, if any.
Side effects: Binds the menu to that location. A different menu previously in that location loses the assignment.
Fails when: The menu cannot be found, the location key is missing, or you lack permission.`,
    sideEffects: "mutates-durable-state",
    authorization: { permission: "admin.menus.assign" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["menuId", "locationKey"],
      properties: {
        menuId: MENU_ID_SCHEMA,
        locationKey: { type: "string", minLength: 1, description: "A theme-registered location key (e.g. 'primary', 'footer', 'social'). An unregistered key is still accepted (assignments survive a theme switch)." },
      },
    },
  }),
];
