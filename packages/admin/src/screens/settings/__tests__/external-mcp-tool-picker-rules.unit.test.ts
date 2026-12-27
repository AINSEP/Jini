import { describe, expect, it } from "vitest";
import { isToolPickerDirty, seedToolPickerRows, setToolRowEnabled, setToolRowMayWrite, toolPickerFieldValues, type ToolPickerRow } from "../external-mcp-tool-picker-rules.js";

const row = (overrides: Partial<ToolPickerRow> & { remoteName: string }): ToolPickerRow => ({
  description: "", enabled: false, mayWrite: false, writeDeclared: true, destructiveDeclared: false, hintsAbsent: false, kind: "advertised",
  ...overrides,
});

describe("setToolRowMayWrite", () => {
  it("granting write also enables the tool, since a write grant on a disabled tool is inert", () => {
    const rows = [row({ remoteName: "save" }), row({ remoteName: "other" })];
    expect(setToolRowMayWrite({ rows, remoteName: "save", mayWrite: true })).toEqual([
      row({ remoteName: "save", mayWrite: true, enabled: true }),
      rows[1],
    ]);
  });

  it("revoking write leaves the tool's enabled choice exactly as the operator had it", () => {
    const rows = [row({ remoteName: "on", enabled: true, mayWrite: true }), row({ remoteName: "off", enabled: false, mayWrite: true })];
    // Mutation: `enabled: mayWrite || row.enabled` -> `enabled: mayWrite` turns the first row off.
    expect(setToolRowMayWrite({ rows, remoteName: "on", mayWrite: false })[0]).toEqual(row({ remoteName: "on", enabled: true, mayWrite: false }));
    expect(setToolRowMayWrite({ rows, remoteName: "off", mayWrite: false })[1]).toEqual(row({ remoteName: "off", enabled: false, mayWrite: false }));
  });

  it("can withdraw and restore an individual destructive tool's write grant", () => {
    const tool = row({ remoteName: "wipe", destructiveDeclared: true, mayWrite: true, enabled: true });
    const narrowed = setToolRowMayWrite({ rows: [tool], remoteName: "wipe", mayWrite: false });
    expect(narrowed).toEqual([{ ...tool, mayWrite: false }]);
    expect(setToolRowMayWrite({ rows: narrowed, remoteName: "wipe", mayWrite: true })).toEqual([tool]);
  });
});

describe("a saved \"*\" grant", () => {
  const tools = ["read", "save"].map((remoteName) => ({ remoteName, description: "", writeDeclared: false, destructiveDeclared: false, hintsAbsent: false,
    allowlisted: true, writeAllowed: true, admitted: true, refusalReason: null }));
  const saved = { allowedToolNames: "*", writeAllowedToolNames: "*" };

  it("ticks every tool and stays \"*\" until one is unticked", () => {
    const rows = seedToolPickerRows({ tools, ...saved });
    expect(rows.map((r) => [r.remoteName, r.enabled, r.mayWrite])).toEqual([["read", true, true], ["save", true, true]]);
    expect(toolPickerFieldValues({ rows, ...saved })).toEqual(saved);
    expect(isToolPickerDirty({ rows, ...saved })).toBe(false);
    const narrowed = setToolRowMayWrite({ rows, remoteName: "save", mayWrite: false });
    expect(toolPickerFieldValues({ rows: narrowed, ...saved })).toEqual({ allowedToolNames: "*", writeAllowedToolNames: "read" });
  });
});

describe("editing one tool in an all-tools grant", () => {
  const tools = ["read", "save", "erase"].map(remoteName => ({
    remoteName, description: "", writeDeclared: remoteName !== "read", destructiveDeclared: remoteName === "erase",
    hintsAbsent: false, allowlisted: true, writeAllowed: true, admitted: true, refusalReason: null,
  }));
  const saved = { allowedToolNames: "*", writeAllowedToolNames: "*" };

  it("saves a subset when a tool is unticked and admits it again when re-ticked", () => {
    const rows = seedToolPickerRows({ tools, ...saved });
    const narrowed = setToolRowEnabled({ rows, remoteName: "erase", enabled: false });
    const stored = toolPickerFieldValues({ rows: narrowed, ...saved });
    expect(stored).toEqual({ allowedToolNames: "read, save", writeAllowedToolNames: "read, save" });
    const reopened = seedToolPickerRows({ tools, ...stored });
    const restoredRead = setToolRowEnabled({ rows: reopened, remoteName: "erase", enabled: true });
    expect(toolPickerFieldValues({ rows: restoredRead, ...stored })).toEqual({
      allowedToolNames: "read, save, erase", writeAllowedToolNames: "read, save",
    });
    const restoredWrite = setToolRowMayWrite({ rows: restoredRead, remoteName: "erase", mayWrite: true });
    expect(toolPickerFieldValues({ rows: restoredWrite, ...stored })).toEqual({
      allowedToolNames: "read, save, erase", writeAllowedToolNames: "read, save, erase",
    });
  });

  it("keeps the wildcard read grant while revoking and restoring one write grant", () => {
    const rows = seedToolPickerRows({ tools, ...saved });
    const narrowed = setToolRowMayWrite({ rows, remoteName: "erase", mayWrite: false });
    const stored = toolPickerFieldValues({ rows: narrowed, ...saved });
    expect(stored).toEqual({ allowedToolNames: "*", writeAllowedToolNames: "read, save" });
    const reopened = seedToolPickerRows({ tools: [...tools, { ...tools[0]!, remoteName: "new_tool" }], ...stored });
    expect(reopened.at(-1)).toMatchObject({ remoteName: "new_tool", enabled: true, mayWrite: false });
    const restored = setToolRowMayWrite({ rows: reopened, remoteName: "erase", mayWrite: true });
    expect(toolPickerFieldValues({ rows: restored, ...stored })).toEqual({
      allowedToolNames: "*", writeAllowedToolNames: "read, save, erase",
    });
    expect(toolPickerFieldValues({ rows: setToolRowMayWrite({ rows: narrowed, remoteName: "erase", mayWrite: true }), ...saved })).toEqual(saved);
  });
});
