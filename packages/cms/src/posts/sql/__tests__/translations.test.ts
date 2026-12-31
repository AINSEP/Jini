import { PGlite } from "@electric-sql/pglite";
import { openPgliteKernel } from "@jini-ai/db/kernel/pglite";
import Database from "better-sqlite3";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { expect, test } from "vitest";
import { migrateTranslations, translationStore } from "../translations.js";
import { contentLocales } from "../../../seo/content-locales.js";
import { PGLITE_BOOT_TIMEOUT_MS } from "../../../core/__tests__/support/pglite-boot-timeout.js";

test.each(["sqlite", "postgres"])("links and resolves translations on %s", { timeout: PGLITE_BOOT_TIMEOUT_MS }, async dialect => {
  const kernel = dialect === "sqlite" ? sqliteKernel<unknown>({ source: new Database(":memory:") }) : openPgliteKernel<unknown>({ PGlite }, {});
  try {
    await kernel.ready;
    await migrateTranslations(kernel);
    await migrateTranslations(kernel);
    const store = translationStore(kernel);
    const scope = { workspaceId: "site", groupId: "article" };
    await store.link({ ...scope, itemId: "original", locale: "en", status: "published" });
    await store.link({ ...scope, itemId: "second", locale: "fr", status: "draft" });
    const model = contentLocales({ primary: "en", locales: [{ tag: "en" }, { tag: "fr", fallback: "en" }, { tag: "fr-CA", fallback: "fr" }] });
    const links = await store.list(scope);
    expect(model.resolve({ locale: "fr-CA", links })?.itemId).toBe("original");
    expect(await store.list({ ...scope, workspaceId: "other" })).toEqual([]);
    await store.link({ ...scope, itemId: "second", locale: "fr", status: "published" });
    const rows = await store.list(scope);
    expect(model.alternates(rows.map(row => ({ ...row, url: "https://example.org/article" })))).toMatchObject([
      { href: "https://example.org/article" }, { href: "https://example.org/fr/article", hreflang: "fr" },
    ]);
    await store.unlink({ ...scope, itemId: "second" });
    expect(await store.list(scope)).toHaveLength(1);
  } finally { await kernel.close(); }
});
test("refuses a cycle", () => {
  expect(() => contentLocales({ primary: "en", locales: [{ tag: "en", fallback: "en" }] })).toThrow("Circular");
});
