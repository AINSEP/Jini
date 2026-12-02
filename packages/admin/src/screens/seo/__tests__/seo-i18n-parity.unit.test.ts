import { seoMessagesEn } from "../../../seo/messages.en.js";
import { describe, expect, it } from "vitest";
import { t } from "../seo-i18n.js";

/**
 * @file Every Jini SEO screen string has a real translation in each of this admin's locales.
 *
 * The X/Twitter rename (2026-10-15) landed only in Jini's `messages.en`, so every other locale
 * fell back to English while the host's dictionary still held the old "Twitter title…" keys (owner,
 * 2026-10-16). A miss silently returns the English source, so this checks the dictionary itself.
 */
const LOCALES = ["es", "id", "de", "zh-CN", "zh-TW", "pt-BR", "ru", "fa", "ar", "ja", "ko", "pl", "hu", "fr", "uk", "tr", "th", "it", "hi", "ur", "bn"];
// w2-020 A-11 removed identity entries for this literal filename, which uses source fallback.
const SITEMAP_FILE_LABEL = "sitemap.xml ↗";

describe("SEO dictionary parity with Jini's messages", () => {
  it.each(LOCALES)("%s translates every localizable Jini SEO key and preserves the sitemap filename", (locale) => {
    const untranslated = Object.keys(seoMessagesEn).filter((key) => key !== SITEMAP_FILE_LABEL && !(key in (t.dictionary[locale] ?? {})));
    expect(untranslated).toEqual([]);
    expect(t({ locale, key: SITEMAP_FILE_LABEL })).toBe("sitemap.xml ↗");
  });
});
