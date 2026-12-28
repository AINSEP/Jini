import { expandManifest } from "../../../../../../scripts/lib/exports-map.mjs";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("publishes the settings bindings with browser runtime metadata and a capability entry", () => {
  const manifest = expandManifest(JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")), new URL("../../../../package.json", import.meta.url));
  const entry = "./screens/settings/settings-ui-bindings";
  expect(manifest.exports[entry]).toEqual({
    types: "./dist/screens/settings/settings-ui-bindings.d.ts",
    import: "./dist/screens/settings/settings-ui-bindings.js",
    default: "./dist/screens/settings/settings-ui-bindings.js",
  });
  expect(manifest.jini.entries[entry]).toBe("browser");
  expect(manifest.jini.isolation.entries[entry]).toBe("browser");
  expect(manifest.typesVersions["*"][entry.slice(2)]).toEqual(["./dist/screens/settings/settings-ui-bindings.d.ts"]);
  // Since #155 the guide lists subpaths compactly under their prefix; the full import path, its
  // exports and its runtime live in the generated index, so the index row is the capability entry.
  const guide = readFileSync(new URL("../../../../../../CAPABILITIES.md", import.meta.url), "utf8");
  expect(guide).toMatch(/\|`screens\/settings`\|[^\n]*`settings-ui-bindings`/);
  const index = readFileSync(new URL("../../../../../../CAPABILITIES-INDEX.md", import.meta.url), "utf8");
  expect(index).toContain(
    "| `@jini-ai/admin/screens/settings/settings-ui-bindings` | `createSettingsUiKitAdapters`, `bindSettingsAboutPanel` | browser |",
  );
});
