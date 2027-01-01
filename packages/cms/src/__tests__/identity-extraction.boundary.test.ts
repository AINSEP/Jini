import { expandManifest } from "../../../../scripts/lib/exports-map.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.name === "__tests__") return [];
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}


// Pins the completed identity migration while forms now use the folded CMS boundary.
// PARITY: moving this guard preserves the retired identity entries and source-directory checks.
test("CMS removes identity entry points while preserving the media import subpath", () => {
  const manifest = expandManifest(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")), new URL("../../package.json", import.meta.url)) as {
    exports: Record<string, unknown>; jini: { entries: Record<string, string> };
    dependencies: Record<string, string>; devDependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    peerDependenciesMeta: Record<string, { optional: boolean }>;
    sideEffects: boolean | string[];
  };
  for (const retired of ["./identity", "./identity/hasher"]) {
    expect(Object.hasOwn(manifest.exports, retired)).toBe(false);
    expect(Object.hasOwn(manifest.jini.entries, retired)).toBe(false);
  }
  expect(Object.hasOwn(manifest.exports, "./forms")).toBe(true);
  expect(manifest.jini.entries["./forms"]).toBe("universal");
  expect(Object.hasOwn(manifest.exports, "./media/import")).toBe(true);
  // Core was an optional peer because media/import has no runtime kernel dependency;
  // folded CMS services now call the shared core owner, so the package depends on it directly.
  // The document-text libraries are optional peers: only their adapter subpaths load them, when a
  // file is read, and a missing one is reported by name. This replaces the earlier rule:
  // > deaf9cc: the document-text extractors' libraries are required, never optional peers (packages/README.md;
  // > scripts/__tests__/optional-peer-contract.test.ts pins cms → mammoth/unpdf as production deps).
  // f7ab5e9e: parse5 is required too — forms/sql, forms/html and forms/express load it at import.
  // P9 C-platform-html-1: @sindresorhus/slugify is required — ./html/site/slug transliterates with it at import.
  // The theme file routes are universal, so they hash file versions with @noble/hashes instead of node:crypto.
  // Media adapters own SVG sanitization and image-operation schema validation.
  expect(manifest.dependencies).toEqual({
    "@jini-ai/core": "workspace:^", "@quirekit/math-omml": "0.3.3",
    jszip: "3.10.2", "mathml-to-latex": "1.8.0", saxes: "5.0.1", htmlparser2: "12.0.0",
    "@noble/hashes": "^2.4.0", "@sindresorhus/slugify": "^3.0.1", parse5: "8.1.1",
    "image-size": "2.3.0", dompurify: "^3.5.0", "@cfworker/json-schema": "^4.1.1",
  });
  expect(manifest.peerDependencies).not.toHaveProperty('@jini-ai/file-processor');
  expect(manifest.peerDependenciesMeta).not.toHaveProperty('@jini-ai/file-processor');
  for (const [library, range] of [["mammoth", "^1.12.3"], ["unpdf", "^1.8.1"]] as const) {
    expect(manifest.peerDependencies[library]).toBe(range);
    expect(manifest.peerDependenciesMeta[library]).toEqual({ optional: true });
  }
  expect(Object.hasOwn(manifest.peerDependencies, "@jini-ai/core")).toBe(false);
  expect(Object.hasOwn(manifest.peerDependenciesMeta, "@jini-ai/core")).toBe(false);
  expect(manifest.peerDependenciesMeta.jsdom).toEqual({ optional: true });
  expect(manifest.devDependencies["@jini-ai/core"]).toBe("workspace:*");
  expect(manifest.sideEffects).toBe(false);
  expect(existsSync(new URL("../identity/", import.meta.url))).toBe(false);
}, 60_000);
