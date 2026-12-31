
export const MENUS_LIST_I18N = {
    "Loading menus…": "Menüler yükleniyor…",
    "Build navigation menus for your theme's header and footer.":
      "Temanızın üst ve alt bilgi alanları için gezinme menüleri oluşturun.",
    Content: "İçerik",
    Menus: "Menüler",
    "Add New": "Yeni ekle",
    "No menus yet.": "Henüz menü yok.",
    "Create your first menu to get started.": "Başlamak için ilk menünüzü oluşturun.",
    Actions: "İşlemler",
    "Move to trash?": "Çöp kutusuna taşınsın mı?",
    "Move to trash": "Çöp kutusuna taşı",
    'Move "{title}" to trash?': "\"{title}\" çöp kutusuna taşınsın mı?",
    "This item changed since you loaded it. Reload and try again.": "Bu öğe yüklendiğinden beri değişti. Yenileyip tekrar deneyin.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Menü yükleniyor…",
    "Menu slug": "Menü URL adı",
    Back: "Geri",
    "New menu": "Yeni menü",
    "Edit menu": "Menüyü düzenle",
    "Build this menu's items and where each one links to.":
      "Bu menünün öğelerini ve her birinin bağlantı hedefini oluşturun.",
    "Menu title": "Menü başlığı",
    URL: "URL",
    Route: "Rota",
    Entry: "Giriş",
    Term: "Terim",
    "+ child": "+ alt öğe",
    "+ Add item": "+ Öğe ekle",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Siz düzenlerken bu menü değişti. Düzenlemeleriniz hâlâ burada. Yeniden yüklemeden önce kopyalayın.",
    "This menu is no longer available. Copy your edits before leaving.": "Bu menü artık kullanılamıyor. Ayrılmadan önce düzenlemelerinizi kopyalayın.",
    "failed to load menu": "menü yüklenemedi",
    "Remove \"{label}\"? This will also remove {count} nested item.": "\"{label}\" kaldırılsın mı? İç içe {count} öğe de kaldırılacak.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "\"{label}\" kaldırılsın mı? İç içe {count} öğe de kaldırılacak.",
    "this item": "bu öğe",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Rota adı",
    "route name": "rota adı",
    "Entry ID": "Kayıt kimliği",
    "entry id": "kayıt kimliği",
    "Term ID": "Terim kimliği",
    "term id": "terim kimliği",
    "Taxonomy": "Taksonomi",
    "taxonomy": "taksonomi",
    "Item label": "Öğe etiketi",
    "Link type": "Bağlantı türü",
    "Move up": "Yukarı taşı",
    "Move item up": "Öğeyi yukarı taşı",
    "Move down": "Aşağı taşı",
    "Move item down": "Öğeyi aşağı taşı",
    "Add child item": "Alt öğe ekle",
    "Remove item": "Öğeyi kaldır",
    "Choose a parent": "Üst öğe seçin",
    "Move to parent": "Üst öğenin altına taşı",
    "Move to top level": "En üst düzeye taşı",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "HTML gömme kodunu kopyala",
    Options: "Seçenekler",
    HTML: "HTML",
    "Menu HTML": "Menü HTML'i",
    "Menu editor mode": "Menü düzenleyici modu",
    "Copied!": "Kopyalandı!",
    "Could not copy embed": "Gömme kodu kopyalanamadı",
    Advanced: "Gelişmiş",
    "CSS class": "CSS sınıfı",
    Icon: "Simge",
    Description: "Açıklama",
    "Link rel": "Bağlantı rel özniteliği",
    "Open in new tab": "Yeni sekmede aç",
  };

export const PAGE_LINK_COPY = ["Sayfa","Bir sayfa seçin…","Sayfa yayımlanmamış"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
