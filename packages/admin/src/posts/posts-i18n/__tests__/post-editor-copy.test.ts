import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { ADMIN_COMMON_I18N } from "../../../core/i18n-common.js";
import { EDITOR_FAILURE_DICT } from "../../../shell/lib/editor-failure-i18n.js";
import { createPostsDictionary } from "../create-posts-dictionary.js";

function sourceFiles(directory: URL): URL[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith("__") || entry.name === "posts-i18n") return [];
    if (entry.isDirectory()) return sourceFiles(new URL(`${entry.name}/`, directory));
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|spec|d)\.tsx?$/.test(entry.name)
      ? [new URL(entry.name, directory)]
      : [];
  });
}

function translationKeys(expression: ts.Expression): string[] {
  if (ts.isStringLiteralLike(expression)) return [expression.text];
  if (ts.isConditionalExpression(expression)) {
    return [...translationKeys(expression.whenTrue), ...translationKeys(expression.whenFalse)];
  }
  if (ts.isObjectLiteralExpression(expression)) {
    const key = expression.properties.find(
      (property) => ts.isPropertyAssignment(property) && property.name.getText() === "key",
    );
    if (key && ts.isPropertyAssignment(key)) return translationKeys(key.initializer);
  }
  // Values supplied to a translator at runtime require a test of the caller that supplies them.
  return [];
}

function readTranslationKeys(url: URL): string[] {
  const source = ts.createSourceFile(fileURLToPath(url), readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true);
  const keys = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" && node.arguments[0]) {
      for (const key of translationKeys(node.arguments[0])) keys.add(key);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...keys];
}

it.each([
  "../../",
  "../../../../../cms/src/react/posts/",
])("provides the literal translation keys used in %s", (path) => {
  const files = sourceFiles(new URL(path, import.meta.url));
  const keysByFile = files.map((file) => ({ file, keys: readTranslationKeys(file) }));
  const { dictionary } = createPostsDictionary({
    commonDictionary: ADMIN_COMMON_I18N,
    editorFailureDictionary: EDITOR_FAILURE_DICT,
  });

  expect(keysByFile.some(({ keys }) => keys.length > 0)).toBe(true);
  for (const [locale, entries] of Object.entries(dictionary)) {
    const available = { ...ADMIN_COMMON_I18N[locale], ...entries };
    for (const { file, keys } of keysByFile) {
      expect(keys.filter((key) => !Object.hasOwn(available, key)), `${locale} in ${file.pathname}`).toEqual([]);
    }
  }
}, 60_000);
