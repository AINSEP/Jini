import { describe, expect, it } from "vitest";
import { ADMIN_COMMON_I18N } from "../../../core/i18n-common.js";
import { createFormsDictionary } from "../create-forms-dictionary.js";

// Hard-coded from the host's single-file `forms-i18n.ts` as it was BEFORE it was split (evaluated, with
// every overlay merged in), adjusted for explicitly retired copy below.
// -7 per locale: retired expandable field-attributes explainer (w2-014 P15).
// -9 in es/hi/ur/bn: identical shared words now use common-dictionary fallback (w2-015 A04).
// +3 per locale: the form editor reload notice, its button and its confirmation (version-aware refresh).
// +9 per locale: the form provider settings and spam-protection notes. +2: the submission's technical details.
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 150,
  id: 150,
  de: 150,
  "zh-CN": 150,
  "zh-TW": 150,
  "pt-BR": 150,
  ru: 150,
  fa: 150,
  ar: 150,
  ja: 150,
  ko: 150,
  pl: 150,
  hu: 150,
  fr: 150,
  uk: 150,
  tr: 150,
  th: 150,
  it: 150,
  hi: 150,
  ur: 150,
  bn: 150,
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
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(150 + 1);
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
