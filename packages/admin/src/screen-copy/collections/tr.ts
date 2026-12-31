
export const COLLECTIONS_LIST_I18N = {
    Content: "İçerik",
    Collections: "Koleksiyonlar",
    "Content types you define, each with its own set of entries.":
      "Tanımladığınız içerik türleri, her biri kendi giriş kümesiyle.",
    "New content type": "Yeni içerik türü",
    Key: "Anahtar",
    Fields: "Alanlar",
    "Queryable fields": "Sorgulanabilir alanlar",
    Entries: "Girişler",
    "Manage entries": "Girişleri yönet",
    "No Collections yet.": "Henüz koleksiyon yok.",
    "Create your first content type to start adding entries.":
      "Giriş eklemeye başlamak için ilk içerik türünüzü oluşturun.",
    Deprecate: "Kullanımdan kaldırıldı olarak işaretle",
    Delete: "Kalıcı olarak sil",
    Reactivate: "Yeniden etkinleştir",
    "Deprecate content type": "İçerik türünü kullanımdan kaldır",
    "Delete content type": "İçerik türünü kalıcı olarak sil",
    "Actions for content type \"{label}\"": "\"{label}\" içerik türü için işlemler",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Alan",
    Required: "Zorunlu",
    "Use for filtering and sorting": "Filtreleme ve sıralama için kullan",
    "Remove field": "Alanı kaldır",
    "Add field": "Alan ekle",
    "Create content type": "İçerik türü oluştur",
    "Edit fields —": "Alanları düzenle —",
    "Save fields": "Alanları kaydet",
    "Edit fields": "Alanları düzenle",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Bu koleksiyondaki tüm \"{label}\" girişleri.",
    "New entry": "Yeni giriş",
    "No entries yet in {label}.": "{label} içinde henüz giriş yok.",
    "Edit {label} entry": "{label} girişini düzenle",
    "New {label} entry": "Yeni {label} girişi",
    "Update this entry's title, fields, and body.": "Bu girişin başlığını, alanlarını ve içeriğini güncelleyin.",
    "Entry title": "Giriş başlığı",
    Publish: "Yayımla",
    Unpublish: "Yayından kaldır",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "girişler yüklenemedi",
    "failed to load content types": "içerik türleri yüklenemedi",
    "failed to load entry": "giriş yüklenemedi",
    "save failed": "kaydetme başarısız oldu",
    "Fix the invalid JSON before saving.": "Kaydetmeden önce geçersiz JSON'ı düzeltin.",
    "Failed to create content type": "İçerik türü oluşturulamadı",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "Anahtar küçük harfle başlamalı ve yalnızca küçük harf, rakam ve alt çizgi içermelidir (en fazla 64 karakter).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Alan adı küçük harfle başlamalı ve yalnızca küçük harf, rakam ve alt çizgi içermelidir.",
    "Label is required.": "Etiket zorunludur.",
    "At least one field is required.": "En az bir alan gereklidir.",
    "Failed to update fields": "Alanlar güncellenemedi",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Yerleştirme", "Copy embed code": "Yerleştirme kodunu kopyala", Copied: "Kopyalandı" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Girdiler yükleniyor…", 'Unknown content type "{contentTypeKey}".': 'Bilinmeyen içerik türü "{contentTypeKey}".', "Entry slug": "Girdi kısa adı", "Loading entry…": "Girdi yükleniyor…", "Entry not found.": "Girdi bulunamadı.", Formatting: "Biçimlendirme", "Choose only the fields you need to filter or sort by.": "Yalnızca filtreleme veya sıralama için gereken alanları seçin.", "e.g. {example}": "ör. {example}", "e.g. Recipe": "ör. Tarif", "Remove this field from the new content type": "Bu alanı yeni içerik türünden kaldır", "Remove this field from this content type": "Bu alanı bu içerik türünden kaldır", "Loading content types…": "İçerik türleri yükleniyor…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
