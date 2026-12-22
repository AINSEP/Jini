import { describe, expect, it } from "vitest";
import { createWidgetsDictionary } from "../create-widgets-dictionary.js";

// Hard-coded from the host's single-file `widgets-i18n.ts` as it was BEFORE it was split (evaluated, with
// every overlay merged in): the split must not drop or add a key in any locale.
// One key per locale was added since: "Field reference", the third where-used kind.
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 75,
  id: 70,
  de: 70,
  "zh-CN": 70,
  "zh-TW": 70,
  "pt-BR": 70,
  ru: 70,
  fa: 70,
  ar: 70,
  ja: 70,
  ko: 70,
  pl: 70,
  hu: 70,
  fr: 70,
  uk: 70,
  tr: 70,
  th: 70,
  it: 70,
  hi: 70,
  ur: 70,
  bn: 70,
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
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(75 + 1);
  });
});
