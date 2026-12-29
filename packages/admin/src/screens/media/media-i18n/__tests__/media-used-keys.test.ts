import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ADMIN_COMMON_I18N } from "../../../../core/i18n-common.js";
import { MEDIA_GRID_SIZES } from "../../grid-size.js";
import { MEDIA_TABS } from "../../hooks/use-media-tabs.hooks.js";
import { MEDIA_ORDER_OPTIONS, mediaUploadLabel } from "../../rules.js";
import { createMediaDictionary } from "../create-media-dictionary.js";

const MEDIA_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
// A string literal handed to `t("…")` or `translate({ locale, key: "…" })`.
const TRANSLATED_LITERAL = /(?:(?<![\w.])t\(\s*|translate\(\{[^{}]*?\bkey:\s*)("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "media-i18n" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function usedKeys(): string[] {
  const literals = sourceFiles(MEDIA_DIR).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(TRANSLATED_LITERAL)].map((match) => `${relative(MEDIA_DIR, file)}: ${match[1]!.slice(1, -1).replace(/\\(.)/g, "$1")}`));
  // Labels that reach `t()` through a list rather than as a literal.
  const listed = [
    ...[...MEDIA_GRID_SIZES, ...MEDIA_TABS, ...MEDIA_ORDER_OPTIONS].map((option) => option.label),
    ...(["all", "images", "videos"] as const).map((tab) => mediaUploadLabel({ tab })),
  ].map((label) => `option list: ${label}`);
  return [...literals, ...listed];
}

describe("media screen translation keys", () => {
  it("has a translation for every key the screens pass to t()", () => {
    const { dictionary } = createMediaDictionary({ commonDictionary: ADMIN_COMMON_I18N });
    // `es` stands for all locales: create-media-dictionary.test.ts holds them to one key set.
    const known = new Set([...Object.keys(dictionary.es ?? {}), ...Object.keys(ADMIN_COMMON_I18N.es ?? {})]);
    const used = usedKeys();
    expect(used.length).toBeGreaterThan(50);
    expect(used.filter((entry) => !known.has(entry.slice(entry.indexOf(": ") + 2)))).toEqual([]);
  }, 60_000);
});
