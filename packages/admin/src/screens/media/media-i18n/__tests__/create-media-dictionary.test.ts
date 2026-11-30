import { describe, expect, it } from "vitest";
import { createMediaDictionary } from "../create-media-dictionary.js";
import { MEDIA_LIBRARY_I18N } from "../media-library-i18n.js";
import { MEDIA_TOOLBAR_BASE_I18N } from "../media-toolbar-i18n.js";
import { MEDIA_EDIT_PANEL_I18N } from "../media-edit-panel-i18n.js";
import { MEDIA_HTML_ATTRIBUTES_I18N } from "../media-html-attributes-i18n.js";
import { MEDIA_DIALOGS_BASE_I18N } from "../media-dialogs-i18n.js";
import { MEDIA_HOOKS_I18N } from "../media-hooks-i18n.js";
import {
  MEDIA_AUDIT_STRINGS, MEDIA_IMPORT_STRINGS, MEDIA_PROVENANCE_STRINGS, MEDIA_DIALOG_STRINGS,
  MEDIA_TRASH_STRINGS, MEDIA_SHAPE_STRINGS, MEDIA_LINK_STRINGS, MEDIA_TOOLBAR_STRINGS,
} from "../media-addons-i18n.js";

// The source key set is derived from the slice modules themselves (the union of every slice's keys over
// every locale), not hard-coded: a slice that gains keys raises it automatically, while the factory must
// still carry every one of them in every locale. Mutation: drop one slice from the factory's `overlays`
// (or its `base`) and every locale misses that slice's keys; drop a key from one locale's table and that
// locale alone goes red.
const SLICES = [
  MEDIA_LIBRARY_I18N, MEDIA_TOOLBAR_BASE_I18N, MEDIA_EDIT_PANEL_I18N, MEDIA_HTML_ATTRIBUTES_I18N, MEDIA_DIALOGS_BASE_I18N,
  MEDIA_HOOKS_I18N, MEDIA_AUDIT_STRINGS, MEDIA_IMPORT_STRINGS, MEDIA_PROVENANCE_STRINGS, MEDIA_DIALOG_STRINGS,
  MEDIA_TRASH_STRINGS, MEDIA_SHAPE_STRINGS, MEDIA_LINK_STRINGS, MEDIA_TOOLBAR_STRINGS,
];
const SOURCE_KEYS = [...new Set(SLICES.flatMap((slice) => Object.values(slice).flatMap((entries) => Object.keys(entries))))].sort();
const LOCALES = ["es", "id", "de", "zh-CN", "zh-TW", "pt-BR", "ru", "fa", "ar", "ja", "ko", "pl", "hu", "fr", "uk", "tr", "th", "it", "hi", "ur", "bn"];

// One `es` entry per slice, so a slice that goes missing is named by the failing row.
const SENTINELS: ReadonlyArray<readonly [slice: string, key: string, es: string]> = [
    ["media-library", "Media", "Medios"],
    ["media-toolbar", "Edit \"{title}\"", "Editar \"{title}\""],
    ["media-edit-panel", "Title", "Título"],
    ["media-html-attributes", "HTML attributes (optional)", "Atributos HTML (opcional)"],
    ["media-dialogs", "Delete permanently?", "¿Eliminar permanentemente?"],
    ["media-hooks", "failed to load media", "no se pudo cargar el contenido multimedia"],
    ["media-addons", "Close", "Cerrar"],
];

describe("createMediaDictionary", () => {
  const commonDictionary = { es: { "Zzz shared word": "Palabra compartida" } };
  const keysPerLocale = (dictionary: Record<string, Record<string, string>>) =>
    Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [locale, Object.keys(entries).sort()]));

  it.each([
    ["es", "Proveedor", "Modelo"], ["id", "Penyedia", "Model"], ["de", "Anbieter", "Modell"],
    ["zh-CN", "提供商", "模型"], ["zh-TW", "供應商", "模型"], ["pt-BR", "Provedor", "Modelo"],
    ["ru", "Провайдер", "Модель"], ["fa", "ارائه‌دهنده", "مدل"], ["ar", "المزوّد", "النموذج"],
    ["ja", "プロバイダー", "モデル"], ["ko", "제공업체", "모델"], ["pl", "Dostawca", "Model"],
    ["hu", "Szolgáltató", "Modell"], ["fr", "Fournisseur", "Modèle"], ["uk", "Постачальник", "Модель"],
    ["tr", "Sağlayıcı", "Model"], ["th", "ผู้ให้บริการ", "โมเดล"], ["it", "Fornitore", "Modello"],
    ["hi", "प्रदाता", "मॉडल"], ["ur", "فراہم کنندہ", "ماڈل"], ["bn", "প্রদানকারী", "মডেল"],
  ])("translates generation attribution labels in %s", (locale, provider, model) => {
    const { t } = createMediaDictionary({ commonDictionary });
    expect(t({ locale, key: "Provider" })).toBe(provider);
    expect(t({ locale, key: "Model" })).toBe(model);
  });

  it("uses the media translations for generation labels and keeps English fallback", () => {
    const { t } = createMediaDictionary({ commonDictionary });
    expect(t({ locale: "es", key: "Provider" })).toBe("Proveedor");
    expect(t({ locale: "es", key: "Model" })).toBe("Modelo");
    expect(t({ locale: "en", key: "Provider" })).toBe("Provider");
    expect(t({ locale: "en", key: "Model" })).toBe("Model");
  });

  it("composes every slice: every locale carries exactly the source key set", () => {
    expect(SOURCE_KEYS.length).toBeGreaterThan(0);
    expect(keysPerLocale(createMediaDictionary({ commonDictionary }).dictionary))
      .toEqual(Object.fromEntries(LOCALES.map((locale) => [locale, SOURCE_KEYS])));
  });

  it.each(SENTINELS)("carries the %s slice (es: %s)", (_slice, key, es) => {
    expect(createMediaDictionary({ commonDictionary }).dictionary.es?.[key]).toBe(es);
  });

  it("carries the Trash retention notice and countdown keys media-addons gained after the split", () => {
    const es = createMediaDictionary({ commonDictionary }).dictionary.es;
    expect(es?.["{days} days left"]).toBe("Quedan {days} días");
    expect(es?.["Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row."])
      .toBe("Los elementos que se muevan ahora a la papelera se eliminarán permanentemente después de {days} días. Los elementos anteriores conservan la fecha indicada en su fila.");
  });

  it("translates a feature key, falls back to the common dictionary, then to the key itself", () => {
    const { t } = createMediaDictionary({ commonDictionary });
    expect(t({ locale: "es", key: "Media" })).toBe("Medios");
    expect(t({ locale: "es", key: "Zzz shared word" })).toBe("Palabra compartida");
    expect(t({ locale: "es", key: "Zzz unknown" })).toBe("Zzz unknown");
  });

  it("composes the host's product entries last, so they win and extend", () => {
    const { dictionary } = createMediaDictionary({
      commonDictionary,
      productEntries: { es: { "Media": "Texto del producto", "Zzz product": "Producto" } },
    });
    expect(dictionary.es?.["Media"]).toBe("Texto del producto");
    expect(dictionary.es?.["Zzz product"]).toBe("Producto");
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(SOURCE_KEYS.length + 1);
  });
});
