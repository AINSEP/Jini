import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import * as entry from "../react/live/security-panel-bindings.js";

it("publishes the panel factory with browser runtime metadata and both type-resolution paths", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  const subpath = "./security/react/live/security-panel-bindings";
  expect(manifest.exports[subpath]).toEqual({
    types: "./dist/security/react/live/security-panel-bindings.d.ts",
    import: "./dist/security/react/live/security-panel-bindings.js",
    default: "./dist/security/react/live/security-panel-bindings.js",
  });
  expect(manifest.jini.entries[subpath]).toBe("browser");
  expect(manifest.typesVersions["*"][subpath.slice(2)]).toEqual([manifest.exports[subpath].types]);
  expect(Object.keys(entry)).toEqual(["createSecurityPanelFactory"]);
});
