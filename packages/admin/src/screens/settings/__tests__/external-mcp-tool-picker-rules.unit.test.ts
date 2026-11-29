import { describe, expect, it } from "vitest";
import { setToolRowMayWrite, type ToolPickerRow } from "../external-mcp-tool-picker-rules.js";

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

  it("never changes a locked (destructive) row, returning it by identity", () => {
    const locked = row({ remoteName: "wipe", destructiveDeclared: true, mayWrite: true, enabled: true });
    expect(setToolRowMayWrite({ rows: [locked], remoteName: "wipe", mayWrite: false })[0]).toBe(locked);
  });
});
