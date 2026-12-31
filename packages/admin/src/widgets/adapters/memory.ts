import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { isReusableBlock } from '../blocks.js';
import type { AdminWidgetsPort } from '../ports.js';
import type { AdminWidget, AdminWidgetArea, AdminWidgetPlacement, AdminWidgetRegionBinding, AdminWidgetWhereUsed } from '../models.js';
export interface MemoryWidgetsSeed {
  widgets?: AdminWidget[] | undefined; regions?: AdminWidgetRegionBinding[] | undefined;
  areas?: Record<string, { area: AdminWidgetArea; placements: AdminWidgetPlacement[] }> | undefined;
  whereUsed?: Record<string, AdminWidgetWhereUsed> | undefined; skippedCount?: number | undefined; skippedIds?: string[] | undefined;
}

function createMemoryWidgetOperations(
  rows: AdminWidget[],
  { workspaceId, now, usage, skippedCount, skippedIds }: { workspaceId: string; now: () => string; usage: Record<string, AdminWidgetWhereUsed>; skippedCount: number | undefined; skippedIds: string[] | undefined },
  { instance, fail }: { instance: (id: string) => { index: number; widget: AdminWidget }; fail: (code: string, message: string) => never },
): Pick<AdminWidgetsPort, 'listWidgets' | 'getWidget' | 'createWidget' | 'updateWidget' | 'trashWidget'> {
  let widgetSequence = rows.length;
  return {
    async listWidgets({ widgetType, includeInactive }, options = {}) {
      options.signal?.throwIfAborted();
      return { widgets: structuredClone(rows.filter(w => (!widgetType || w.widgetType === widgetType) && (includeInactive || w.status === 'active'))), ...(skippedCount === undefined ? {} : { skippedCount }), ...(skippedIds === undefined ? {} : { skippedIds: structuredClone(skippedIds) }) };
    },
    async getWidget({ id }, options = {}) {
      options.signal?.throwIfAborted();
      const { widget } = instance(id);
      return structuredClone({ widget, whereUsed: usage[widget.id] ?? { count: 0, references: [] } });
    },
    async createWidget(input, options = {}) {
      options.signal?.throwIfAborted();
      let id: string;
      do { widgetSequence += 1; id = `fake-${widgetSequence}`; } while (rows.some(w => w.id === id || w.slug === `fake-slug-${widgetSequence}`));
      const widget: AdminWidget = { id, workspaceId, slug: `fake-slug-${widgetSequence}`, title: input.title, status: 'active', widgetType: input.widgetType, config: structuredClone(input.config), updatedAt: now(), version: 1 };
      rows.push(widget);
      return { widget: structuredClone(widget) };
    },
    async updateWidget({ id, baseVersion, config, title }, options = {}) {
      options.signal?.throwIfAborted();
      const { index, widget } = instance(id);
      if (widget.version !== baseVersion) fail('WIDGETS_VERSION_CONFLICT', 'Widget version conflict');
      const updated = { ...widget, config: structuredClone(config), title: title ?? widget.title, updatedAt: now(), version: widget.version + 1 };
      rows[index] = updated;
      return { widget: structuredClone(updated) };
    },
    async trashWidget({ id }, options = {}) {
      options.signal?.throwIfAborted();
      const { index, widget } = instance(id);
      // Shared Trash owns restoration and permanent removal; this API only moves status.
      rows[index] = { ...widget, status: 'trash', version: widget.version + 1, updatedAt: now() };
      return { ok: true, version: rows[index]!.version };
    },
  };
}

/** JSON-shaped port snapshots are detached; mutable fixture arrays are explicit on the returned adapter. */
export function createMemoryWidgetsApi({ widgets = [], regions = [], areas = {}, whereUsed = {}, skippedCount, skippedIds }: MemoryWidgetsSeed = {}, { reusableBlocks = false, workspaceId = 'fake-ws', now = () => new Date(0).toISOString() }: { reusableBlocks?: boolean; workspaceId?: string | undefined; now?: (() => string) | undefined } = {}): AdminWidgetsPort & { readonly widgets: AdminWidget[]; readonly regions: AdminWidgetRegionBinding[] } {
  const rows = structuredClone(widgets), bindings = structuredClone(regions), regionRows = new Map(Object.entries(structuredClone(areas)));
  const usage = structuredClone(whereUsed);
  let areaSequence = Math.max(bindings.length, regionRows.size);
  function fail(code: string, message: string): never { throw new AdminApiError({ message, status: code === 'NOT_FOUND' ? 404 : 409 }, { code }); }
  function instance(id: string) {
    const index = rows.findIndex(w => w.slug === id);
    const resolved = index < 0 ? rows.findIndex(w => w.id === id) : index;
    if (resolved < 0) return fail('NOT_FOUND', `fake widget not found: ${id}`);
    return { index: resolved, widget: rows[resolved]! };
  }
  function region(regionKey: string) {
    const result = regionRows.get(regionKey);
    return result ?? fail('NOT_FOUND', `fake widget region not found: ${regionKey}`);
  }
  const operations = createMemoryWidgetOperations(rows, { workspaceId, now, usage, skippedCount, skippedIds }, { instance, fail });
  return {
    widgets: rows, regions: bindings,
    ...operations,
    ...(reusableBlocks ? memoryBlocks(rows, usage, operations, instance, fail) : {}),
    async listWidgetRegions(_required, options = {}) { options.signal?.throwIfAborted(); return { regions: structuredClone(bindings) }; },
    async bindWidgetRegion({ regionKey }, options = {}) {
      options.signal?.throwIfAborted();
      if (regionRows.has(regionKey) || bindings.some(b => b.regionKey === regionKey)) fail('WIDGETS_REGION_BOUND', 'Region already bound');
      let id: string;
      do { areaSequence += 1; id = `fake-area-${areaSequence}`; } while (bindings.some(b => b.areaEntryId === id) || [...regionRows.values()].some(r => r.area.id === id));
      const area: AdminWidgetArea = { id, workspaceId, regionKey, updatedAt: now(), version: 1 };
      bindings.push({ workspaceId, regionKey, areaEntryId: id, updatedAt: area.updatedAt, placementCount: 0 });
      regionRows.set(regionKey, { area, placements: [] });
      return { area: structuredClone(area) };
    },
    async getWidgetRegion({ regionKey }, options = {}) { options.signal?.throwIfAborted(); return structuredClone(region(regionKey)); },
    async mutateWidgetRegionPlacements({ regionKey, baseVersion, placements }, options = {}) {
      options.signal?.throwIfAborted();
      const entry = region(regionKey);
      if (entry.area.version !== baseVersion) fail('WIDGETS_AREA_CONFLICT', 'Region version conflict');
      const area = { ...entry.area, version: entry.area.version + 1, updatedAt: now() };
      // Ordered rows retain identity and allow repeated widget refs; broken refs stay visible.
      const saved: AdminWidgetPlacement[] = placements.map(p => {
        const widget = rows.find(w => w.id === p.widgetEntryId && w.status === 'active');
        return { ...p, widgetTitle: widget?.title ?? null, widgetType: widget?.widgetType ?? null, broken: !widget };
      });
      regionRows.set(regionKey, { area, placements: saved });
      const binding = bindings.find(b => b.regionKey === regionKey);
      if (binding) { binding.placementCount = saved.length; binding.updatedAt = area.updatedAt; }
      return { area: structuredClone(area) };
    },
  };
}

function memoryBlocks(
  rows: AdminWidget[],
  usage: Record<string, AdminWidgetWhereUsed>,
  operations: Pick<AdminWidgetsPort, 'createWidget' | 'trashWidget'>,
  resolve: (id: string) => { widget: AdminWidget },
  fail: (code: string, message: string) => never,
): Pick<AdminWidgetsPort, 'createBlock' | 'separateBlock' | 'trashWidget'> {
  return {
    async createBlock({ title, html }, options = {}) {
      const config = { mode: 'html' as const, html };
      const { widget } = await operations.createWidget({ widgetType: 'media', title, config }, options);
      const saved = resolve(widget.id).widget;
      let slug = `reusable-block-${saved.id}`;
      while (rows.some(row => row.slug === slug)) slug += '-2';
      saved.slug = slug;
      return { instance: { id: saved.id, widgetType: 'media', version: saved.version, config } };
    },
    async separateBlock(input, options = {}) {
      options.signal?.throwIfAborted();
      const uses = usage[resolve(input.id).widget.id];
      if (!uses) return fail('NOT_FOUND', 'Unknown use');
      const index = uses.references.findIndex(ref =>
        (ref.hostEntryId ?? ref.sourceEntryId) === input.hostEntryId &&
        (input.placementId !== undefined ? ref.placementId === input.placementId : ref.occurrence === input.occurrence));
      if (index < 0) return fail('NOT_FOUND', 'Unknown use');
      if (uses.references[index]!.baseVersion !== input.baseVersion) return fail('WIDGETS_VERSION_CONFLICT', 'Page version conflict');
      uses.references.splice(index, 1);
      uses.count -= 1;
      for (const ref of uses.references) {
        if ((ref.hostEntryId ?? ref.sourceEntryId) === input.hostEntryId) ref.baseVersion = input.baseVersion + 1;
      }
    },
    async trashWidget(input, options = {}) {
      options.signal?.throwIfAborted();
      const { widget } = resolve(input.id);
      if (isReusableBlock(widget) && usage[widget.id]?.count) {
        return fail('WIDGET_IN_USE', 'Block in use');
      }
      return operations.trashWidget(input, options);
    },
  };
}
