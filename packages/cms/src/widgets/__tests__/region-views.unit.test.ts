import assert from "node:assert/strict";
import { test } from "vitest";
import { InMemoryEntryRepo } from "../../entries/repo.memory.js";
import type { EntryRecord } from "../../entries/types.js";
import { buildWidgetAreaFieldsJson, buildWidgetInstanceFieldsJson } from "../payload-fields.js";
import { InMemoryWidgetRegionBindingRepo } from "../repo.memory.js";
import { listWidgetRegionsWithCounts, resolveWidgetPlacementView } from "../read-service.js";
import type { WidgetInstanceStatus } from "../types.js";

const NOW = "2026-11-29T12:00:00.000Z";
function entry({ id, type, fieldsJson, workspaceId = "site" }: {
  id: string; type: string; fieldsJson: unknown; workspaceId?: string;
}): EntryRecord {
  return { id, workspaceId, type, fieldsJson, title: `Title ${id}`, slug: id, status: "draft", bodyJson: null,
    publishedAt: null, createdAt: NOW, updatedAt: NOW, version: 3 };
}

for (const status of ["active", "trash", "purged"] satisfies WidgetInstanceStatus[]) {
  test(`placement display keeps a ${status} widget's title and type and reports its availability`, async () => {
    const entryRepo = new InMemoryEntryRepo();
    await entryRepo.save(entry({ id: "signup", type: "widget", fieldsJson: buildWidgetInstanceFieldsJson({
      payload: { widgetType: "contact-form", config: { formDefinitionId: "form-7" }, status },
    }) }));
    assert.deepEqual(await resolveWidgetPlacementView({
      workspaceId: "site", findById: entryRepo.findById.bind(entryRepo),
      placement: { placementId: "slot", widgetEntryId: "signup", enabled: true },
    }), {
      placementId: "slot", widgetEntryId: "signup", enabled: true,
      widgetTitle: "Title signup", widgetType: "contact-form", broken: status !== "active",
    });
  });
}

for (const foreign of [false, true]) {
  test(`placement display treats a ${foreign ? "foreign" : "missing"} widget as broken without leaking its title`, async () => {
    const entryRepo = new InMemoryEntryRepo();
    if (foreign) await entryRepo.save(entry({ id: "private", type: "widget", fieldsJson: {}, workspaceId: "other-site" }));
    assert.deepEqual(await resolveWidgetPlacementView({
      workspaceId: "site", findById: entryRepo.findById.bind(entryRepo),
      placement: { placementId: "slot", widgetEntryId: "private", enabled: true },
    }), {
      placementId: "slot", widgetEntryId: "private", enabled: true,
      widgetTitle: null, widgetType: null, broken: true,
    });
  });
}

test("a non-widget entry keeps its title but is broken without decoding widget fields", async () => {
  const entryRepo = new InMemoryEntryRepo();
  await entryRepo.save(entry({ id: "article", type: "post", fieldsJson: {} }));
  assert.deepEqual(await resolveWidgetPlacementView({
    workspaceId: "site", findById: entryRepo.findById.bind(entryRepo),
    placement: { placementId: "slot", widgetEntryId: "article", enabled: true },
  }), {
    placementId: "slot", widgetEntryId: "article", enabled: true,
    widgetTitle: "Title article", widgetType: null, broken: true,
  });
});

test("region counts include disabled placements, keep empty and missing areas, and scope every lookup", async () => {
  const entryRepo = new InMemoryEntryRepo();
  const widgetBindingRepo = new InMemoryWidgetRegionBindingRepo([
    { workspaceId: "site", regionKey: "footer", areaEntryId: "many", updatedAt: NOW },
    { workspaceId: "site", regionKey: "header", areaEntryId: "empty", updatedAt: NOW },
    { workspaceId: "site", regionKey: "sidebar", areaEntryId: "missing", updatedAt: NOW },
    { workspaceId: "site", regionKey: "foreign-area", areaEntryId: "private", updatedAt: NOW },
    { workspaceId: "other-site", regionKey: "secret", areaEntryId: "many", updatedAt: NOW },
  ]);
  await entryRepo.save(entry({ id: "many", type: "widget_area", fieldsJson: buildWidgetAreaFieldsJson({ payload: {
    regionKey: "footer", doc: { schemaVersion: 1, placements: [
      { placementId: "a", widgetEntryId: "first", enabled: true },
      { placementId: "b", widgetEntryId: "second", enabled: false },
      { placementId: "c", widgetEntryId: "third", enabled: true },
    ] },
  } }) }));
  await entryRepo.save(entry({ id: "empty", type: "widget_area", fieldsJson: buildWidgetAreaFieldsJson({
    payload: { regionKey: "header", doc: { schemaVersion: 1, placements: [] } },
  }) }));
  await entryRepo.save(entry({ id: "private", type: "widget_area", fieldsJson: {}, workspaceId: "other-site" }));
  assert.deepEqual(await listWidgetRegionsWithCounts({ workspaceId: "site", entryRepo, widgetBindingRepo }), [
    { workspaceId: "site", regionKey: "footer", areaEntryId: "many", updatedAt: NOW, placementCount: 3 },
    { workspaceId: "site", regionKey: "header", areaEntryId: "empty", updatedAt: NOW, placementCount: 0 },
    { workspaceId: "site", regionKey: "sidebar", areaEntryId: "missing", updatedAt: NOW, placementCount: 0 },
    { workspaceId: "site", regionKey: "foreign-area", areaEntryId: "private", updatedAt: NOW, placementCount: 0 },
  ]);
});

test("a workspace with no region bindings returns no regions and performs no entry reads", async () => {
  const requests: unknown[] = [];
  assert.deepEqual(await listWidgetRegionsWithCounts({
    workspaceId: "empty", widgetBindingRepo: new InMemoryWidgetRegionBindingRepo(),
    entryRepo: { findById: async required => { requests.push(required); throw new Error("unexpected area read"); } },
  }), []);
  assert.deepEqual(requests, []);
});
