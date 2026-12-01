import { describe, expect, it } from "vitest";
import type { AdminFormDefinition } from "../models.js";
import { initialFormEditorState } from "../controllers/form-editor.controller.js";
import { formDraftIsDirty, formRefreshDecision } from "../form-editor-refresh.js";

const legacy: AdminFormDefinition = {
  id: "contact-id", name: "Contact", slug: "contact", status: "active",
  fields: [{ id: "email", label: "Email", type: "email", required: true }],
  notify: { enabled: false, recipients: [] },
  createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
};

describe("form refresh decisions", () => {
  it("has no dirty persisted draft before an existing form loads", () => {
    expect(formDraftIsDirty({ state: { ...initialFormEditorState({}), name: "Pending input" } })).toBe(false);
  });

  it("compares a loaded draft with the applied definition", () => {
    const state = { ...initialFormEditorState({}), form: legacy, name: legacy.name, slug: legacy.slug, fields: legacy.fields };
    expect(formDraftIsDirty({ state })).toBe(false);
    expect(formDraftIsDirty({ state: { ...state, name: "Ask us" } })).toBe(true);
  });

  it.each([
    { label: "unversioned response", incoming: { ...legacy, name: "Outside" }, force: false },
    { label: "older revision", incoming: { ...legacy, version: 6, name: "Outside" }, force: false },
    { label: "forced unversioned response", incoming: { ...legacy, name: "Outside" }, force: true },
    { label: "forced older revision", incoming: { ...legacy, version: 6, name: "Outside" }, force: true },
    { label: "equal revision without confirmation", incoming: { ...legacy, version: 7, name: "Outside" }, force: false },
  ])("ignores $label on a numbered basis", ({ incoming, force }) => {
    expect(formRefreshDecision({ applied: { ...legacy, version: 7 }, incoming, dirty: false }, { force })).toBe("ignore");
  });

  it("offers a newer numbered read to a dirty legacy editor", () => {
    expect(formRefreshDecision({ applied: legacy, incoming: { ...legacy, version: 1 }, dirty: true })).toBe("offer");
  });

  it("confirmed reload can discard a dirty legacy draft even when the definition is unchanged", () => {
    expect(formRefreshDecision({ applied: legacy, incoming: { ...legacy }, dirty: true })).toBe("ignore");
    expect(formRefreshDecision({ applied: legacy, incoming: { ...legacy }, dirty: true }, { force: true })).toBe("seed");
  });

  it("confirmed reload can discard a dirty draft at the same numbered revision", () => {
    expect(formRefreshDecision({ applied: { ...legacy, version: 7 }, incoming: { ...legacy, version: 7 }, dirty: true }, { force: true })).toBe("seed");
  });

  it.each([
    { label: "same legacy definition", incoming: { ...legacy }, expected: "ignore" },
    { label: "legacy status change", incoming: { ...legacy, status: "disabled" as const }, expected: "seed" },
    { label: "legacy notification change", incoming: { ...legacy, notify: { enabled: true, recipients: ["owner@example.test"] } }, expected: "seed" },
    { label: "new numbered revision", incoming: { ...legacy, version: 8 }, expected: "seed" },
  ])("handles a clean editor receiving $label", ({ incoming, expected }) => {
    expect(formRefreshDecision({ applied: legacy, incoming, dirty: false })).toBe(expected);
  });

  it("seeds the first read but never retargets an applied draft to a different record", () => {
    expect(formRefreshDecision({ applied: null, incoming: legacy, dirty: false })).toBe("seed");
    expect(formRefreshDecision({ applied: legacy, incoming: { ...legacy, id: "other-id", version: 9 }, dirty: true }, { force: true })).toBe("ignore");
  });
});
