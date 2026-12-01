import { describe, expect, it } from "vitest";
import { ADMIN_COMMON_I18N } from "../../../core/i18n-common.js";
import { createFormsDictionary } from "../create-forms-dictionary.js";

// Feature-only key counts after moving identical shared words to common-dictionary fallback.
// +3 per locale: the form editor reload notice, its button and its confirmation (version-aware refresh).
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 146,
  id: 146,
  de: 146,
  "zh-CN": 146,
  "zh-TW": 146,
  "pt-BR": 146,
  ru: 146,
  fa: 146,
  ar: 146,
  ja: 146,
  ko: 146,
  pl: 146,
  hu: 146,
  fr: 146,
  uk: 146,
  tr: 146,
  th: 146,
  it: 146,
  hi: 146,
  ur: 146,
  bn: 146,
};

describe("createFormsDictionary", () => {
  const commonDictionary = { es: { "Zzz shared word": "Palabra compartida" } };
  const keysPerLocale = (dictionary: Record<string, Record<string, string>>) =>
    Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [locale, Object.keys(entries).length]));

  it("composes every feature slice with the expected key count per locale", () => {
    expect(keysPerLocale(createFormsDictionary({ commonDictionary }).dictionary)).toEqual(EXPECTED_KEYS_PER_LOCALE);
  });

  it("translates a feature key, falls back to the common dictionary, then to the key itself", () => {
    const { t } = createFormsDictionary({ commonDictionary });
    expect(t({ locale: "es", key: "Unknown field" })).toBe("Campo desconocido");
    expect(t({ locale: "es", key: "Zzz shared word" })).toBe("Palabra compartida");
    expect(t({ locale: "es", key: "Zzz unknown" })).toBe("Zzz unknown");
  });

  it("composes the host's product entries last, so they win and extend", () => {
    const { dictionary } = createFormsDictionary({
      commonDictionary,
      productEntries: { es: { "Unknown field": "Texto del producto", "Zzz product": "Producto" } },
    });
    expect(dictionary.es?.["Unknown field"]).toBe("Texto del producto");
    expect(dictionary.es?.["Zzz product"]).toBe("Producto");
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(146 + 1);
  });

  it.each([
    ["es", ["Nombre", "Estado", "Más", "Editar", "Desactivar", "Activar", "Guardar", "Cancelar", "Etiqueta"]],
    ["hi", ["नाम", "स्थिति", "अधिक", "संपादित करें", "अक्षम करें", "सक्षम करें", "सहेजें", "रद्द करें", "लेबल"]],
    ["ur", ["نام", "حیثیت", "مزید", "ترمیم کریں", "غیرفعال کریں", "فعال کریں", "محفوظ کریں", "منسوخ کریں", "لیبل"]],
    ["bn", ["নাম", "অবস্থা", "আরও", "সম্পাদনা করুন", "নিষ্ক্রিয় করুন", "সক্ষম করুন", "সংরক্ষণ করুন", "বাতিল করুন", "লেবেল"]],
  ] as const)("keeps all nine shared Forms words translated through the actual common dictionary in %s", (locale, expected) => {
    const { t } = createFormsDictionary({ commonDictionary: ADMIN_COMMON_I18N });
    const keys = ["Name", "Status", "More", "Edit", "Disable", "Enable", "Save", "Cancel", "Label"];
    expect(keys.map((key) => t({ locale, key }))).toEqual(expected);
  });
});
