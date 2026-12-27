const eslintConfig = `import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
`;

const smokeTest = `import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

test("renders a React element", () => {
  const markup = renderToStaticMarkup(createElement("h1", null, "Ready"));
  expect(markup).toBe("<h1>Ready</h1>");
});
`;

const workflow = `name: Checks

on:
  push:
  pull_request:

jobs:
  checks:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run lint
      - run: npm run type-check
      - run: npm test
`;

/**
 * Quality checks for a generated TypeScript React app using npm. Merge the manifest fields into
 * the app's package.json, write the files at the project root, and commit the npm lockfile.
 * The app supplies React, React DOM, their type packages, and its own tsconfig.json.
 */
export function createReactStarterChecks() {
  return {
    scripts: {
      lint: "eslint .",
      "type-check": "tsc --noEmit",
      test: "vitest run",
    },
    devDependencies: {
      "@eslint/js": "^9.39.0",
      "@types/node": "^22.0.0",
      eslint: "^9.39.0",
      typescript: "^5.9.0",
      "typescript-eslint": "^8.48.0",
      vitest: "^3.2.6",
    },
    files: {
      "eslint.config.mjs": eslintConfig,
      "src/react.smoke.test.ts": smokeTest,
      ".github/workflows/checks.yml": workflow,
    },
  };
}
