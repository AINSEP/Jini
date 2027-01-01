import { expandManifest } from "../../../../../scripts/lib/exports-map.mjs";
import { readFileSync, statSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));
const packagesRoot = dirname(packageRoot);
const builtins = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));

type Manifest = {
  exports: Record<string, string | { import: string }>;
  jini: { entries: Record<string, string> };
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional: boolean }>;
};

// Every universal entry re-walks the shared CMS graph and its declared dependencies (unpdf alone
// ships multi-megabyte bundles), so each distinct source is parsed once per run, not once per entry.
const parsedDependencies = new Map<string, string[]>();

/** Parse actual module edges, ignoring comments, strings and erased type-only references. */
function runtimeDependencies(source: string): string[] {
  const cached = parsedDependencies.get(source);
  if (cached) return cached;
  const file = ts.createSourceFile("module.ts", source, ts.ScriptTarget.Latest, true);
  const dependencies: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isTypeNode(node)) return;
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const onlyNamedTypes = bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0
        && bindings.elements.every((element) => element.isTypeOnly);
      if (!clause?.isTypeOnly && !(onlyNamedTypes && !clause?.name)) dependencies.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const onlyNamedTypes = clause && ts.isNamedExports(clause) && clause.elements.length > 0
        && clause.elements.every((element) => element.isTypeOnly);
      if (!node.isTypeOnly && !onlyNamedTypes) dependencies.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
      const expression = node.moduleReference.expression;
      if (expression && ts.isStringLiteral(expression)) dependencies.push(expression.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      const argument = node.arguments[0];
      if (!argument || !(ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))) {
        throw new Error("Universal-entry guard cannot resolve a computed runtime import");
      }
      dependencies.push(argument.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  parsedDependencies.set(source, dependencies);
  return dependencies;
}

/** Follow runtime imports/re-exports transitively, once per module, including cyclic graphs. */
function reachableBuiltins(entry: string, load: (path: string) => string, resolveImport: (from: string, specifier: string) => string): string[] {
  const visited = new Set<string>();
  const violations: string[] = [];
  function visit(path: string): void {
    if (visited.has(path)) return;
    visited.add(path);
    for (const specifier of runtimeDependencies(load(path))) {
      if (specifier.startsWith("node:") || builtins.has(specifier)) violations.push(`${path} -> ${specifier}`);
      else visit(resolveImport(path, specifier));
    }
  }
  visit(entry);
  return violations;
}

function sourcePath(path: string): string {
  const stem = path.replace(/\.[cm]?js$/, "");
  const candidates = [path, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, resolve(path, "index.ts"), `${path}.js`, resolve(path, "index.js")];
  const found = candidates.find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile());
  if (!found) throw new Error(`Missing source for universal-entry edge: ${path}`);
  return found;
}

// Writing a compact export map out walks the package's whole source tree, so do it once per package,
// not once per import of that package.
const manifests = new Map<string, Manifest>();
function manifestOf(root: string): Manifest {
  if (!manifests.has(root)) {
    manifests.set(root, expandManifest(JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")), root));
  }
  return manifests.get(root)!;
}

// Resolve workspace export maps to source, never stale dist output or node_modules symlinks.
function exportedSource(root: string, subpath: string): string {
  const entry = manifestOf(root).exports[subpath];
  if (!entry) throw new Error(`Missing export ${subpath} in ${root}`);
  const target = typeof entry === "string" ? entry : entry.import;
  return sourcePath(resolve(root, target.replace(/^\.\/dist\//, "./src/")));
}

function packageNameOf(specifier: string): string {
  const [scope, name] = specifier.split("/");
  return specifier.startsWith("@") ? `${scope}/${name}` : scope!;
}

function resolveRuntimeImport(from: string, specifier: string): string {
  if (specifier.startsWith(".")) return sourcePath(resolve(dirname(from), specifier));
  if (specifier.startsWith("@jini-ai/")) {
    const [packageName, ...segments] = specifier.slice("@jini-ai/".length).split("/");
    if (!packageName) throw new Error(`Invalid workspace import: ${specifier}`);
    return exportedSource(resolve(packagesRoot, packageName), segments.length ? `./${segments.join("/")}` : ".");
  }
  // A declared production dependency (e.g. @sindresorhus/slugify behind ./html/site/slug) is
  // followed into its installed files, so its own transitive imports are checked for builtins too;
  // an undeclared bare import from CMS source still fails.
  const fromDependency = from.includes("/node_modules/");
  if (fromDependency || Object.hasOwn(manifest.dependencies ?? {}, packageNameOf(specifier))) {
    return createRequire(from).resolve(specifier);
  }
  throw new Error(`Unresolved universal-entry dependency: ${from} -> ${specifier}`);
}

const manifest = manifestOf(packageRoot);
const universalEntries = Object.entries(manifest.jini.entries).filter(([, runtime]) => runtime === "universal");

// REGRESSION: the folded domains once used http-kit's verified-origin and rate-limit types, so the
// toolkit was an optional peer. Both moved to @jini-ai/core, so CMS must not declare the toolkit as
// a production dependency again (tests may still import it as a devDependency).
test("CMS declares no production dependency on the HTTP toolkit", () => {
  const production = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.peerDependenciesMeta };
  expect(Object.keys(production)).not.toContain("@jini-ai/http-kit");
});

// REGRESSION: the forms SQL adapter once imported the database toolkit's catalog helper. The host
// now injects it (`columns`), so the toolkit must not come back as a production dependency.
test("CMS declares no production dependency on the database toolkit", () => {
  const production = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.peerDependenciesMeta };
  expect(Object.keys(production)).not.toContain("@jini-ai/db");
});

const sources = new Map<string, string>();
function loadSource(path: string): string {
  if (!sources.has(path)) sources.set(path, readFileSync(path, "utf8"));
  return sources.get(path)!;
}
const resolved = new Map<string, string>();
function resolveCached(from: string, specifier: string): string {
  const key = `${from}\0${specifier}`;
  if (!resolved.has(key)) resolved.set(key, resolveRuntimeImport(from, specifier));
  return resolved.get(key)!;
}

// REGRESSION: fails if index-provisioning.ts restores import { createHash } from "node:crypto".
// Whole-graph walk from several hundred universal entries (like subpath-isolation.contract.test.ts):
// ~3s alone even with the caches above, so the default 5s timeout fails under a loaded serial run.
test("no CMS universal entry reaches a Node builtin", { timeout: 30_000 }, () => {
  expect(manifest.jini.entries["./content-types"]).toBe("universal");
  expect(universalEntries.length).toBeGreaterThan(0);
  const violations = universalEntries.flatMap(([entry]) =>
    reachableBuiltins(exportedSource(packageRoot, entry), loadSource, resolveCached)
      .map((violation) => `${entry}: ${violation}`),
  );
  expect(violations).toEqual([]);
});

// PARITY
test("guard follows re-exports and dynamic imports through cycles while ignoring type-only imports", () => {
  const files: Record<string, string> = {
    entry: 'import type { Buffer } from "node:buffer"; export * from "middle";',
    middle: 'export * from "entry"; import("leaf");',
    leaf: 'import "node:crypto";',
  };
  expect(reachableBuiltins("entry", (path) => files[path]!, (_from, specifier) => specifier))
    .toEqual(["leaf -> node:crypto"]);
});

// PARITY
test("guard separates runtime edges from type-only edges and ordinary node-like strings", () => {
  expect(runtimeDependencies(`
    import { type Buffer } from "node:buffer";
    export type { Stats } from "node:fs";
    export { type URL } from "node:url";
    type Crypto = import("node:crypto").Hash;
    const description = "node:crypto";
    // import "node:fs";
    import "node:path";
    export * from "child";
    require("node:os");
  `)).toEqual(["node:path", "child", "node:os"]);
});

// PARITY
test("guard rejects computed module edges rather than silently skipping them", () => {
  expect(() => runtimeDependencies("import(moduleName)")).toThrow("computed runtime import");
});
