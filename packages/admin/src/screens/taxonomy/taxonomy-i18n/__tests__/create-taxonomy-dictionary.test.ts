import { describe, expect, it } from "vitest";
import { createTaxonomyDictionary } from "../create-taxonomy-dictionary.js";
import { ADMIN_COMMON_I18N } from "../../../../core/i18n-common.js";

// Feature-key counts after shared Spanish words moved to the common fallback (w2-023 A06).
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 59,
  id: 59,
  de: 59,
  "zh-CN": 59,
  "zh-TW": 59,
  "pt-BR": 59,
  ru: 59,
  fa: 59,
  ar: 59,
  ja: 59,
  ko: 59,
  pl: 59,
  hu: 59,
  fr: 59,
  uk: 59,
  tr: 59,
  th: 59,
  it: 59,
  hi: 59,
  ur: 59,
  bn: 59,
};

describe("createTaxonomyDictionary", () => {
  const commonDictionary = { ...ADMIN_COMMON_I18N, es: { ...ADMIN_COMMON_I18N.es, "Zzz shared word": "Palabra compartida" } };
  const keysPerLocale = (dictionary: Record<string, Record<string, string>>) =>
    Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [locale, Object.keys(entries).length]));

  it("composes every slice with the expected feature-key count per locale", () => {
    expect(keysPerLocale(createTaxonomyDictionary({ commonDictionary }).dictionary)).toEqual(EXPECTED_KEYS_PER_LOCALE);
  });

  it("translates a feature key, falls back to the common dictionary, then to the key itself", () => {
    const { t } = createTaxonomyDictionary({ commonDictionary });
    expect(t({ locale: "es", key: "No taxonomies yet" })).toBe("Todavía no hay taxonomías");
    expect(t({ locale: "es", key: "Zzz shared word" })).toBe("Palabra compartida");
    expect(t({ locale: "es", key: "Zzz unknown" })).toBe("Zzz unknown");
    expect(t({ locale: "es", key: "Status" })).toBe("Estado");
    expect(t({ locale: "es", key: "Save" })).toBe("Guardar");
    expect(t({ locale: "es", key: "Cancel" })).toBe("Cancelar");
    expect(t({ locale: "es", key: "Saving…" })).toBe("Guardando…");
  });
});

it("applies host phrases last, overriding feature and common copy", () => {
  const { t, dictionary } = createTaxonomyDictionary({
    commonDictionary: { es: { "No taxonomies yet": "common" } },
    productEntries: { es: { "No taxonomies yet": "Host taxonomy phrase", "Host-only phrase": "Host value" } },
  });
  expect(t({ locale: "es", key: "No taxonomies yet" })).toBe("Host taxonomy phrase");
  expect(dictionary.es?.["Host-only phrase"]).toBe("Host value");
});
