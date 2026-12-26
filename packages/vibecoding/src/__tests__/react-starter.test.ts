import { expect, test } from "vitest";
import { createReactStarterChecks } from "../index.js";

test("emits the scripts, dependencies and files needed to check a React app", () => {
  const { scripts, devDependencies, files } = createReactStarterChecks();
  expect(scripts).toEqual({ lint: "eslint .", "type-check": "tsc --noEmit", test: "vitest run" });
  expect(Object.keys(devDependencies)).toEqual(["@eslint/js", "@types/node", "eslint", "typescript", "typescript-eslint", "vitest"]);
  expect(files["eslint.config.mjs"]).toContain("tseslint.configs.recommended");
  expect(files["src/react.smoke.test.ts"]).toContain('expect(markup).toBe("<h1>Ready</h1>")');
  const ci = files[".github/workflows/checks.yml"];
  expect(ci.match(/- run: .+/g)).toEqual([
    "- run: npm ci", "- run: npm run lint", "- run: npm run type-check", "- run: npm test",
  ]);
});
