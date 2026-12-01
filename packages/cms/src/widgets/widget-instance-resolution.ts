import type { JsonObject, UUID } from "@jini-ai/core/primitives";
import type { EntryRecord } from "../entries/index.js";
import { parseWidgetInstancePayload } from "./payload-fields.js";
import { resolveWidgetType } from "./resolvers/index.js";
import { WIDGET_CONTENT_TYPE } from "./types.js";
import type { WidgetInstanceView, WidgetRenderIR, WidgetResolveContext, WidgetResolveResult, WidgetTypeKey } from "./types.js";
import type { WidgetInstanceResolutionDeps } from "./resolver-contracts.js";
import type { InlineEmbedRef } from "./document-embed-refs.js";

/** REQ-28: a widget resolution failure renders an isolated placeholder — no internal detail in public output. */
const PLACEHOLDER_IR: WidgetRenderIR = { componentId: "widget-placeholder", props: {} };

export function toRenderIr({ result }: { result: WidgetResolveResult | undefined }, _optional: Record<string, never> = {}): WidgetRenderIR {
  return result?.ok ? result.ir : PLACEHOLDER_IR;
}

/**
 * Batch-loads and resolves every widget instance in `referencedIds` (REQ-24's "one batched query,
 * at most one `resolveWidgetType` call per type" guarantee) into a `widgetEntryId ->
 * WidgetResolveResult` map. Extracted so this exact batching contract has ONE implementation rather
 * than two that could silently diverge (the inline refactor) — `resolvePageWidgets`
 * (below, region + TipTap-inline-embed callers) and `resolveHtmlPageEmbeds` (an `"html"`-format
 * Page's `data-widget-embed` callers) both call this.
 *
 * Never throws (REQ-27's contract, unchanged by this extraction) — a malformed widget-instance
 * payload is skipped, not thrown; the caller's own placeholder-degradation step (REQ-28) handles a
 * ref that never made it into the returned map.
 *
 * @complexity O(1) plus one batched `listByWorkspace` query plus at most one `resolveWidgetType`
 * call per distinct widget type present among `referencedIds` (REQ-24).
 * @overallScore 100
 */
/** Parses one entries row into a {@link WidgetInstanceView}, or `null` when it should be skipped
 *  (REQ-27: a malformed payload, or an instance already trashed/purged). */
function parseWidgetInstanceRow(row: EntryRecord): WidgetInstanceView | null {
  let payload: ReturnType<typeof parseWidgetInstancePayload>;
  try {
    payload = parseWidgetInstancePayload({ fieldsJson: row.fieldsJson });
  } catch {
    // REQ-27: a malformed widget-instance payload is skipped, not thrown — the reference that
    // pointed at it simply has no resolved result, so the caller degrades it to the REQ-28
    // placeholder like any other unresolved reference.
    return null;
  }
  if (payload.status === "trash" || payload.status === "purged") return null;
  return { id: row.id, widgetType: payload.widgetType, config: payload.config as JsonObject };
}

/** Parse needed rows once, retaining original order and last-row selection for placement overlays. */
function groupWidgetInstancesByType({ widgetRows, originalIds, overrides }: {
  widgetRows: readonly EntryRecord[]; originalIds: ReadonlySet<UUID>;
  overrides: readonly { key: string; widgetEntryId: string; content: JsonObject }[];
}): Map<WidgetTypeKey, WidgetInstanceView[]> {
  const byType = new Map<WidgetTypeKey, WidgetInstanceView[]>();
  const overrideIds = new Set(overrides.map(({ widgetEntryId }) => widgetEntryId));
  const savedById = new Map<string, WidgetInstanceView | null>();
  for (const row of widgetRows) {
    if (!originalIds.has(row.id) && !overrideIds.has(row.id)) continue;
    const instance = parseWidgetInstanceRow(row);
    // Original groups retain duplicate rows; overlays use the last row even when it is malformed.
    savedById.set(row.id, instance);
    if (instance && originalIds.has(row.id)) {
      const list = byType.get(instance.widgetType) ?? [];
      list.push(instance);
      byType.set(instance.widgetType, list);
    }
  }
  for (const override of overrides) {
    const saved = savedById.get(override.widgetEntryId);
    if (!saved) continue;
    const instances = byType.get(saved.widgetType) ?? [];
    // Each placement previously reparsed the payload; keep its nested saved config independent.
    instances.push({ ...saved, id: override.key, config: { ...structuredClone(saved.config), ...override.content } });
    byType.set(saved.widgetType, instances);
  }
  return byType;
}

export async function resolveWidgetInstances(
  { deps, workspaceId, referencedIds, context }: {
    deps: WidgetInstanceResolutionDeps; workspaceId: UUID; referencedIds: ReadonlySet<UUID>; context: WidgetResolveContext;
  },
  { overrides = [], originalIds = referencedIds }: {
    overrides?: readonly { key: string; widgetEntryId: string; content: JsonObject }[] | undefined;
    originalIds?: ReadonlySet<UUID> | undefined;
  } = {},
): Promise<ReadonlyMap<UUID, WidgetResolveResult>> {
  const widgetRows =
    referencedIds.size > 0 ? await deps.entryRepo.listByWorkspace({ workspaceId }, { type: WIDGET_CONTENT_TYPE }) : [];
  const byType = groupWidgetInstancesByType({ widgetRows, originalIds, overrides });
  const resolvedById = new Map<UUID, WidgetResolveResult>();
  for (const [typeKey, instances] of byType) {
    const results = await resolveWidgetType({ typeKey, instances, context });
    for (const [id, result] of results) resolvedById.set(id, result);
  }
  return resolvedById;
}

/** Placement config merges before asset resolution; a repeated widget never shares overridden IR. */
export function inlineContentOverrides(embeds: readonly InlineEmbedRef[]): { key: string; widgetEntryId: string; content: JsonObject }[] {
  return embeds.flatMap(embed => embed.content ? [{ key: embed.placementId, widgetEntryId: embed.widgetEntryId, content: embed.content }] : []);
}

/** placementId -> IR for every inline embed; a missing/trashed/failed widget degrades to the REQ-28
 *  placeholder IR. Shared by {@link resolvePageWidgets} and {@link resolvePostContentWidgetContext}. */
export function assembleInlineResolved(
  inlineEmbeds: readonly InlineEmbedRef[],
  resolvedById: ReadonlyMap<UUID, WidgetResolveResult>
): Map<UUID, WidgetRenderIR> {
  const inlineResolved = new Map<UUID, WidgetRenderIR>();
  for (const embed of inlineEmbeds) {
    inlineResolved.set(embed.placementId, toRenderIr({ result: resolvedById.get(embed.content ? embed.placementId : embed.widgetEntryId) }));
  }
  return inlineResolved;
}
