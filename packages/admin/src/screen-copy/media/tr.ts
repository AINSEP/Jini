
export const MEDIA_ADDONS_I18N = {
    Close: "Kapat", "Previous asset": "Önceki varlık", "Next asset": "Sonraki varlık", Media: "Medya", "Loading media…": "Medya yükleniyor…", "Remote image URL": "Uzak görsel URL’si", "Import from URL": "URL’den içe aktar", "Importing…": "İçe aktarılıyor…", "Imported image alt text (optional)": "İçe aktarılan görselin alternatif metni (isteğe bağlı)", "Could not import media.": "Medya içe aktarılamadı.",
    "Created by": "Oluşturan", Unknown: "Bilinmiyor", Provider: "Sağlayıcı", Model: "Model", "Upload image": "Görsel yükle", Import: "İçe aktar", "Enter an https:// image URL.": "Bir https:// görsel URL’si girin.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Şimdi çöpe taşınan öğeler {days} gün sonra kalıcı olarak silinir. Daha önce çöpe atılan öğelerin satırlarında gösterilen tarih korunur.", "Kept until deleted": "Silinene kadar saklanır", "{days} days left": "{days} gün kaldı", "Trash is empty.": "Çöp kutusu boş.", "Media you trash appears here.": "Çöpe taşıdığınız medya burada görünür.", Restore: "Geri yükle", "failed to restore": "geri yükleme başarısız oldu", "Long image": "Uzun görsel",
    "That media item wasn't found.": "Bu medya öğesi bulunamadı.", "Extra large": "Çok büyük", "Size": "Boyut", "Small": "Küçük", "Medium": "Orta", "Large": "Büyük", "Upload video": "Video yükle", "Upload image or video": "Görsel veya video yükle",
    "Video captions": "Video altyazıları", "WebVTT file": "WebVTT dosyası", "No captions": "Altyazı yok", "Could not load caption files.": "Altyazı dosyaları yüklenemedi.", "Caption language": "Altyazı dili", "Caption label": "Altyazı etiketi", "This file is too large to upload here. The limit is {limit} MiB.": "Bu dosya buraya yüklenemeyecek kadar büyük. Sınır {limit} MiB.", "more media could not be loaded": "daha fazla medya yüklenemedi",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Kalıcı olarak silinsin mi?",
    "Delete permanently": "Kalıcı olarak sil",
    "Permanently delete": "Kalıcı olarak sil",
    "This cannot be undone.": "Bu işlem geri alınamaz.",
    "Close editing": "Düzenlemeyi kapat",
    "Edit metadata": "Meta verileri düzenle",
    Trash: "Çöp kutusu",
    Edit: "Düzenle",
    Replace: "Değiştir",
    Remove: "Kaldır",
    "Media unavailable": "Medya kullanılamıyor",
    "Broken media reference": "Bozuk medya başvurusu",
    "Edit this instance": "Bu örneği düzenle",
    "Actions for \"{title}\"": "\"{title}\" için işlemler",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Düzenleniyor",
    Title: "Başlık",
    Alt: "Alt metni",
    Slug: "Kısa ad",
    Caption: "Açıklama",
    Credit: "Kaynak",
    "Width (px)": "Genişlik (px)",
    "Height (px)": "Yükseklik (px)",
    "CSS class (optional)": "CSS sınıfı (isteğe bağlı)",
    "File URL": "Dosya URL'si",
    "Embed code": "Yerleştirme kodu",
    sha256: "sha256",
    Copied: "Kopyalandı",
    Copy: "Kopyala",
    "Saving…": "Kaydediliyor…",
    Save: "Kaydet",
    Cancel: "İptal",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "{title} öğesini seç",
    "{count} selected": "{count} öğe seçildi",
    "Move to Trash": "Çöp Kutusuna taşı",
    "failed to load media": "medya yüklenemedi",
    "upload failed": "yükleme başarısız oldu",
    "delete failed": "silme başarısız oldu",
    "failed to save media metadata": "medya meta verileri kaydedilemedi",
    "Drop the file to upload": "Yüklemek için dosyayı bırakın",
    "This file type can't be uploaded here.": "Bu dosya türü buraya yüklenemez.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "HTML öznitelikleri (isteğe bağlı)",
    "Event handler attributes like '{attribute}' are not allowed.": "'{attribute}' gibi olay işleyici öznitelikleri kullanılamaz.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' bir javascript: değeri kullanamaz.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' güvenli olmayan bir stil değeri kullanamaz.",
    "Could not parse HTML attributes near '{fragment}'.": "'{fragment}' yakınındaki HTML öznitelikleri ayrıştırılamadı.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' izin verilen bir HTML özniteliği değil.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "İçerik",
    "Upload and manage image and video assets used across the site.":
      "Site genelinde kullanılan görsel ve video varlıklarını yükleyin ve yönetin.",
    All: "Tümü",
    Images: "Görseller",
    Videos: "Videolar",
    "External Providers": "Harici Sağlayıcılar",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Henüz görsel yok.",
    "No videos yet.": "Henüz video yok.",
    "Uploaded images appear here once you add them.": "Yüklenen görseller burada görünür.",
    "Uploaded videos appear here once you add them.": "Yüklenen videolar burada görünür.",
    "Some items have no detected type and aren't shown in this tab.": "Bazı öğelerin türü algılanamadı ve bu sekmede gösterilmiyor.",
    "You can find them on the All tab.": "Bunları Tümü sekmesinde bulabilirsiniz.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Sırala",
    "Created (newest first)": "Oluşturulma (önce en yeni)",
    "Alphabetical (A–Z)": "Alfabetik (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "“{title}” öğesini düzenle",
    "View \"{title}\" larger": "“{title}” öğesini büyüt",
    "native": "özgün boyut",
    "failed to read file": "dosya okunamadı",
    "File to upload": "Yüklenecek dosya",
    "Choose file": "Dosya seç",
    "No file chosen": "Dosya seçilmedi",
    "Alt text (optional)": "Alternatif metin (isteğe bağlı)",
    "Uploading…": "Yükleniyor…",
    Upload: "Yükle",
    "No media uploaded yet.": "Henüz medya yüklenmedi.",
    "Use Upload image above to add your first file.": "İlk dosyanızı eklemek için yukarıdaki Görsel yükle düğmesini kullanın.",
    "Preview not available": "Önizleme kullanılamıyor",
    "Untitled asset": "Başlıksız varlık",
    "Download original": "Orijinali indir",
  };

export const copy = {
  ...MEDIA_LIBRARY_I18N,
  ...MEDIA_TOOLBAR_BASE_I18N,
  ...MEDIA_EDIT_PANEL_I18N,
  ...MEDIA_HTML_ATTRIBUTES_I18N,
  ...MEDIA_DIALOGS_BASE_I18N,
  ...MEDIA_HOOKS_I18N,
  ...MEDIA_ADDONS_I18N,
};
