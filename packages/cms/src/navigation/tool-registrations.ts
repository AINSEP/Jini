import { AGENT_TOOL_PRINCIPAL_KIND } from "@jini-ai/core/registration-kit";
import { toolMetadata } from "@jini-ai/core/tool-metadata/navigation";
import type { IdGenerator } from "@jini-ai/core/primitives";
import { adaptLegacyAuthorize } from "@jini-ai/core/tool-permissions";
import type { Clock } from "@jini-ai/core/primitives";
/**
 * @file Navigation's (Menus') half of the agent-tool authorization wiring: maps `agent-tools.ts`'s five
 * catalog entries onto `menu-service.ts`'s read/create/update/assign operations, as
 * `ToolRegistration`s. The entire catalog is wired — `deleteMenu` is deliberately absent from the
 * catalog rather than present-but-unwired; see `navigation/agent-tools.ts`'s own header.
 *
 * Authorization shape: like Media and unlike Forms/Identity/Widgets, `menu-service.ts`'s functions
 * perform NO internal `authorize()` call of their own — every admin HTTP route a host builds gates
 * inline. Every handler here does the same via the kit's `requireToolPermission`, which is the
 * single evaluation for these tools, located where the real route locates it.
 */
import { ToolInputError } from "@jini-ai/core/tool-input-errors";
import type { AuthorizeFn, OutboxPort } from "@jini-ai/core/contracts/events";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireNumber, requireString, withSchemaOnRejection } from "@jini-ai/core/registration-kit";
import type { AgentToolSideEffect, DerivedRiskByToolId, ToolHandler, ToolRegistration } from "@jini-ai/core";
import { requireToolPermission } from "@jini-ai/core/tool-permissions";
import { menusAgentToolCatalog } from "./agent-tools.js";
import { assignLocation, createMenu, MenuNotFoundError, MenuValidationError, updateMenuTree } from "./menu-service.js";
import { isMenuHtmlAuthoring, type MenuHtmlNormalizer } from "./menu-html.js";
import type { NavLocationBindingRepoPort } from "./ports.js";
import type { MenuRepoPort } from "./repo.memory.js";
import type { NavItemNode, NavMenuEntry, NavMenuMode } from "./types.js";

const CATALOG_BY_ID = indexCatalogById({ catalog: menusAgentToolCatalog });

/**
 * The exact slice of the route-deps bag Menus' tool handlers read. Declared structurally (rather
 * than importing a host's own `RouteDeps`) so this module carries no back-edge into any host's
 * composition root. A host's `server/routes/*` satisfies this structurally by passing its existing
 * route-deps object after binding the kernel clock/ID contracts.
 */
export interface MenusToolDeps {
  /** Environment-owned fragment normalizer, forwarded to the audited menu write services. */
  normalizeMenuHtml?: MenuHtmlNormalizer | undefined;
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  idGen: IdGenerator;
  outbox: OutboxPort;
  menuRepo: MenuRepoPort;
  navLocationBindingRepo: NavLocationBindingRepoPort;
  /**
   * The host's raw-HTML permission (host example: `pages.edit_html`, the one HTML-mode forms use). A write
   * carrying menu HTML is checked against it on top of the menu permission; unset, HTML menus are refused.
   */
  rawHtmlPermission?: string | undefined;
}

/**
 * This wiring layer's OWN risk classification, authored from what each handler below actually
 * calls. See `DerivedRiskByToolId` in the kit for why it is independent of the catalog's own
 * `sideEffects` declaration.
 */
export const menusDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> menuRepo.list: reads only.
  ["menus_list_menus", "none"],
  // -> menuRepo.findById: reads only.
  ["menus_get_menu", "none"],
  // -> createMenu (menu-service.ts): repo.save + outbox.enqueue.
  ["menus_create_menu", "mutates-durable-state"],
  // -> updateMenuTree (menu-service.ts): repo.save + outbox.enqueue.
  ["menus_update_menu_tree", "mutates-durable-state"],
  // -> assignLocation (menu-service.ts): repo.save (maybe twice, on displacement) + bindingRepo.upsert
  //    + outbox.enqueue. Never a delete: deleteMenu is deliberately not exposed (see
  //    navigation/agent-tools.ts's file header).
  ["menus_assign_location", "mutates-durable-state"],
]);

/** The only Menus rejection worth decorating with the published schema — a shape problem a different input would fix. */
function isMenusShapeRejection({ error }: { error: unknown }): boolean {
  return error instanceof MenuValidationError;
}

/** What a Menus tool returns to the model — see {@link toMenuToolView}. */
interface MenuToolView {
  id: string;
  slug: string;
  title: string;
  status: NavMenuEntry["status"];
  items: NavItemNode[];
  mode?: NavMenuMode | undefined;
  html?: string | undefined;
  locations: string[];
  version: number;
}

/**
 * Projects a `NavMenuEntry` into an explicit model-facing shape rather than returning the domain
 * record verbatim — the same discipline Forms' `toFormDefinitionView` applies. `items` is
 * deep-cloned via a JSON round-trip (the tree is JSON-serializable by construction, `types.ts`'s
 * `NavMenuDoc` doc comment) rather than shallow-copied, since a tool caller pushing onto a nested
 * `children` array must not be able to mutate domain state through the returned view the way a
 * single top-level spread could not protect against.
 */
function toMenuToolView(menu: NavMenuEntry): MenuToolView {
  return {
    id: menu.id,
    slug: menu.slug,
    title: menu.title,
    status: menu.status,
    items: JSON.parse(JSON.stringify(menu.doc.items)) as NavItemNode[],
    ...(menu.doc.mode !== undefined ? { mode: menu.doc.mode } : {}),
    ...(menu.doc.html !== undefined ? { html: menu.doc.html } : {}),
    locations: [...menu.locations],
    version: menu.version,
  };
}

/** A write's HTML-mode fields as sent; `menu-service.ts` validates their values. */
function htmlAuthoring(input: Record<string, unknown>): { mode?: NavMenuMode; html?: string } {
  return {
    ...(input.mode !== undefined ? { mode: input.mode as NavMenuMode } : {}),
    ...(input.html !== undefined ? { html: input.html as string } : {}),
  };
}

/**
 * Raw HTML is the host's trust boundary (HTML Pages, HTML-mode forms), so a write that authors menu
 * HTML also needs that permission. Checked before the write, like forms' `prepareFormAuthoring`.
 */
async function requireHtmlAuthoringPermission(
  { routeDeps, principalId, authoring, menuId }: { routeDeps: MenusToolDeps; principalId: string; authoring: { mode?: NavMenuMode; html?: string }; menuId?: string },
): Promise<void> {
  if (!isMenuHtmlAuthoring(authoring)) return;
  if (!routeDeps.rawHtmlPermission) throw new ToolInputError({ message: "HTML menus are not enabled on this site" });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId, permission: routeDeps.rawHtmlPermission }, { entityType: "menu", ...(menuId ? { entityId: menuId } : {}) });
}

function menusDeps(routeDeps: MenusToolDeps) {
  return { repo: routeDeps.menuRepo, clock: routeDeps.clock, idGen: routeDeps.idGen, outbox: routeDeps.outbox, normalizeMenuHtml: routeDeps.normalizeMenuHtml };
}

/**
 * Normalize the update target's legacy menuId to id before the executor's schema/policy gates.
 * Retain menuId for 90 days from the coordinated release, including the key spellings the shared
 * normalizer previously accepted. Read selectors and assignment references keep their own ABI.
 * Direct handler callers use this same adapter to retain their legacy input contract.
 * @returns Canonical input and value-free rewrite notes; never mutates the caller's record.
 * @throws {ToolInputError} If more than one spelling supplies the update target, even if equal.
 * @complexity O(k) time and space for k top-level input keys; no I/O.
 */
function normalizeMenuUpdateInput(
  { input }: { input: Readonly<Record<string, unknown>> },
  _options: Record<string, never> = {},
): { input: Readonly<Record<string, unknown>>; notes: readonly string[] } {
  const aliases = Object.keys(input).filter((key) => key.replace(/[_-]/g, "").toLowerCase() === "menuid");
  const alias = aliases[0];
  if (alias === undefined) return { input, notes: [] };
  if (Object.hasOwn(input, "id") || aliases.length > 1) {
    throw new ToolInputError({ message: "Conflicting inputs for the menu target. Send only 'id', not multiple id/menuId spellings." });
  }
  const { [alias]: menuId, ...rest } = input;
  return { input: { ...rest, id: menuId }, notes: [`${alias}→id`] };
}

function menuReadHandlers(routeDeps: MenusToolDeps): Record<string, ToolHandler> {
  return {
    menus_list_menus: async (ctx) => {
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.menus.read" }, { entityType: "menu" });
      const menus = await routeDeps.menuRepo.list({ workspaceId: routeDeps.workspaceId });
      return { menus: menus.map(toMenuToolView) };
    },

    menus_get_menu: async (ctx) => {
      const menuId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "menuId" });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.menus.read" }, { entityType: "menu", entityId: menuId });
      const menu = await routeDeps.menuRepo.findById({ workspaceId: routeDeps.workspaceId, id: menuId });
      if (!menu) throw new MenuNotFoundError({ message: `menu '${menuId}' was not found` });
      return { menu: toMenuToolView(menu) };
    },
  };
}

function menuCreateHandler({ routeDeps }: { routeDeps: MenusToolDeps }): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.menus.create" }, { entityType: "menu" });
    if (input.items !== undefined && !Array.isArray(input.items)) {
      throw new ToolInputError({ message: "'items' must be an array of nav items" });
    }
    const authoring = htmlAuthoring(input);
    await requireHtmlAuthoringPermission({ routeDeps, principalId: ctx.principal.id, authoring });
    return withSchemaOnRejection({ toolId: "menus_create_menu", catalog: CATALOG_BY_ID, isShapeRejection: isMenusShapeRejection, fn: async () => {
      ctx.signal.throwIfAborted();
      const { menu } = await createMenu({
        deps: menusDeps(routeDeps),
        input: {
          workspaceId: routeDeps.workspaceId,
          actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
          title: requireString({ input: input, key: "title" }),
          slug: requireString({ input: input, key: "slug" }),
          items: Array.isArray(input.items) ? (input.items as NavItemNode[]) : undefined,
          ...authoring,
        },
      });
      return { menu: toMenuToolView(menu) };
    } });
  };
}

function menuUpdateHandler({ routeDeps }: { routeDeps: MenusToolDeps }): ToolHandler {
  return async (ctx) => {
    const { input } = normalizeMenuUpdateInput({ input: requireInputRecord({ input: ctx.input }) });
    const menuId = requireString({ input: input, key: "id" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.menus.update" }, { entityType: "menu", entityId: menuId });
    const authoring = htmlAuthoring(input);
    if (input.items === undefined && authoring.mode === undefined && authoring.html === undefined) {
      throw new Error("'items' (array), 'html' or 'mode' is required");
    }
    if (input.items !== undefined && !Array.isArray(input.items)) throw new Error("'items' must be an array of nav items");
    await requireHtmlAuthoringPermission({ routeDeps, principalId: ctx.principal.id, authoring, menuId });
    return withSchemaOnRejection({ toolId: "menus_update_menu_tree", catalog: CATALOG_BY_ID, isShapeRejection: isMenusShapeRejection, fn: async () => {
      ctx.signal.throwIfAborted();
      const { menu } = await updateMenuTree({
        deps: menusDeps(routeDeps),
        input: {
          workspaceId: routeDeps.workspaceId,
          actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
          id: menuId,
          expectedVersion: requireNumber({ input: input, key: "expectedVersion" }),
          title: typeof input.title === "string" ? input.title : undefined,
          slug: typeof input.slug === "string" ? input.slug : undefined,
          items: input.items as NavItemNode[] | undefined,
          ...authoring,
        },
      });
      return { menu: toMenuToolView(menu) };
    } });
  };
}

function menuLocationHandler({ routeDeps }: { routeDeps: MenusToolDeps }): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    const menuId = requireString({ input: input, key: "menuId" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.menus.assign" }, { entityType: "menu", entityId: menuId });
    const { menu, binding, displacedMenu } = await assignLocation({
      deps: { ...menusDeps(routeDeps), bindingRepo: routeDeps.navLocationBindingRepo },
      input: { workspaceId: routeDeps.workspaceId, menuId, actor: { id: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND }, locationKey: requireString({ input: input, key: "locationKey" }) },
    });
    return {
      menu: toMenuToolView(menu),
      binding: { locationKey: binding.locationKey, menuId: binding.menuId },
      displacedMenu: displacedMenu ? toMenuToolView(displacedMenu) : null,
    };
  };
}

export function buildMenusRegistrations(routeDeps: MenusToolDeps): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    ...menuReadHandlers(routeDeps),
    menus_create_menu: menuCreateHandler({ routeDeps }),
    menus_update_menu_tree: menuUpdateHandler({ routeDeps }),
    menus_assign_location: menuLocationHandler({ routeDeps }),
  };

  // No `unwiredToolIds`: Menus wires its ENTIRE catalog, same tripwire discipline as Forms.
  return buildDomainRegistrations({
    metadata: toolMetadata,
    domain: "menus",
    catalogModule: "navigation/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    inputNormalizers: { menus_update_menu_tree: normalizeMenuUpdateInput },
    derivedRisk: menusDerivedRisk,
  });
}
