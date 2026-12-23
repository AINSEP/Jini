import { describe, expect, it } from "vitest";
import { BundledSelectionError, readBundledPluginSelection } from "../bundled-selection.js";

const file = (over: Record<string, unknown> = {}) => ({ schemaVersion: 1, plugins: [{ id: "alpha" }], ...over });

describe("readBundledPluginSelection", () => {
  it("returns packages, defaults, soon ids and retirements", () => {
    const selection = readBundledPluginSelection({ value: file({
      plugins: [
        { id: "alpha", package: "@example/alpha", enabledByDefault: true, note: "kept", extra: 1 },
        { id: "beta", soon: true },
      ],
      retired: [{ id: "old", successors: ["alpha", "beta"], answersAs: "beta" }, { id: "gone", successors: [] }],
    }) });
    expect([...selection.packages]).toEqual([["alpha", "@example/alpha"]]);
    expect([...selection.enabledByDefault]).toEqual(["alpha"]);
    expect([...selection.soon]).toEqual(["beta"]);
    expect([...selection.retired]).toEqual([["old", ["alpha", "beta"]], ["gone", []]]);
    expect([...selection.answersAs]).toEqual([["old", "beta"]]);
  });

  it("treats a missing retired list as empty", () => {
    expect(readBundledPluginSelection({ value: file() }).retired.size).toBe(0);
  });

  const retired = (entry: Record<string, unknown>) => file({ retired: [{ id: "old", successors: [], ...entry }] });
  it.each([
    ["an unknown schema version", file({ schemaVersion: 2 }), "SCHEMA_VERSION", "file", "schemaVersion"],
    ["a non-object file", [], "WRONG_TYPE", "file", "root"],
    ["a missing plugins list", { schemaVersion: 1 }, "WRONG_TYPE", "file", "plugins"],
    ["a non-object row", file({ plugins: ["alpha"] }), "WRONG_TYPE", "plugins[0]", "row"],
    ["a missing id", file({ plugins: [{}] }), "INVALID_ID", "plugins[0]", "id"],
    ["a bad id", file({ plugins: [{ id: "../alpha" }] }), "INVALID_ID", "plugins[0]", "id"],
    ["a duplicate id", file({ plugins: [{ id: "alpha" }, { id: "alpha" }] }), "DUPLICATE_ID", "plugins[1]", "id"],
    ["a duplicate retired id", file({ retired: [{ id: "old", successors: [] }, { id: "old", successors: [] }] }), "DUPLICATE_ID", "retired[1]", "id"],
    ["an id both active and retired", retired({ id: "alpha" }), "ACTIVE_AND_RETIRED", "retired[0]", "id"],
    ["an unknown successor", retired({ successors: ["nobody"] }), "UNKNOWN_PLUGIN", "retired[0]", "successors[0]"],
    ["an unknown answersAs", retired({ answersAs: "nobody" }), "UNKNOWN_PLUGIN", "retired[0]", "answersAs"],
    ["missing successors", file({ retired: [{ id: "old" }] }), "WRONG_TYPE", "retired[0]", "successors"],
    ["a non-string package", file({ plugins: [{ id: "alpha", package: 1 }] }), "WRONG_TYPE", "plugins[0]", "package"],
    ["a non-boolean default", file({ plugins: [{ id: "alpha", enabledByDefault: "yes" }] }), "WRONG_TYPE", "plugins[0]", "enabledByDefault"],
    ["a non-boolean soon", file({ plugins: [{ id: "alpha", soon: 1 }] }), "WRONG_TYPE", "plugins[0]", "soon"],
    ["a non-string note", retired({ note: 1 }), "WRONG_TYPE", "retired[0]", "note"],
  ])("rejects %s", (_name, value, code, row, field) => {
    let thrown: unknown;
    try { readBundledPluginSelection({ value }); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(BundledSelectionError);
    expect(thrown).toMatchObject({ code: `BUNDLED_SELECTION_${code}`, row, field });
  });
});
