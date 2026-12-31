import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Öznitelik", "e.g. Enter your work email": "ör. İş e-postanızı girin", "Existing fields cannot be removed once created": "Mevcut alanlar oluşturulduktan sonra kaldırılamaz", "Loading submission…": "Gönderim yükleniyor…", "Loading submissions…": "Gönderimler yükleniyor…", "Form sections": "Form bölümleri", "Loading form…": "Form yükleniyor…", "Loading forms…": "Formlar yükleniyor…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Bilinmeyen alan",

    "Created / Updated": "Oluşturulma / Güncellenme",
    "Created {created} · Updated {updated}": "Oluşturulma {created} · Güncellenme {updated}",
    "Created {date}": "Oluşturulma {date}",
    "Updated {date}": "Güncellenme {date}",
    "Builder": "Oluşturucu",
    "HTML": "HTML",
    "Form authoring mode": "Form düzenleme modu",
    "Form HTML": "Form HTML kodu",
    "Copy HTML embed": "HTML gömme kodunu kopyala",
    "Copied!": "Kopyalandı!",
    "Could not copy embed": "Gömme kodu kopyalanamadı",
    "Send": "Gönder",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Bu form siz açtıktan sonra değişti. En son sürümü görmek için yeniden yükleyin.",
    "Reload form": "Formu yeniden yükle",
    "Reloading discards your unsaved changes.": "Yeniden yükleme, kaydedilmemiş değişikliklerinizi siler.",
    "Create form": "Form oluştur",
    Form: "Form",
    "Configure a new form's fields.": "Yeni bir formun alanlarını yapılandırın.",
    "Configure this form's fields, or review its submissions.": "Bu formun alanlarını yapılandırın veya gönderimlerini inceleyin.",
    Submissions: "Gönderimler",
    "Back to forms": "Formlara dön",
    "Actions for form \"{name}\"": "\"{name}\" formu için işlemler",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Çöp kutusuna taşınsın mı?",
    "Move to trash": "Çöp kutusuna taşı",
    Move: "Seçilen",
    "to trash? It will disappear from the site and from this list.": "öğesi çöp kutusuna taşınsın mı? Siteden ve bu listeden kaybolacak.",
    "Field attributes —": "Alan öznitelikleri —",
    "CSS classes": "CSS sınıfları",
    "HTML attributes": "HTML öznitelikleri",
    Value: "Değer",
    Remove: "Kaldır",
    "Add attribute": "Öznitelik ekle",
    ID: "Kimlik",
    Type: "Tür",
    Req: "Zorn.",
    "Max length": "Maks. uzunluk",
    "Add field": "Alan ekle",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Kısa metin", "Paragraf", "E-posta", "Telefon", "Web adresi", "Sayı", "Kaydırıcı", "Tarih", "Saat", "Tarih ve saat",
    "Açılır liste", "Çoklu seçim listesi", "Radyo düğmeleri", "Onay kutusu", "Onay kutuları", "Açma/kapama anahtarı", "Dosya yükleme", "Gizli değer",
    "Metin", "Seçenekler", "Sayılar ve tarihler", "Diğer",
    "Alan ayarları —", "\"{name}\" alanının ayarları", "CSS sınıfları ve HTML öznitelikleri", "Zorunlu", "Ayarlar", "Yer tutucu",
    "Yardım metni", "Alanın altında gösterilir ve ekran okuyucular tarafından okunur.", "Seçenekler",
    "Etiket ziyaretçilerin gördüğüdür. Değer gönderimde saklanandır; siz düzenleyene kadar etiketi izler.",
    "{n}. seçenek etiketi", "{n}. seçenek değeri", "{n}. seçenek varsayılan olarak seçili", "{n}. seçeneği yukarı taşı", "{n}. seçeneği aşağı taşı", "{n}. seçeneği kaldır", "Seçenek ekle",
    "Varsayılan", "Varsayılan olarak işaretli", "Yok", "Uzunluk", "En az uzunluk", "En az", "En çok", "Desen",
    "İsteğe bağlı. Yanıtın tamamı eşleşmelidir, ör. yalnızca rakamlar için [0-9]+. Gruplar, | ve birden fazla tekrar desteklenmez.",
    "Aralık", "Adım", "Dosyalar", "Tüm güvenli türleri kabul etmek için hiçbirini işaretlemeyin: görseller, video ve PDF.", "Görseller", "Videolar", "PDF", "En büyük boyut (MB)",
    "Uzunluk tam sayı olmalıdır.", "En az değer en çok değeri aşmamalıdır.", "Bu desen desteklenmiyor.", "En az, en çok ve adım için sayı girin.",
    "Adım 0'dan büyük olmalıdır.", "En az bir seçenek ekleyin.", "Her seçeneğin bir etiketi ve benzersiz bir değeri olmalıdır.", "Varsayılan değer bir sayı olmalıdır.", "En büyük boyut 10 MB'dir.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Kaydedilmemiş değişiklikler atılsın mı?", "Bu formdaki değişiklikler kaydedilmedi.", "Değişiklikleri at", "Düzenlemeye devam et",
    "Sınıflar sınırsızdır, ör. Tailwind md:col-span-2. Öznitelik adları aria-*, data-* veya güvenli bir düzen özniteliği olmalıdır; onclick gibi olay işleyicileri reddedilir."];

export const FORMS_LIST_I18N = {
    Back: "Geri",
    Content: "İçerik",
    Forms: "Formlar",
    "Manage the forms embedded across the site and their submissions.":
      "Site genelinde yerleştirilen formları ve gönderimlerini yönetin.",
    "New form": "Yeni form",
    "No forms yet.": "Henüz form yok.",
    "Create your first form to start collecting submissions.": "Gönderim toplamaya başlamak için ilk formunuzu oluşturun.",
    Slug: "Slug",
    Fields: "Alanlar",
    Notify: "Bildir",
    off: "kapalı",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Yanıtlar nereye gidiyor",
    "Form sağlayıcıları yükleniyor…",
    "Yanıtlar bu sitenin gelen kutusuna kaydedilir.",
    "Yanıtlar formunuzun alanlarına göre denetlenir.",
    "İstenmeyen ileti koruması açık.",
    "Botlar ve tekrarlanan gönderimler engellenir. Varsayılan olarak bir ziyaretçi bir formu dakikada en fazla 5 kez ve açtıktan en erken 1 saniye sonra gönderebilir.",
    "Dışa aktardığınız sayfalar daha az korunabilir. Kendi yerleştirme kodunuzu yazıyorsanız kopyalanan HTML’deki gizli alanları koruyun.",
    "Bunu değiştirirseniz alanlarınız ve önceki yanıtlar korunur. Ardından bu formu gösteren her sayfayı yeniden yayımlayın.",
    "Bu form, form sağlayıcısı kapalı olduğu veya hata verdiği için yanıt toplayamıyor. Eklentisini Eklentiler bölümünden etkinleştirin veya başka bir sağlayıcı seçin. Kayıtlı seçiminiz korunur ve diğer değişiklikler yine kaydedilir.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Gönderimlere dön",
    "Submitted at": "Gönderim zamanı",
    "Schema hash": "Şema karması",
    "Technical details": "Teknik ayrıntılar",
    "Source IP": "Kaynak IP",
    "Delete submission": "Gönderimi sil",
    "Confirm delete": "Silmeyi onayla",
    "Delete permanently?": "Kalıcı olarak silinsin mi?",
    "This cannot be undone.": "Bu işlem geri alınamaz.",
    "It will disappear from this list. You can restore it from the Trash.": "Bu listeden kaybolacak. Çöp kutusundan geri yükleyebilirsiniz.",
    View: "Görüntüle",
    "Load more": "Daha fazla yükle",
    "Loading…": "Yükleniyor…",
    "No submissions yet.": "Henüz gönderim yok.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "tr": FIELD_SETTINGS_TRANSLATIONS } })["tr"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "tr": FORMS_LEAVE_GUARD_TRANSLATIONS } })["tr"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "tr": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["tr"],
};
