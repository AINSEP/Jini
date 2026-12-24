/**
 * @file Theme renderers load these entries in short-lived workers, where every module is cold-start cost.
 * The `@jini-ai/core/text` barrel brings about twenty modules to deliver one escaper, so the render
 * graph must use the leaf entries instead.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(new URL("../../", import.meta.url));

const RENDER_ENTRIES = [
  "forms/html-render",
  "forms/form-controls",
  "listing/entry-list",
  "listing/paging",
  "navigation/menu-render",
  "taxonomy/render-entry",
  "widgets/media-attributes",
  "widgets/html/gallery-render",
  "widgets/html/plugin-export",
  "public-http/http/site/render/blocks",
  "public-http/http/site/render/post-body",
  "public-http/http/site/render/content-html",
  "public-http/http/site/render/components/layout",
  "public-http/http/site/render/components/marketing",
  "public-http/http/site/render/components/entry-lists",
];

/** Static imports and re-exports that survive compilation (`import type` does not). */
const RUNTIME_IMPORT = /^(?:(?:import|export)\b(?!\s+type\b)[^;'"]*?\bfrom\s*|import\s*)["']([^"']+)["']/gm;

function runtimeGraph(entries: readonly string[]): { files: string[]; packages: string[] } {
  const pending = entries.map((entry) => resolve(SOURCE, `${entry}.ts`));
  const files = new Set<string>();
  const packages = new Set<string>();
  for (const file of pending) {
    if (files.has(file)) continue;
    files.add(file);
    for (const [, specifier = ""] of readFileSync(file, "utf8").matchAll(RUNTIME_IMPORT)) {
      if (!specifier.startsWith(".")) {
        packages.add(specifier);
        continue;
      }
      const target = resolve(dirname(file), specifier.replace(/\.js$/, ".ts"));
      if (existsSync(target)) pending.push(target);
    }
  }
  return { files: [...files].map((file) => relative(SOURCE, file)), packages: [...packages] };
}

describe("render import graph", () => {
  it("reaches the escaper through its leaf entry, never the text barrel", () => {
    const { packages } = runtimeGraph(RENDER_ENTRIES);
    expect(packages).toContain("@jini-ai/core/text/escape");
    expect(packages).not.toContain("@jini-ai/core/text");
  });

  it("renders forms without loading the form error classes", () => {
    const { files } = runtimeGraph(["forms/html-render"]);
    expect(files).toContain("forms/field-registry.ts");
    expect(files).not.toContain("forms/errors.ts");
  });
});
