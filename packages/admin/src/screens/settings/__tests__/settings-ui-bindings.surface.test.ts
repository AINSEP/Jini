import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("publishes the settings bindings with browser runtime metadata and a capability entry", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"));
  const entry = "./screens/settings/settings-ui-bindings";
  expect(manifest.exports[entry]).toEqual({
    types: "./dist/screens/settings/settings-ui-bindings.d.ts",
    import: "./dist/screens/settings/settings-ui-bindings.js",
    default: "./dist/screens/settings/settings-ui-bindings.js",
  });
  expect(manifest.jini.entries[entry]).toBe("browser");
  expect(manifest.jini.isolation.entries[entry]).toBe("browser");
  expect(manifest.typesVersions["*"][entry.slice(2)]).toEqual(["./dist/screens/settings/settings-ui-bindings.d.ts"]);
  const catalog = readFileSync(new URL("../../../../../../CAPABILITIES.md", import.meta.url), "utf8");
  expect(catalog).toContain("`@jini-ai/admin/screens/settings/settings-ui-bindings`");
});
