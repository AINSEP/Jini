import { describe, expect, it } from "vitest";
import { EDITOR_FAILURE_DICT } from "../../../shell/lib/editor-failure-i18n.js";
import { ADMIN_COMMON_I18N } from "../../../core/i18n-common.js";
import { createPostsDictionary } from "../create-posts-dictionary.js";

// Feature-key counts include all editor overlays, including shared failure copy and post save recovery.
// Dropping a slice still fails both its sentinel and the per-locale count.
const EXPECTED_KEYS_PER_LOCALE: Record<string, number> = {
  es: 181,
  id: 181,
  de: 181,
  "zh-CN": 181,
  "zh-TW": 181,
  "pt-BR": 181,
  ru: 181,
  fa: 181,
  ar: 181,
  ja: 181,
  ko: 181,
  pl: 181,
  hu: 181,
  fr: 181,
  uk: 181,
  tr: 181,
  th: 181,
  it: 181,
  hi: 181,
  ur: 181,
  bn: 181,
};

// One `es` entry per slice (the last is the shared `EDITOR_FAILURE_DICT`), so a slice that goes missing is
// named by the failing row.
const SENTINELS: ReadonlyArray<readonly [slice: string, key: string, es: string]> = [
  ["posts-list", "Content", "Contenido"],
  ["posts-list-sort", "Not sorted by updated date. Activate to sort newest first.", "No ordenado por fecha de actualización. Actívalo para ordenar de más reciente a más antiguo."],
  ["posts-trash-dialog", "Move to trash?", "¿Mover a la papelera?"],
  ["posts-editor-header", "Back", "Atrás"],
  ["posts-document-tools", "Heading and paragraph", "Encabezado y párrafo"],
  ["posts-save-feedback", "Saved · version {version}", "Guardado · versión {version}"],
  ["post-conflict", "You were working from version {expected}, and version {current} is now stored.", "Editabas la versión {expected} y ahora está guardada la versión {current}."],
  ["posts-errors", "failed to load post", "No se pudo cargar la entrada"],
  ["posts-settings-dialog", "Post settings", "Ajustes de la entrada"],
  ["posts-toolbar-marks", "Bold", "Negrita"],
  ["posts-toolbar-blocks", "Heading 1", "Encabezado 1"],
  ["posts-toolbar-style", "Text color", "Color del texto"],
  ["posts-url-dialog", "Insert image by URL", "Insertar imagen mediante URL"],
  ["posts-slug-collision", "Which page wins at this URL", "Qué página prevalece en esta URL"],
  ["posts-template-preview", "Template", "Plantilla"],
  ["editor-failure-i18n", "Could not add {name}. Nothing was inserted. Cause: {cause}", "No se pudo añadir {name}. No se insertó nada. Causa: {cause}"],
];

describe("createPostsDictionary", () => {
  const commonDictionary = { es: { "Zzz shared word": "Palabra compartida" } };
  const keysPerLocale = (dictionary: Record<string, Record<string, string>>) =>
    Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [locale, Object.keys(entries).length]));

  it("composes every slice: expected feature-key count per locale", () => {
    expect(keysPerLocale(createPostsDictionary({ commonDictionary, editorFailureDictionary: EDITOR_FAILURE_DICT }).dictionary)).toEqual(EXPECTED_KEYS_PER_LOCALE);
  });

  it.each(SENTINELS)("carries the %s slice (es: %s)", (_slice, key, es) => {
    expect(createPostsDictionary({ commonDictionary, editorFailureDictionary: EDITOR_FAILURE_DICT }).dictionary.es?.[key]).toBe(es);
  });

  it("translates a feature key, falls back to the common dictionary, then to the key itself", () => {
    const { t } = createPostsDictionary({ commonDictionary, editorFailureDictionary: EDITOR_FAILURE_DICT });
    expect(t({ locale: "es", key: "Content" })).toBe("Contenido");
    expect(t({ locale: "es", key: "Zzz shared word" })).toBe("Palabra compartida");
    expect(t({ locale: "es", key: "Zzz unknown" })).toBe("Zzz unknown");
  });

  it("composes the host's product entries last, so they win and extend", () => {
    const { dictionary } = createPostsDictionary({
      editorFailureDictionary: EDITOR_FAILURE_DICT,
      commonDictionary,
      productEntries: { es: { "Content": "Texto del producto", "Zzz product": "Producto" } },
    });
    expect(dictionary.es?.["Content"]).toBe("Texto del producto");
    expect(dictionary.es?.["Zzz product"]).toBe("Producto");
    expect(Object.keys(dictionary.es ?? {})).toHaveLength(EXPECTED_KEYS_PER_LOCALE.es! + 1);
  });
});

// Fixed outputs from the retired feature entries; do not derive expectations from the fallback.
const SHARED_WORD_CASES = [
  ["es", "Save", "Guardar"],
  ["es", "Delete", "Eliminar"],
  ["es", "Edit", "Editar"],
  ["es", "Title", "Título"],
  ["es", "Status", "Estado"],
  ["es", "Updated", "Actualizado"],
  ["es", "More", "Más"],
  ["id", "Save", "Simpan"],
  ["id", "Delete", "Hapus"],
  ["id", "Edit", "Edit"],
  ["id", "Title", "Judul"],
  ["id", "Status", "Status"],
  ["id", "Updated", "Diperbarui"],
  ["id", "More", "Lainnya"],
  ["de", "Save", "Speichern"],
  ["de", "Delete", "Löschen"],
  ["de", "Edit", "Bearbeiten"],
  ["de", "Title", "Titel"],
  ["de", "Status", "Status"],
  ["de", "Updated", "Aktualisiert"],
  ["de", "More", "Mehr"],
  ["zh-CN", "Save", "保存"],
  ["zh-CN", "Delete", "删除"],
  ["zh-CN", "Edit", "编辑"],
  ["zh-CN", "Title", "标题"],
  ["zh-CN", "Status", "状态"],
  ["zh-CN", "Updated", "已更新"],
  ["zh-CN", "More", "更多"],
  ["zh-TW", "Save", "儲存"],
  ["zh-TW", "Delete", "刪除"],
  ["zh-TW", "Edit", "編輯"],
  ["zh-TW", "Title", "標題"],
  ["zh-TW", "Status", "狀態"],
  ["zh-TW", "Updated", "已更新"],
  ["zh-TW", "More", "更多"],
  ["pt-BR", "Save", "Salvar"],
  ["pt-BR", "Delete", "Excluir"],
  ["pt-BR", "Edit", "Editar"],
  ["pt-BR", "Title", "Título"],
  ["pt-BR", "Status", "Status"],
  ["pt-BR", "Updated", "Atualizado"],
  ["pt-BR", "More", "Mais"],
  ["ru", "Save", "Сохранить"],
  ["ru", "Delete", "Удалить"],
  ["ru", "Edit", "Изменить"],
  ["ru", "Title", "Заголовок"],
  ["ru", "Status", "Статус"],
  ["ru", "Updated", "Обновлено"],
  ["ru", "More", "Ещё"],
  ["fa", "Save", "ذخیره"],
  ["fa", "Delete", "حذف"],
  ["fa", "Edit", "ویرایش"],
  ["fa", "Title", "عنوان"],
  ["fa", "Status", "وضعیت"],
  ["fa", "Updated", "به‌روزرسانی شد"],
  ["fa", "More", "بیشتر"],
  ["ar", "Save", "حفظ"],
  ["ar", "Delete", "حذف"],
  ["ar", "Edit", "تعديل"],
  ["ar", "Title", "العنوان"],
  ["ar", "Status", "الحالة"],
  ["ar", "Updated", "تم التحديث"],
  ["ar", "More", "المزيد"],
  ["ja", "Save", "保存"],
  ["ja", "Delete", "削除"],
  ["ja", "Edit", "編集"],
  ["ja", "Title", "タイトル"],
  ["ja", "Status", "ステータス"],
  ["ja", "Updated", "更新済み"],
  ["ja", "More", "その他"],
  ["ko", "Save", "저장"],
  ["ko", "Delete", "삭제"],
  ["ko", "Edit", "편집"],
  ["ko", "Title", "제목"],
  ["ko", "Status", "상태"],
  ["ko", "Updated", "업데이트됨"],
  ["ko", "More", "더 보기"],
  ["pl", "Save", "Zapisz"],
  ["pl", "Delete", "Usuń"],
  ["pl", "Edit", "Edytuj"],
  ["pl", "Title", "Tytuł"],
  ["pl", "Status", "Status"],
  ["pl", "Updated", "Zaktualizowano"],
  ["pl", "More", "Więcej"],
  ["hu", "Save", "Mentés"],
  ["hu", "Delete", "Törlés"],
  ["hu", "Edit", "Szerkesztés"],
  ["hu", "Title", "Cím"],
  ["hu", "Status", "Állapot"],
  ["hu", "Updated", "Frissítve"],
  ["hu", "More", "Több"],
  ["fr", "Save", "Enregistrer"],
  ["fr", "Delete", "Supprimer"],
  ["fr", "Edit", "Modifier"],
  ["fr", "Title", "Titre"],
  ["fr", "Status", "Statut"],
  ["fr", "Updated", "Mis à jour"],
  ["fr", "More", "Plus"],
  ["uk", "Save", "Зберегти"],
  ["uk", "Delete", "Видалити"],
  ["uk", "Edit", "Редагувати"],
  ["uk", "Title", "Заголовок"],
  ["uk", "Status", "Статус"],
  ["uk", "Updated", "Оновлено"],
  ["uk", "More", "Більше"],
  ["tr", "Save", "Kaydet"],
  ["tr", "Delete", "Sil"],
  ["tr", "Edit", "Düzenle"],
  ["tr", "Title", "Başlık"],
  ["tr", "Status", "Durum"],
  ["tr", "Updated", "Güncellendi"],
  ["tr", "More", "Daha fazla"],
  ["th", "Save", "บันทึก"],
  ["th", "Delete", "ลบ"],
  ["th", "Edit", "แก้ไข"],
  ["th", "Title", "ชื่อเรื่อง"],
  ["th", "Status", "สถานะ"],
  ["th", "Updated", "อัปเดตแล้ว"],
  ["th", "More", "เพิ่มเติม"],
  ["it", "Save", "Salva"],
  ["it", "Delete", "Elimina"],
  ["it", "Edit", "Modifica"],
  ["it", "Title", "Titolo"],
  ["it", "Status", "Stato"],
  ["it", "Updated", "Aggiornato"],
  ["it", "More", "Altro"],
  ["hi", "Save", "सहेजें"],
  ["hi", "Delete", "हटाएं"],
  ["hi", "Edit", "संपादित करें"],
  ["hi", "Title", "शीर्षक"],
  ["hi", "Status", "स्थिति"],
  ["hi", "Updated", "अपडेट किया गया"],
  ["hi", "More", "अधिक"],
  ["ur", "Save", "محفوظ کریں"],
  ["ur", "Delete", "حذف کریں"],
  ["ur", "Edit", "ترمیم کریں"],
  ["ur", "Title", "عنوان"],
  ["ur", "Status", "حیثیت"],
  ["ur", "Updated", "تازہ کاری شدہ"],
  ["ur", "More", "مزید"],
  ["bn", "Save", "সংরক্ষণ করুন"],
  ["bn", "Delete", "মুছুন"],
  ["bn", "Edit", "সম্পাদনা করুন"],
  ["bn", "Title", "শিরোনাম"],
  ["bn", "Status", "অবস্থা"],
  ["bn", "Updated", "হালনাগাদ করা হয়েছে"],
  ["bn", "More", "আরও"],
] as const;

it.each(SHARED_WORD_CASES)("keeps the common fallback in %s for %s", (locale, key, expected) => {
  const { dictionary, t } = createPostsDictionary({ commonDictionary: ADMIN_COMMON_I18N, editorFailureDictionary: EDITOR_FAILURE_DICT });
  expect(dictionary[locale]?.[key]).toBeUndefined();
  expect(t({ locale, key })).toBe(expected);
});
