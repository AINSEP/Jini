import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import { arg } from "@jini-ai/core/tool-arguments";
import { defineTool } from "@jini-ai/core/tool-description";
import { hostReadRef } from "@jini-ai/core/host-read-vocabulary";
/**
 * @file The Widgets agent-tool catalog — this domain's instance of the per-domain `agent-tools.ts`
 * convention the other domain catalogs follow.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission each carries. Every entry maps 1:1 onto a real exported function of
 * `write-service.ts`, `region-area-service.ts`, or `embed-service.ts` (plus two pure reads over
 * `read-service.ts` and `widgetBindingRepo`) — this catalog never names an operation the domain
 * cannot perform.
 *
 * Precedent: a host can also ship its OWN bespoke "AI tool surface" as HTTP routes (place / create /
 * remove / diagnose), a DIFFERENT delivery mechanism than this catalog's tool-registration path.
 * That surface's reasoning — every call maps 1:1 to the SAME domain functions the human admin
 * routes use, gated by the SAME `widgets.*` permission check — is exactly this catalog's discipline
 * too, just delivered through the registration mechanism. Notably, that surface deliberately ships
 * NO delete/purge tool at all; this catalog's own exclusion below independently arrives at the same
 * boundary.
 *
 * Deliberate absences (the point of a catalog, not an oversight):
 * - There is NO `widgets_purge_instance`. A permanent delete exists only as the Trash screen's purge
 *   (a human action); the old `purgeWidgetInstance` rung was retired with the generic Trash.
 * - There is NO widget-type "delete"/"unregister" tool. `registry.ts`'s `WIDGET_TYPE_REGISTRATIONS`
 *   is core-declared, static data with no admin HTTP surface at all — wrapping it would invent
 *   capability beyond what the human admin UI exposes.
 *
 * What IS included, and why it is safe: `widgets_trash_instance` (`trashWidgetInstance`) is
 * UNCONDITIONAL and non-destructive to data (a status flip only, exactly what a human gets from one
 * click on the admin "trash" button — no additional agent-reachable capability). Region placement
 * and embed mutations (`widgets_set_region_placements`, `widgets_insert_embed`, `widgets_remove_embed`,
 * `widgets_reorder_embeds`) all route through the SAME existence/liveness/recursion/count
 * guardrails a human editor's calls do — nothing here bypasses them.
 *
 * How it relates to the rest of the package:
 * `tool-registrations.ts` maps these entries into `@jini-ai/core` `ToolRegistration`s. Every
 * mutating entry's underlying function calls `requireWidgetPermission` as its own first line (the
 * SAME check applies whether the caller is a human route or an AI tool route), so the host's
 * `ToolPolicy.authorize` stays a pass-through exactly as it does for the other domains ("one
 * evaluator"). The two read tools (`widgets_get_region`/`widgets_list_regions`, which a host may
 * publish as one combined read card) have no such service-layer wrapper to delegate to — the human
 * region routes gate inline instead — so the registration layer performs that same inline
 * `widgets.read` check itself for those two, mirroring the HTTP route exactly.
 *
 * Architectural role:
 * `widgets` domain declaration. Imports only `WIDGET_TYPE_REGISTRATIONS` from its own registry, so
 * the published `widgetType` enum cannot drift from what the domain actually accepts.
 */

import { WIDGET_TYPE_REGISTRATIONS } from "./registry.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state";
const PLACE_WIDGET_PERMISSION = "widgets.place";

type AgentToolSideEffect = "none" | "mutates-durable-state" | "mints-token";

/**
 * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
 * (`buildDomainRegistrations` in `@jini-ai/core` refuses to wire any tool lacking one).
 */
type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

const WIDGET_TYPE_KEYS = Object.values(WIDGET_TYPE_REGISTRATIONS).map((registration) => registration.typeKey);

const WIDGET_INSTANCE_ID_SCHEMA = {
  type: "string",
  description: `The widget instance's entry id, as returned by widgets_create_instance or ${hostReadRef({ entity: "widget_instance" })}.`,
} as const;

const HOST_ENTRY_ID_SCHEMA = {
  type: "string",
  description:
    "The id of the host whose rich-text body holds the embed: a post or page (as returned by content_post_create or " +
    `${hostReadRef({ entity: "content_post" })}) or a custom content entry.` +
    " Use that host's own 'version' as baseVersion. An " +
    "HTML-format page is not a valid host — embed widgets there with a data-embed-config marker via " +
    "pages_write_region instead.",
} as const;

const BASE_VERSION_SCHEMA = {
  type: "integer",
  description: "The entry's current 'version', as last returned by a read or write on it — the optimistic-concurrency guard. A stale value is rejected with a conflict naming the current version.",
} as const;

const REGION_KEY_SCHEMA = {
  type: "string",
  minLength: 1,
  description: `A theme-declared widget region key (e.g. 'header', 'footer', 'sidebar'), or the id of an existing widget area. Call ${hostReadRef({ entity: "widget_region" })} to see which are currently bound.`,
} as const;

/** One placement in a region's ordered list, as published to the model. */
const PLACEMENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["widgetEntryId", "enabled"],
  properties: {
    placementId: {
      type: "string",
      description: `Stable id for this placement slot. Omit when adding a NEW placement — one is minted automatically. Supply an EXISTING placementId (from ${hostReadRef({ entity: "widget_region" })}) to keep editing the same slot rather than creating a new one.`,
    },
    widgetEntryId: WIDGET_INSTANCE_ID_SCHEMA,
    content: { type: "object", description: "Optional per-placement Media config overlay: slug items or raw HTML; omitted display settings inherit saved config." },
    enabled: { type: "boolean", description: "Whether this placement renders. A disabled placement stays in the list but is skipped at render time." },
  },
} as const;

/**
 * The Widgets domain's fixed agent-tool catalog — 12 operations across widget-instance CRUD, region
 * placement, and inline embeds, out of the 13 the admin HTTP surface exposes (see file header for
 * why `purge` is the one exclusion).
 *
 * Ordered read-first, matching the other domain catalogs' convention: a model needs a
 * `widgetInstanceId` before it can update, trash, place, or embed one, and the host's widget-instance read
 * (or `widgets_create_instance`'s own result) is how it learns one.
 */
export const widgetsAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: "widgets_list_instances",
    inputExample: {},
    purpose: "List saved widgets in the site’s library.",
    description: `List saved widgets in the site’s library.
Use when: You want to see available widgets, filter by type, or include inactive items.
Don't use when: You want the placements for one widget. Use widgets_get_instance.
Arguments: The tool lists active widgets by default. Set includeInactive to include the Trash and purged entries.
Returns: Read instances for each widget’s id, title, type, settings, status, and version.
Side effects: Reads the widget library without changing it.
Fails when: The widget type filter is invalid or you lack permission to read widgets.`,
    sideEffects: "none",
    authorization: { permission: "widgets.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        widgetType: { type: "string", enum: WIDGET_TYPE_KEYS, description: "Narrow the list to one widget type. Omit to list every type." },
        includeInactive: { type: "boolean", description: "Include trash/purged instances too. Defaults to false (active-only)." },
      },
    },
  }),
  defineTool({
    name: "widgets_get_instance",
    inputExample: {"widgetInstanceId": "example-widget"},
    purpose: "Read a saved widget and see where it is used.",
    description: `Read a saved widget and see where it is used.
Use when: You know the widget id and want its settings or every place that uses it.
Don't use when: You want every widget in a header, footer, or sidebar. Use widgets_get_region.
Arguments: Get the widget id from widgets_list_instances or widgets_create_instance.
Returns: Read instance for the current settings and version, and whereUsed for region placements and embeds.
Side effects: Reads the widget and its links without changing them.
Fails when: The widget cannot be found or you lack permission.`,
    sideEffects: "none",
    authorization: { permission: "widgets.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["widgetInstanceId"],
      properties: { widgetInstanceId: WIDGET_INSTANCE_ID_SCHEMA },
    },
  }),
  defineTool({
    name: "widgets_list_regions",
    inputExample: {},
    purpose: "List the widget areas currently bound to the site.",
    description: `List the widget areas currently bound to the site.
Use when: You want to see which headers, footers, sidebars, or other regions can show placed widgets.
Don't use when: You need the exact widgets inside a single area. Use widgets_get_region.
Arguments: This reads the current theme’s active bindings. It takes no arguments.
Returns: Read regions for each area key, area id, and count of placements.
Side effects: Reads active bindings and leaves placements as they were.
Fails when: The bindings cannot be loaded or you lack permission.`,
    sideEffects: "none",
    authorization: { permission: "widgets.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {},
    },
  }),
  defineTool({
    name: "widgets_get_region",
    inputExample: {"regionKey": "sidebar"},
    purpose: "Read one widget area’s placements in order.",
    description: `Read one widget area’s placements in order.
Use when: You want to inspect a sidebar, check broken widgets, or get the version before changing placements.
Don't use when: You want to find all the places a particular widget appears. Use widgets_get_instance.
Arguments: Get the area key or area id from widgets_list_regions.
Returns: Read area.version for the next write, and placements for slot ids, widget titles and types, and broken links.
Side effects: Reads the widget area without changing it.
Fails when: The area is missing or its placements are unavailable to you.`,
    sideEffects: "none",
    authorization: { permission: "widgets.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["regionKey"],
      properties: { regionKey: REGION_KEY_SCHEMA },
    },
  }),
  defineTool({
    name: "widgets_create_instance",
    inputExample: {"widgetType": "media", "title": "Photo gallery", "config": {"mode": "media", "items": [{"slug": "example-photo"}], "layout": "grid", "columns": 2}},
    purpose: "Create a reusable widget in the site’s library.",
    description: `Create a reusable widget in the site’s library.
Use when: You need a new gallery, media block, or another supported widget.
Don't use when: You want to place an existing widget. Use widgets_set_region_placements or widgets_insert_embed.
Arguments: Use the settings for the selected widget type. Media widgets refer to assets by their media-library URL names.
Returns: Read instance for the new id and version.
Side effects: Saves the widget in the library. It appears on the site only once placed or embedded.
Fails when: The widget type or settings are invalid or you lack permission to create widgets.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "widgets.create" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["widgetType", "title", "config"],
      properties: {
        widgetType: { type: "string", enum: WIDGET_TYPE_KEYS, description: "One of the registered widget types. An unregistered type is rejected." },
        title: { type: "string", minLength: 1, description: "Human-readable instance title, shown in the admin library." },
        config: { type: "object", description: "Media config: {mode:media,items:[{slug,alt?,caption?}],layout:single|grid|carousel|masonry,columns:1..6,aspectRatio:16/9,htmlAttributes?} or {mode:html,html}. Use media library slugs only; Raw HTML supports {{media:slug}} and data-media-slug. At most 50 items; HTML at most 65536 characters. Placement content overrides saved config. Legacy Gallery images/mediaId still read. Other types: their config shape depends on widgetType — see that type's own registered schema; a rejection names every failing field." },
        slug: { type: "string", description: "Optional stable slug. Auto-derived from title if omitted." },
      },
    },
  }),
  defineTool({
    name: "widgets_update_instance",
    inputExample: {"widgetInstanceId": "example-widget", "baseVersion": 1, "config": {"mode": "media", "items": [{"slug": "example-photo"}], "layout": "grid", "columns": 2}},
    purpose: "Replace the settings of an existing widget.",
    description: `Replace the settings of an existing widget.
Use when: You want to change what a saved widget displays, such as a gallery’s images or layout.
Don't use when: You want to reorder where widgets appear in a region. Use widgets_set_region_placements.
Arguments: Read the widget id, version, and settings with widgets_get_instance. Submit the full settings you want to keep.
Returns: Read instance for the saved settings and new version.
Side effects: Updates this widget wherever it is used and keeps its type.
Fails when: The widget is missing, its settings are invalid, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "widgets.update" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["widgetInstanceId", "baseVersion", "config"],
      properties: {
        widgetInstanceId: WIDGET_INSTANCE_ID_SCHEMA,
        baseVersion: BASE_VERSION_SCHEMA,
        config: { type: "object", description: "The COMPLETE replacement config bag. Media: {mode:media,items:[{slug,alt?,caption?}],layout:single|grid|carousel|masonry,columns:1..6,aspectRatio?,htmlAttributes?} or {mode:html,html} with {{media:slug}} / data-media-slug. Maximum 50 items or 65536 HTML characters; empty items allowed. Raw HTML is sanitized by the page-body policy. Legacy Gallery images/mediaId still read." },
      },
    },
  }),
  defineTool({
    name: "widgets_trash_instance",
    inputExample: {"widgetInstanceId": "example-widget"},
    purpose: "Move a saved widget to the Trash.",
    description: `Move a saved widget to the Trash.
Use when: You want to remove the widget itself from active use and keep it recoverable for 60 days.
Don't use when: You only want to remove one copy from a post or page. Use widgets_remove_embed.
Arguments: Look up its id and where it is used with widgets_get_instance before asking to remove it.
Returns: Read trashed, cancelled, widgetInstanceId, and version for the outcome.
Side effects: Moves the widget to the Trash even when referenced. Places that still point to it render a placeholder.
Fails when: The widget is missing or the removal is not allowed. A declined request is cancelled.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "widgets.delete" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["widgetInstanceId"],
      properties: { widgetInstanceId: WIDGET_INSTANCE_ID_SCHEMA },
    },
  }),
  defineTool({
    name: "widgets_bind_region",
    inputExample: {"regionKey": "sidebar"},
    purpose: "Set up an empty widget area for a theme location.",
    description: `Set up an empty widget area for a theme location.
Use when: You have an available theme location such as a sidebar and want a region you can fill.
Don't use when: You want to place widgets in a region that already exists. Use widgets_set_region_placements.
Arguments: Use a theme region key. Choose a registered key for the location where the theme should show widgets.
Returns: Read area for the id, key, and version of the new or existing area.
Side effects: Creates an empty binding if needed. An existing binding and its placements stay unchanged.
Fails when: The key is invalid or you lack permission to place widgets.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: PLACE_WIDGET_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["regionKey"],
      properties: { regionKey: REGION_KEY_SCHEMA },
    },
  }),
  defineTool({
    name: "widgets_set_region_placements",
    inputExample: {"regionKey": "sidebar", "baseVersion": 1, "placements": [{"widgetEntryId": "example-widget", "enabled": true}]},
    purpose: "Replace the ordered widget list in a site area.",
    description: `Replace the ordered widget list in a site area.
Use when: You want to add, remove, or reorder widgets in a header, footer, or sidebar.
Don't use when: You want to change widgets embedded in a post body. Use the inline embed tools.
Arguments: Read ${hostReadRef({ entity: "widget_region" })} first for the version and placement ids. Include every placement you intend to keep.
Returns: Read area for the updated key and version.
Side effects: Replaces the complete region list in one write.
Fails when: A widget is inactive or missing, the list is invalid, the region version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: PLACE_WIDGET_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["regionKey", "baseVersion", "placements"],
      properties: {
        regionKey: REGION_KEY_SCHEMA,
        baseVersion: BASE_VERSION_SCHEMA,
        placements: { type: "array", items: PLACEMENT_SCHEMA, description: "The COMPLETE ordered replacement placement list for this region." },
      },
    },
  }),
  defineTool({
    name: "widgets_insert_embed",
    inputExample: {"hostEntryId": "example-post", "baseVersion": 1, "widgetEntryId": "example-widget"},
    purpose: "Append a saved widget to a post or page body.",
    description: `Append a saved widget to a post or page body.
Use when: You want a widget to appear inside a rich-text post, page, or custom entry.
Don't use when: You want to fill a theme widget area or an HTML-format page. Use widgets_set_region_placements for an area or pages_write_region for HTML.
Arguments: Read the host entry for its id and version, and pick an existing widget from widgets_list_instances.
Returns: Read placementId for the new slot and entryVersion for the host’s new version.
Side effects: Adds one embed at the end of the rich-text body.
Fails when: The host or widget is missing or trashed, the host cannot hold embeds, it would exceed the embed limit, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: PLACE_WIDGET_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["hostEntryId", "baseVersion", "widgetEntryId"],
      properties: {
        hostEntryId: HOST_ENTRY_ID_SCHEMA,
        baseVersion: BASE_VERSION_SCHEMA,
        widgetEntryId: WIDGET_INSTANCE_ID_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "widgets_remove_embed",
    inputExample: {"hostEntryId": "example-post", "baseVersion": 1, "placementId": "example-placement"},
    purpose: "Remove one widget embed from a rich-text document.",
    description: `Remove one widget embed from a rich-text document.
Use when: You need to take a widget out of a particular post, page, or custom entry.
Don't use when: You want to remove the reusable widget itself. Use widgets_trash_instance.
Arguments: Get the placement id and the document’s latest version from the entry read or the embed result.
Returns: Read entryId and entryVersion for the updated document.
Side effects: Removes just the embed from that document. It keeps the reusable widget.
Fails when: The document or embed is missing, the page uses HTML format, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: PLACE_WIDGET_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["hostEntryId", "baseVersion", "placementId"],
      properties: {
        hostEntryId: HOST_ENTRY_ID_SCHEMA,
        baseVersion: BASE_VERSION_SCHEMA,
        placementId: { type: "string", description: "The embed placement's id, as returned by widgets_insert_embed or seen in the host entry's body." },
      },
    },
  }),
  defineTool({
    name: "widgets_reorder_embeds",
    inputExample: {"hostEntryId": "example-post", "baseVersion": 1, "orderedWidgetEntryIds": ["example-widget", "example-other-widget"]},
    purpose: "Change which widgets fill existing inline slots in a document.",
    description: `Change which widgets fill existing inline slots in a document.
Use when: You want to swap or reorder widgets within a post, page, or custom entry without moving other content.
Don't use when: You need to add or remove a slot. Use widgets_insert_embed or widgets_remove_embed.
Arguments: Read the document for its version and embed order. Supply one widget id for each existing slot.
Returns: Read entryId and entryVersion for the updated document.
Side effects: Changes only the widgets assigned to the existing slots. The slots and surrounding content stay in place.
Fails when: The id count differs from the slot count, a widget or host is invalid, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: PLACE_WIDGET_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["hostEntryId", "baseVersion", "orderedWidgetEntryIds"],
      properties: {
        hostEntryId: HOST_ENTRY_ID_SCHEMA,
        baseVersion: BASE_VERSION_SCHEMA,
        orderedWidgetEntryIds: {
          type: "array",
          items: arg.string({ description: "The widget id that should fill this position." }),
          description: "One widgetEntryId per existing embed slot, in document order. Length must exactly match the current embed count.",
        },
      },
    },
  }),
];
