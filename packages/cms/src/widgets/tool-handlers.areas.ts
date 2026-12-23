import { resolveWidgetPlacementView, listWidgetRegionsWithCounts } from "./read-service.js";
/**
 * @file The Widgets region and embed tools' handlers (`widgets_list_regions`, `widgets_get_region`,
 * `widgets_bind_region`, `widgets_set_region_placements`, `widgets_insert_embed`,
 * `widgets_remove_embed`, `widgets_reorder_embeds`) and the model-facing region view they return.
 * Split out of `tool-registrations.ts`, which keeps what both this file and
 * `tool-handlers.instances.ts` use (the deps type, the schema guard, the error mapping) and the
 * id -> handler table; see that file's header for the authorization shape these share.
 */
import { AGENT_TOOL_PRINCIPAL_KIND, requireInputRecord, requireNumber, requireString } from "@jini-ai/core/registration-kit";
import { isNonArrayRecord, isRecord } from "@jini-ai/core/records";
import { ToolInputError } from "@jini-ai/core/tool-input-errors";
import type { ToolHandler } from "@jini-ai/core";
import type { JsonObject } from "@jini-ai/core/primitives";
import { requireWidgetPermission } from "./authorize-helper.js";
import { insertWidgetEmbed, removeWidgetEmbed, reorderWidgetEmbeds } from "./embed-service.js";
import { parseWidgetAreaPayload } from "./payload-fields.js";
import { WidgetAreaNotFoundError } from "./errors.js";
import { bindWidgetArea, mutateWidgetAreaPlacements } from "./region-area-service.js";
import type { WidgetsHandlerArgs } from "./tool-handlers.types.js";
import { WIDGET_AREA_CONTENT_TYPE, type WidgetAreaEntry, type WidgetPlacementNode, type WidgetRegionBindingRow } from "./types.js";


/** What a Widgets region tool returns to the model — see {@link toWidgetAreaToolView}. `doc`/`workspaceId` are dropped: placements are returned separately, already resolved. */
type WidgetAreaToolView = Pick<WidgetAreaEntry, "id" | "regionKey" | "version" | "updatedAt">;

function toWidgetAreaToolView(area: Pick<WidgetAreaEntry, "id" | "regionKey" | "version" | "updatedAt">): WidgetAreaToolView {
  return { id: area.id, regionKey: area.regionKey, version: area.version, updatedAt: area.updatedAt };
}

function placementContent({ content }: { content: unknown }, _options: Record<string, never> = {}): { content?: JsonObject } {
  if (content === undefined) return {};
  if (!isNonArrayRecord({ value: content })) throw new ToolInputError({ message: 'placement content must be an object' });
  return { content: content as JsonObject };
}

/** The binding a tool call names, by region key or by area id: `widgets_list_regions` returns both, and
 *  models send either. A region key wins if one ever equals another area's id.
 *  @complexity One lookup; a value that is not a region key also reads the workspace's bindings. */
async function findRegionBinding({ deps, region }: { deps: WidgetsHandlerArgs["deps"]; region: string }): Promise<WidgetRegionBindingRow | null> {
  const byKey = await deps.widgetBindingRepo.findByRegion({ workspaceId: deps.workspaceId, regionKey: region });
  if (byKey) return byKey;
  const bindings = await deps.widgetBindingRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  return bindings.find((binding) => binding.areaEntryId === region) ?? null;
}

async function requireRegionBinding({ deps, region }: { deps: WidgetsHandlerArgs["deps"]; region: string }): Promise<WidgetRegionBindingRow> {
  const binding = await findRegionBinding({ deps, region });
  if (!binding) throw new WidgetAreaNotFoundError({ message: `region '${region}' is not bound` });
  return binding;
}

export const widgetsListRegionsHandler = ({ deps }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  await requireWidgetPermission({ authorize: deps.authorize, actor: { principalId: ctx.principal.id }, workspaceId: deps.workspaceId, permission: "widgets.read" });
  const bindings = await listWidgetRegionsWithCounts(deps);
  const regions = bindings.map(({ regionKey, areaEntryId, updatedAt, placementCount }) => ({ regionKey, areaEntryId, updatedAt, placementCount }));
  return { regions };
};

export const widgetsGetRegionHandler = ({ deps }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  const region = requireString({ input: requireInputRecord({ input: ctx.input }), key: "regionKey" });
  await requireWidgetPermission({ authorize: deps.authorize, actor: { principalId: ctx.principal.id }, workspaceId: deps.workspaceId, permission: "widgets.read" });

  const binding = await requireRegionBinding({ deps, region });
  const { regionKey } = binding;
  const areaEntry = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: binding.areaEntryId });
  if (!areaEntry || areaEntry.type !== WIDGET_AREA_CONTENT_TYPE) {
    throw new WidgetAreaNotFoundError({ message: `region area entry for '${regionKey}' was not found` });
  }
  const doc = parseWidgetAreaPayload({ fieldsJson: areaEntry.fieldsJson }).doc;
  const placements = await Promise.all(doc.placements.map((placement) => resolveWidgetPlacementView({ findById: (input) => deps.entryRepo.findById(input), workspaceId: deps.workspaceId, placement })));
  return { area: toWidgetAreaToolView({ id: areaEntry.id, regionKey, version: areaEntry.version, updatedAt: areaEntry.updatedAt }), placements };
};

export const widgetsBindRegionHandler = ({ deps }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  const region = requireString({ input: requireInputRecord({ input: ctx.input }), key: "regionKey" });
  // `bindWidgetArea` itself carries NO authorize() call (it is designed to double as a boot/theme-
  // activation seeding step, see its own doc comment) — the human region-bind route gates
  // inline before calling it, and this handler does the identical inline `widgets.place` check.
  await requireWidgetPermission({ authorize: deps.authorize, actor: { principalId: ctx.principal.id }, workspaceId: deps.workspaceId, permission: "widgets.place" });
  // An existing area's id means that area. Used as a key it would create a second, unreachable one.
  const regionKey = (await findRegionBinding({ deps, region }))?.regionKey ?? region;
  const { areaEntry } = await bindWidgetArea({
    deps: deps.composeRegionDeps(),
    input: { workspaceId: deps.workspaceId, regionKey },
  });
  return { area: toWidgetAreaToolView(areaEntry) };
};

export const widgetsSetRegionPlacementsHandler = ({ deps }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  const region = requireString({ input: input, key: "regionKey" });
  const baseVersion = requireNumber({ input: input, key: "baseVersion" });
  if (!Array.isArray(input.placements)) throw new ToolInputError({ message: "'placements' (array) is required" });

  const seenIds = new Set<string>();
  const placements: WidgetPlacementNode[] = input.placements.map((value: unknown) => {
    const candidate = { value };
    if (!isRecord(candidate)) throw new ToolInputError({ message: "each placement must be an object" });
    const raw = candidate.value;
    const widgetEntryId = requireString({ input: raw, key: "widgetEntryId" });
    if (typeof raw.enabled !== "boolean") throw new ToolInputError({ message: "each placement's 'enabled' must be a boolean" });
    const placementId = typeof raw.placementId === "string" && raw.placementId.length > 0 ? raw.placementId : deps.idGen.newId();
    if (seenIds.has(placementId)) throw new ToolInputError({ message: `duplicate placementId '${placementId}'` });
    seenIds.add(placementId);
    return { placementId, widgetEntryId, enabled: raw.enabled, ...placementContent({ content: raw.content }) };
  });

  const binding = await requireRegionBinding({ deps, region });

  const { areaEntry } = await mutateWidgetAreaPlacements({
    deps: deps.composeRegionDeps(),
    input: { workspaceId: deps.workspaceId, actor: { principalId: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND }, areaEntryId: binding.areaEntryId, baseVersion, placements },
  });
  return { area: toWidgetAreaToolView(areaEntry) };
};

export const widgetsInsertEmbedHandler = ({ deps, withSchema }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  return withSchema({ toolId: "widgets_insert_embed", fn: async () => {
    const { entry, placementId } = await insertWidgetEmbed({
      deps: deps.composeWriteDeps(),
      input: {
        workspaceId: deps.workspaceId,
        actor: { principalId: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
        hostEntryId: requireString({ input: input, key: "hostEntryId" }),
        baseVersion: requireNumber({ input: input, key: "baseVersion" }),
        widgetEntryId: requireString({ input: input, key: "widgetEntryId" }),
      },
    });
    return { entryId: entry.id, entryVersion: entry.version, placementId };
  } });
};

export const widgetsRemoveEmbedHandler = ({ deps }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  const { entry } = await removeWidgetEmbed({
    deps: deps.composeWriteDeps(),
    input: {
      workspaceId: deps.workspaceId,
      actor: { principalId: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
      hostEntryId: requireString({ input: input, key: "hostEntryId" }),
      baseVersion: requireNumber({ input: input, key: "baseVersion" }),
      placementId: requireString({ input: input, key: "placementId" }),
    },
  });
  return { entryId: entry.id, entryVersion: entry.version };
};

export const widgetsReorderEmbedsHandler = ({ deps, withSchema }: WidgetsHandlerArgs): ToolHandler => async (ctx) => {
  const input = requireInputRecord({ input: ctx.input });
  // The `orderedWidgetEntryIds` shape check used to run BEFORE this `withSchemaOnRejection` call
  // even started — a bare `Error` thrown there still reaches `ToolExecutor` as `errorKind:
  // 'internal'` regardless of where it is thrown (that classification reads `instanceof
  // ToolInputError`, not call-stack position), but it also never got this tool's own schema
  // decoration a rejection caught INSIDE the wrap gets from `isWidgetsShapeRejection`. Moved
  // inside so this validator is unremarkable among this handler's other shape checks rather than
  // the one exception that bypasses the wrap every sibling rejection goes through.
  return withSchema({ toolId: "widgets_reorder_embeds", fn: async () => {
    if (!Array.isArray(input.orderedWidgetEntryIds) || !input.orderedWidgetEntryIds.every((id: unknown) => typeof id === "string" && id.length > 0)) {
      throw new ToolInputError({ message: "'orderedWidgetEntryIds' (non-empty string array) is required" });
    }
    const { entry } = await reorderWidgetEmbeds({
      deps: deps.composeWriteDeps(),
      input: {
        workspaceId: deps.workspaceId,
        actor: { principalId: ctx.principal.id, kind: AGENT_TOOL_PRINCIPAL_KIND },
        hostEntryId: requireString({ input: input, key: "hostEntryId" }),
        baseVersion: requireNumber({ input: input, key: "baseVersion" }),
        orderedWidgetEntryIds: input.orderedWidgetEntryIds as string[],
      },
    });
    return { entryId: entry.id, entryVersion: entry.version };
  } });
};
