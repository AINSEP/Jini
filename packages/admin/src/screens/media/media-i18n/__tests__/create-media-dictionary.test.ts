import { describe, expect, it } from "vitest";
import { createMediaDictionary } from "../create-media-dictionary.js";

// Hard-coded from the host's single-file `media-i18n.ts` as it was BEFORE it was split (evaluated, with every
// overlay merged in): the split must not drop or add a key in any locale. Mutation: drop one slice from the
// factory's `overlays` (or its `base`) and both the per-locale counts and that slice's sentinel go red.
// 100 at the split, +2 when 643621126 added the media Trash retention notice and per-row countdown to
// media-addons in every locale (both keys are rendered by MediaLibraryPanel/MediaCards; pinned below).
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 102,
  id: 102,
  de: 102,
  "zh-CN": 102,
  "zh-TW": 102,
  "pt-BR": 102,
  ru: 102,
  fa: 102,
  ar: 102,
  ja: 102,
  ko: 102,
  pl: 102,
  hu: 102,
  fr: 102,
  uk: 102,
  tr: 102,
  th: 102,
  it: 102,
  hi: 102,
  ur: 102,
  bn: 102,
};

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
    Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [locale, Object.keys(entries).length]));

  it("composes every slice: same key count per locale as the single-file dictionary", () => {
    expect(keysPerLocale(createMediaDictionary({ commonDictionary }).dictionary)).toEqual(EXPECTED_KEYS_PER_LOCALE);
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
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(102 + 1);
  });
});
