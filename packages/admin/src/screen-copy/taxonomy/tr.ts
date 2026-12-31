
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Henüz taksonomi yok",
    "Copy HTML embed": "HTML gömme kodunu kopyala",
    "Copied!": "Kopyalandı!",
    "Could not copy embed": "Gömme kodu kopyalanamadı",
    Content: "İçerik",
    "Categories & Tags": "Kategoriler ve Etiketler",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "İçeriği taksonomiler ve terimlerle düzenleyin — kategoriler, etiketler ve tanımladığınız herhangi bir özel hiyerarşi.",
    "New taxonomy": "Yeni taksonomi",
    "+ Add term": "+ Terim ekle",
    "New term in {name}": "{name} içinde yeni terim",
    "Term name": "Terim adı",
    "(top level)": "(en üst düzey)",
    "Add term": "Terim ekle",
    Hierarchical: "Hiyerarşik",
    "Create taxonomy": "Taksonomi oluştur",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Başka bir terimle birleştir",
    "Choose a term…": "Bir terim seçin…",
    "Planning…": "Planlanıyor…",
    "Plan merge": "Birleştirmeyi planla",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Bu, {count} çakışan içerik atamasını hedef terime taşıyacak ve",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "ile birleştirecektir. Onaylamak tek seferlik bir yürütme jetonu verir — henüz hiçbir şey birleştirilmedi.",
    "Confirming…": "Onaylanıyor…",
    "Confirm merge": "Birleştirmeyi onayla",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Onaylandı. Yürütme, terimleri şimdi birleştirir — bu işlem geri alınamaz.",
    "Merging…": "Birleştiriliyor…",
    "Execute merge": "Birleştirmeyi yürüt",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Üst",
    Version: "Sürüm",
    Rename: "Yeniden adlandır",
    "Delete term": "Terimi sil",
    "Delete taxonomy": "Taksonomiyi sil",
    "Move to trash?": "Çöp kutusuna taşınsın mı?",
    "Move to trash": "Çöp kutusuna taşı",
    'Move "{name}" to trash?': "\"{name}\" çöp kutusuna taşınsın mı?",
    'Move "{name}" and its terms to trash?': "\"{name}\" ve terimlerini çöp kutusuna taşınsın mı?",
    "No terms yet.": "Henüz terim yok.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Ad zorunludur.",
    "Failed to create taxonomy": "Taksonomi oluşturulamadı",
    "Failed to create term": "Terim oluşturulamadı",
    "Renamed.": "Yeniden adlandırıldı.",
    "Failed to rename term": "Terim yeniden adlandırılamadı",
    "failed to load taxonomies": "taksonomiler yüklenemedi",
    "Failed to delete term": "Terim silinemedi",
    "Failed to delete taxonomy": "Taksonomi silinemedi",
    "Failed to plan the merge": "Birleştirme planlanamadı",
    "Failed to confirm the merge": "Birleştirme onaylanamadı",
    "Failed to execute the merge": "Birleştirme yürütülemedi",
    "Actions for taxonomy \"{name}\"": "\"{name}\" taksonomisi için işlemler",
    "Actions for term \"{name}\"": "\"{name}\" terimi için işlemler",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Daha fazla gör", "Show less": "Daha az göster", "Search terms": "Terim ara" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Bir ad yazın, ardından Enter'a basın" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Uygun kategori ve etiketleri işaretleyip kaydedin.", "Save categories & tags": "Kategorileri ve etiketleri kaydet", "Categories & tags saved.": "Kategoriler ve etiketler kaydedildi.", "Failed to save categories & tags": "Kategoriler ve etiketler kaydedilemedi", "Loading categories & tags…": "Kategoriler ve etiketler yükleniyor…", "Failed to load categories & tags": "Kategoriler ve etiketler yüklenemedi" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
