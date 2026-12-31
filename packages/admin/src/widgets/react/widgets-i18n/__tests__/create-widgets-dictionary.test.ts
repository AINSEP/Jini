import { describe, expect, it } from "vitest";
import { createWidgetsDictionary } from "../create-widgets-dictionary.js";

// Hard-coded from the host's single-file `widgets-i18n.ts` as it was BEFORE it was split (evaluated, with
// every overlay merged in): the split must not drop or add a key in any locale.
// One key per locale was added since: "Field reference", the third where-used kind.
// The localized identifier example adds a key in every locale.
// The block controls add 16 keys per locale.
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 92,
  id: 87,
  de: 87,
  "zh-CN": 87,
  "zh-TW": 87,
  "pt-BR": 87,
  ru: 87,
  fa: 87,
  ar: 87,
  ja: 87,
  ko: 87,
  pl: 87,
  hu: 87,
  fr: 87,
  uk: 87,
  tr: 87,
  th: 87,
  it: 87,
  hi: 87,
  ur: 87,
  bn: 87,
};

describe("createWidgetsDictionary", () => {
  const commonDictionary = { es: { "Zzz shared word": "Palabra compartida" } };
  const keysPerLocale = (dictionary: Record<string, Record<string, string>>) =>
    Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [locale, Object.keys(entries).length]));

  it("composes every slice: same key count per locale as the single-file dictionary", () => {
    expect(keysPerLocale(createWidgetsDictionary({ commonDictionary }).dictionary)).toEqual(EXPECTED_KEYS_PER_LOCALE);
  });

  it("translates a feature key, falls back to the common dictionary, then to the key itself", () => {
    const { t } = createWidgetsDictionary({ commonDictionary });
    expect(t({ locale: "es", key: "Reusable block" })).toBe("Bloque reutilizable");
    expect(t({ locale: "es", key: "Back" })).toBe("Atrás");
    expect(t({ locale: "es", key: "Zzz shared word" })).toBe("Palabra compartida");
    expect(t({ locale: "es", key: "Zzz unknown" })).toBe("Zzz unknown");
  });

  it("composes the host's product entries last, so they win and extend", () => {
    const { dictionary } = createWidgetsDictionary({
      commonDictionary,
      productEntries: { es: { "Back": "Texto del producto", "Zzz product": "Producto" } },
    });
    expect(dictionary.es?.["Back"]).toBe("Texto del producto");
    expect(dictionary.es?.["Zzz product"]).toBe("Producto");
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(92 + 1);
  });
});
