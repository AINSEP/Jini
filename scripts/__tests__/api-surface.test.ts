import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  baselineFileName, buildPackageSurface, coveredByChangeset, diffSurface, isBreaking,
  parseChangesetBumps, pickTarget,
} from "../lib/api-surface.js";

function pkg(files: Record<string, string>, exportsField: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "api-surface-"));
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), c);
  }
  return buildPackageSurface({ pkgDir: dir, exportsField });
}
const E = { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./x": "./dist/x.d.ts", "./s.css": "./s.css" };

describe("surface extraction + diff", () => {
  const v1 = { "dist/index.d.ts": "export declare function f(a: string): number;\nexport interface I { a: 1 }\nexport * from './sub.js';", "dist/sub.d.ts": "export declare const k: 1;", "dist/x.d.ts": "export type T = string;" };
  const base = pkg(v1, E);
  it("records subpaths, assets and re-exports", () => {
    expect(Object.keys(base)).toEqual([".", "./s.css", "./x"]);
    expect(Object.keys(base["."]!.symbols)).toEqual(["I", "f", "k"]);
    expect(base["./s.css"]!.types).toBeNull();
  });
  it("is identical for identical input and ignores comments/whitespace", () => {
    const same = pkg({ ...v1, "dist/index.d.ts": "/** doc */ export declare function f( a: string ): number;\nexport interface I { a: 1 }\nexport * from './sub.js';" }, E);
    expect(diffSurface({ base, cur: same })).toMatchObject({ removedSymbols: [], changedSymbols: [], addedSymbols: [] });
  });
  it("flags removed + renamed exports as breaking", () => {
    const cur = pkg({ ...v1, "dist/sub.d.ts": "export declare const k2: 1;" }, E);
    const d = diffSurface({ base, cur });
    expect(d.removedSymbols).toEqual([".#k"]);
    expect(d.addedSymbols).toEqual([".#k2"]);
    expect(isBreaking({ diff: d })).toBe(true);
  });
  it("flags changed signature as non-breaking (report-only)", () => {
    const cur = pkg({ ...v1, "dist/index.d.ts": v1["dist/index.d.ts"].replace("a: string", "a: number") }, E);
    const d = diffSurface({ base, cur });
    expect(d.changedSymbols).toEqual([".#f"]);
    expect(isBreaking({ diff: d })).toBe(false);
  });
  it("flags removed subpath as breaking, added as not", () => {
    const { ["./x"]: _x, ...rest } = E as Record<string, unknown>;
    const d = diffSurface({ base: base, cur: pkg(v1, rest) });
    expect(d.removedSubpaths).toEqual(["./x"]);
    expect(isBreaking({ diff: d })).toBe(true);
    expect(isBreaking({ diff: diffSurface({ base: pkg(v1, rest), cur: base }) })).toBe(false);
  });

  it("refuses an absent declared types target instead of recording an empty baseline", () => {
    expect(() => pkg({}, { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } }))
      .toThrow('Declared API types file is missing: ./dist/index.d.ts. Build the package before checking or updating its API baseline.');
  });

  it("keeps JavaScript-only entries without an explicit types target", () => {
    expect(pkg({}, { ".": "./dist/index.js" })).toEqual({ ".": { types: null, symbols: {} } });
  });

  it("records a conditional root export as the root rather than fake condition subpaths", () => {
    const surface = pkg(v1, { types: "./dist/index.d.ts", import: "./dist/index.js" });
    expect(Object.keys(surface)).toEqual(["."]);
    expect(Object.keys(surface["."]!.symbols)).toEqual(["I", "f", "k"]);
  });

  it("extracts declarations from the first applicable array alternative", () => {
    const surface = pkg(v1, [null, { types: "./dist/index.d.ts", import: "./dist/index.js" }]);
    expect(Object.keys(surface["."]!.symbols)).toEqual(["I", "f", "k"]);
  });
});

describe("changeset rule", () => {
  const md = (b: string) => `---\n"@jini-ai/core": ${b}\n'@jini-ai/db': patch\n---\n\nnote`;
  it("parses frontmatter", () => expect(parseChangesetBumps({ md: md("minor") })).toEqual({ "@jini-ai/core": "minor", "@jini-ai/db": "patch" }));
  it("requires major/minor for the same package", () => {
    expect(coveredByChangeset({ pkgName: "@jini-ai/core", changesets: [md("patch")] })).toBe(false);
    expect(coveredByChangeset({ pkgName: "@jini-ai/core", changesets: [md("minor")] })).toBe(true);
    expect(coveredByChangeset({ pkgName: "@jini-ai/db", changesets: [md("major")] })).toBe(false);
    expect(coveredByChangeset({ pkgName: "@jini-ai/core", changesets: [] })).toBe(false);
  });
  it("helpers", () => {
    expect(pickTarget({ value: { import: { types: "a.d.ts", default: "a.js" } }, wantTypes: true })).toBe("a.d.ts");
    expect(pickTarget({ value: { import: { types: "a.d.ts", default: "a.js" } }, wantTypes: false })).toBe("a.js");
    expect(baselineFileName({ pkgName: "@jini-ai/core" })).toBe("jini-ai__core.json");
  });
});
