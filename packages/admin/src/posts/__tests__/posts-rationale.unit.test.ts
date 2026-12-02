import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Documentation-only regression: keep the assertion beside the owning source. Published
// packages exclude this source file, so consumers cannot run the assertion against node_modules.
const source = readFileSync(fileURLToPath(new URL("../hooks/use-posts.hooks.ts", import.meta.url)), "utf8");

it("removes detached descriptions of replaced read lifecycles", () => {
  expect(source).not.toContain("Read-lifecycle rationale retained from the preceding implementation");
});
