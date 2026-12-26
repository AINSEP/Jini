import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { ADMIN_COMMON_I18N } from "../../../core/i18n-common.js";
import { EDITOR_FAILURE_DICT } from "../../../shell/lib/editor-failure-i18n.js";
import { createPostsDictionary } from "../create-posts-dictionary.js";

function translationKeys(expression: ts.Expression): string[] {
  if (ts.isStringLiteralLike(expression)) return [expression.text];
  if (ts.isConditionalExpression(expression)) {
    return [...translationKeys(expression.whenTrue), ...translationKeys(expression.whenFalse)];
  }
  throw new Error(`Expected a literal translation key in ${expression.getText()}`);
}

function readTranslationKeys(path: string): string[] {
  const url = new URL(path, import.meta.url);
  const source = ts.createSourceFile(path, readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const keys = new Set<string>();
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
      for (const key of translationKeys(node.arguments[0]!)) keys.add(key);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...keys];
}

it.each([
  "../../editor/PostDeleteConfirmDialog.tsx",
  "../../../../../cms/src/react/posts/editor/preview/PostPreview.tsx",
])("provides every translation key used in %s", (path) => {
  const keys = readTranslationKeys(path);
  const { dictionary } = createPostsDictionary({
    commonDictionary: ADMIN_COMMON_I18N,
    editorFailureDictionary: EDITOR_FAILURE_DICT,
  });

  expect(keys.length).toBeGreaterThan(0);
  for (const [locale, entries] of Object.entries(dictionary)) {
    const available = { ...ADMIN_COMMON_I18N[locale], ...entries };
    expect(keys.filter((key) => !Object.hasOwn(available, key)), locale).toEqual([]);
  }
});
