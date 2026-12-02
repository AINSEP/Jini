import type { WidgetReadServiceDeps } from "./read-service.js";
import type { WidgetRegionBindingRepoPort } from "./ports.js";
import { parseWidgetAreaPayload, parseWidgetInstancePayload } from "./payload-fields.js";
import { WIDGET_CONTENT_TYPE, type WidgetRegionBindingRow } from "./types.js";

type RegionReadDeps = {
  workspaceId: string;
  entryRepo: Pick<WidgetReadServiceDeps["entryRepo"], "findById">;
};

/** Each boundary adds these display fields to its own placement projection. */
export async function resolveWidgetPlacementDisplay({ deps, widgetEntryId }: {
  deps: RegionReadDeps;
  widgetEntryId: string;
}, _optional: Record<string, never> = {}): Promise<{ widgetTitle: string | null; widgetType: string | null; broken: boolean }> {
  const widget = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: widgetEntryId });
  const payload = widget && widget.type === WIDGET_CONTENT_TYPE ? parseWidgetInstancePayload({ fieldsJson: widget.fieldsJson }) : null;
  return {
    widgetTitle: widget?.title ?? null,
    widgetType: payload?.widgetType ?? null,
    broken: !widget || !payload || payload.status !== "active",
  };
}

/** One area lookup per bound region, as in the existing HTTP and tool reads. */
export async function listWidgetRegionsWithCounts({ deps }: {
  deps: RegionReadDeps & { widgetBindingRepo: Pick<WidgetRegionBindingRepoPort, "listByWorkspace"> };
}, _optional: Record<string, never> = {}): Promise<Array<WidgetRegionBindingRow & { placementCount: number }>> {
  const bindings = await deps.widgetBindingRepo.listByWorkspace({ workspaceId: deps.workspaceId });
  return Promise.all(bindings.map(async (binding) => {
    const areaEntry = await deps.entryRepo.findById({ workspaceId: deps.workspaceId, id: binding.areaEntryId });
    const placementCount = areaEntry ? parseWidgetAreaPayload({ fieldsJson: areaEntry.fieldsJson }).doc.placements.length : 0;
    return { ...binding, placementCount };
  }));
}
