/**
 * @file K5 — every host dependency of the publish-content-ui module is injected, so each test here
 * hands the neutral code a policy that is NOT the CMS host's and asserts its output follows that policy.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { applyPublishCriteria, encodePublishCriteriaToQuery, decodePublishCriteriaFromQuery, parsePublishContentToolInput } from "../criteria.js";
import { friendlyPublishReason, toPublishReportRowCores, toPublishReportRows } from "../report-rows.js";
import { publishEntityTypeLabel, publishEntityTypePluralLabel, publishSectionById, publishSectionForEntityTypes } from "../sections.js";
import type { PublishContentOutcomeRow, PublishContentReport } from "../contract.js";
import { TEST_POLICY, TEST_SECTIONS } from "./test-policy.js";

function row(over: Partial<PublishContentOutcomeRow> & Pick<PublishContentOutcomeRow, "entityType" | "entityId" | "outcome">): PublishContentOutcomeRow {
  return { entityLabel: null, writes: over.outcome === "created" || over.outcome === "applied" || over.outcome === "forced", reason: null, ...over } as PublishContentOutcomeRow;
}
const report = (...rows: PublishContentOutcomeRow[]): PublishContentReport => ({ refused: false, rows }) as unknown as PublishContentReport;

test("rows take type names, outcome copy, id length and the used-by note from the injected policy", () => {
  const rows = toPublishReportRows({
    report: report(
      row({ entityType: "widget", entityId: "abcdef123456", outcome: "created" }),
      row({ entityType: "mystery", entityId: "m1", outcome: "conflict", reason: null }),
      row({ entityType: "gear", entityId: "g1", outcome: "applied", includedFor: ["widget:w1", "gear:g2"] }),
      row({ entityType: "gear", entityId: "g2", outcome: "applied", trashes: true }),
    ),
    policy: TEST_POLICY,
  });
  assert.deepEqual(rows.map((r) => r.entityTypeLabel), ["Widget", "mystery", "Gear", "Gear"]);
  assert.equal(rows[0]?.entityLabel, "abcd");
  assert.equal(rows[0]?.dispositionLabel, "plan-new");
  assert.equal(rows[1]?.reason, "no reason on file");
  assert.equal(rows[2]?.usedByNote, "used by gear+widget");
  assert.equal(rows[2]?.selectable, false);
  assert.equal(rows[3]?.dispositionLabel, "plan-trash");
});

test("completed rows read the completed copy and are never selectable", () => {
  const rows = toPublishReportRows({ report: report(row({ entityType: "gear", entityId: "g", outcome: "forced" }), row({ entityType: "gear", entityId: "t", outcome: "applied", trashes: true })), policy: TEST_POLICY }, { completed: true });
  assert.deepEqual(rows.map((r) => [r.dispositionLabel, r.selectable]), [["done-overwrite", false], ["done-trash", false]]);
});

test("the policy-free cores carry no wording and a refused report has no rows", () => {
  const cores = toPublishReportRowCores({ report: report(row({ entityType: "widget", entityId: "w", outcome: "created" })) });
  assert.deepEqual(Object.keys(cores[0] ?? {}).sort(), ["appliesOnExecute", "disposition", "entityId", "entityType", "includedFor", "key", "outcome", "overwritable", "selectable", "trashes"]);
  assert.deepEqual(toPublishReportRowCores({ report: { refused: true, rows: [] } as unknown as PublishContentReport }), []);
});

test("reason rewriting follows the injected tables: final prefix, rewrite, named file, generic wrap, pass-through", () => {
  const f = (reason: string) => friendlyPublishReason({ reason, policy: TEST_POLICY.reasons });
  assert.equal(f("FINAL: keep me"), "FINAL: keep me");
  assert.equal(f("raw clash 'x'"), "friendly clash");
  assert.equal(f('big file "a/b/c.png"'), "FINAL: too big (c.png)");
  assert.equal(f("Theme failed: detail"), "Theme is not allowed");
  assert.equal(f("something unseen"), "something unseen");
});

test("a host wrap pattern whose title group does not participate hands the friendly copy an empty title", () => {
  const titles: string[] = [];
  const policy = { ...TEST_POLICY.reasons, genericWrapPattern: /^(?:(.+) )?refused$/,
    genericWrapFriendly: ({ title }: { title: string }) => { titles.push(title); return `[${title}] refused`; } };
  assert.equal(friendlyPublishReason({ reason: "refused", policy }), "[] refused");
  assert.equal(friendlyPublishReason({ reason: "Theme refused", policy }), "[Theme] refused");
  assert.deepEqual(titles, ["", "Theme"]);
});

test("section lookups read the injected table", () => {
  assert.equal(publishSectionById({ id: "gears", sections: TEST_SECTIONS })?.labelKey, "Ship gears");
  assert.equal(publishSectionById({ id: "pages", sections: TEST_SECTIONS }), undefined);
  assert.equal(publishSectionForEntityTypes({ entityTypes: ["gadget", "widget"], sections: TEST_SECTIONS })?.section, "widgets");
  assert.equal(publishEntityTypeLabel({ entityType: "gadget", sections: TEST_SECTIONS }), "Gadget");
  assert.equal(publishEntityTypePluralLabel({ entityType: "gear", sections: TEST_SECTIONS }), "Gears");
  assert.equal(publishEntityTypeLabel({ entityType: "page", sections: TEST_SECTIONS }), "page");
});

test("criteria aliases, query limits and the capability id are injected", () => {
  const rows = toPublishReportRows({ report: report(row({ entityType: "widget", entityId: "w1", outcome: "created" }), row({ entityType: "gear", entityId: "g1", outcome: "created" })), policy: TEST_POLICY });
  const selection = applyPublishCriteria({ rows, criteria: { types: ["Gizmos", "gizmo"] }, typeAliases: { gizmos: "widget" } });
  assert.deepEqual([...selection.deselectedKeys], ["gear:g1"]);
  assert.deepEqual(selection.unknownTypes, ["gizmo"]);

  const limits = { maxQueryLength: 30, maxListLength: 2, maxEntryLength: 3 };
  assert.equal(decodePublishCriteriaFromQuery({ raw: "x".repeat(31), limits }), null);
  assert.deepEqual(decodePublishCriteriaFromQuery({ raw: encodeURIComponent(JSON.stringify({ types: ["a", "bcdef", "b", "c"] })), limits: { ...limits, maxQueryLength: 200 } }), { types: ["a", "b"] });

  assert.throws(() => parsePublishContentToolInput({ input: { types: "a" }, capabilityId: "host.cap" }), /^Error: host\.cap: 'types' must be an array of strings$/);
  assert.throws(() => parsePublishContentToolInput({ input: { overwrite: 1 }, capabilityId: "host.cap" }), /host\.cap: 'overwrite' must be a boolean/);
});

test("only rows a run writes carry a checkbox: skipped and unchanged rows are never selectable", () => {
  const rows = toPublishReportRowCores({ report: report(
    row({ entityType: "gear", entityId: "c", outcome: "created" }),
    row({ entityType: "gear", entityId: "k", outcome: "conflict", reason: "x", canOverwrite: true }),
    row({ entityType: "gear", entityId: "b", outcome: "blocked", reason: "x" }),
    row({ entityType: "gear", entityId: "u", outcome: "unchanged" }),
  ) });
  assert.deepEqual(rows.map((r) => [r.key, r.selectable, r.overwritable]), [["gear:c", true, false], ["gear:k", false, true], ["gear:b", false, false], ["gear:u", false, false]]);
});

test("encodes only meaningful criteria and preserves literal names with path and query characters", () => {
  const criteria = { types: ["page"], items: ["Café / breakfast & tea"], overwrite: true };
  const encoded = encodePublishCriteriaToQuery(criteria);
  assert.equal(decodeURIComponent(encoded), '{"types":["page"],"items":["Café / breakfast & tea"],"overwrite":true}');
  assert.deepEqual(decodePublishCriteriaFromQuery({ raw: encoded, limits: { maxQueryLength: 200, maxListLength: 4, maxEntryLength: 30 } }), criteria);
  assert.equal(encodePublishCriteriaToQuery({ types: [], items: [], overwrite: false }), "%7B%7D");
});

test.each(["%", "%7Bbroken"] as const)("ignores malformed query value %s without opening a partial criteria selection", raw => {
  assert.equal(decodePublishCriteriaFromQuery({ raw, limits: { maxQueryLength: 80, maxListLength: 4, maxEntryLength: 30 } }), null);
});

test("uses the retired entity’s label or its own short ID, never the incoming entity’s label", () => {
  const rows = toPublishReportRows({
    report: report(
      row({ entityType: "gear", entityId: "incoming-1", entityLabel: "New gear", outcome: "blocked", canOverwrite: true,
        retires: { entityType: "gear", entityId: "live-empty-label", entityLabel: "", hash: "h1" } }),
      row({ entityType: "gear", entityId: "incoming-2", entityLabel: "Other new gear", outcome: "blocked", canOverwrite: true,
        retires: { entityType: "gear", entityId: "live-titled", entityLabel: "Existing display title", hash: "h2" } }),
    ), policy: TEST_POLICY,
  });
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.entityId, r.retiresLabel])), {
    "incoming-1": "live", "incoming-2": "Existing display title",
  });
});

test("derives each section’s scope from the singular/plural labels and preserves unknown plural names", () => {
  const section = publishSectionById({ id: "widgets", sections: TEST_SECTIONS });
  assert.deepEqual(section, { section: "widgets", entityTypes: ["widget", "gadget"], labelKey: "Ship widgets",
    descriptionKey: "Ships widgets.", typeLabelKeys: { widget: "Widget", gadget: "Gadget" },
    typePluralLabelKeys: { widget: "Widgets", gadget: "Gadgets" } });
  assert.equal(publishSectionForEntityTypes({ entityTypes: ["widget", "gear"], sections: TEST_SECTIONS }), undefined);
  assert.equal(publishEntityTypePluralLabel({ entityType: "exhibit", sections: TEST_SECTIONS }), "exhibit");
});

test.each([
  { items: ["   "], expectedDeselected: ["widget:w1", "gear:g1"], unmatched: ["   "] },
  { items: ["  Friendly alias  "], expectedDeselected: ["gear:g1"], unmatched: [] },
  { items: ["gear:g1"], expectedDeselected: ["widget:w1"], unmatched: [] },
  { items: ["w1"], expectedDeselected: ["gear:g1"], unmatched: [] },
])("selects by actual names, ids and keys without treating blank names as wildcards ($items)", ({ items, expectedDeselected, unmatched }) => {
  const rows = toPublishReportRows({ report: report(
    row({ entityType: "widget", entityId: "w1", entityLabel: "Widget one", outcome: "created" }),
    row({ entityType: "gear", entityId: "g1", entityLabel: "Gear one", outcome: "created" }),
  ), policy: TEST_POLICY }).map(r => r.key === "widget:w1" ? { ...r, names: ["Friendly alias"] } : r);
  const selected = applyPublishCriteria({ rows, criteria: { items }, typeAliases: {} });
  assert.deepEqual([...selected.deselectedKeys], expectedDeselected);
  assert.deepEqual(selected.unmatchedItems, unmatched);
});

test.each(["", "null", "[]", "false", '"page"'])("ignores non-object query criteria %j", raw => {
  assert.equal(decodePublishCriteriaFromQuery({ raw, limits: { maxQueryLength: 200, maxListLength: 3, maxEntryLength: 5 } }), null);
});

test("discards invalid query entries and fields without inventing a filter", () => {
  const limits = { maxQueryLength: 1000, maxListLength: 2, maxEntryLength: 5 };
  const decode = ({ value }: { value: unknown }) => decodePublishCriteriaFromQuery({ raw: encodeURIComponent(JSON.stringify(value)), limits });
  assert.deepEqual(decode({ value: { types: [null, 2, "", "longer"], items: "bad", overwrite: "true", extra: true } }), {});
  assert.deepEqual(decode({ value: { types: ["page", "menu", "post"], items: [null, "about", "", "home"], overwrite: true } }),
    { types: ["page", "menu"], items: ["about", "home"], overwrite: true });
});
