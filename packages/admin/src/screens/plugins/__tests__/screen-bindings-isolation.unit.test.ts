import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// These presets compose browser-owned rows and dialogs. Runtime metadata alone does not
// permit the isolation guard to traverse those imports; the isolation entry must agree.
it.each(["agent-plugins-binding", "plugins-binding"])("classifies %s with its browser collaborators", (name) => {
  const manifest = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"));
  const entry = `./screens/plugins/${name}`;
  expect(manifest.jini.entries[entry]).toBe("browser");
  expect(manifest.jini.isolation.entries[entry]).toBe("browser");
});
