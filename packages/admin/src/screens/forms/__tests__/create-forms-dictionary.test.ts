import { describe, expect, it } from "vitest";
import { ADMIN_COMMON_I18N } from "../../../core/i18n-common.js";
import { createFormsDictionary } from "../create-forms-dictionary.js";

// Hard-coded from the host's single-file `forms-i18n.ts` as it was BEFORE it was split (evaluated, with
// every overlay merged in), adjusted for explicitly retired copy below.
// -7 per locale: retired expandable field-attributes explainer (w2-014 P15).
// -9 in es/hi/ur/bn: identical shared words now use common-dictionary fallback (w2-015 A04).
// +3 per locale: the form editor reload notice, its button and its confirmation (version-aware refresh).
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 139,
  id: 139,
  de: 139,
  "zh-CN": 139,
  "zh-TW": 139,
  "pt-BR": 139,
  ru: 139,
  fa: 139,
  ar: 139,
  ja: 139,
  ko: 139,
  pl: 139,
  hu: 139,
  fr: 139,
  uk: 139,
  tr: 139,
  th: 139,
  it: 139,
  hi: 139,
  ur: 139,
  bn: 139,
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
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(139 + 1);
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
