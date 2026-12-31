
export const MENUS_LIST_I18N = {
    "Loading menus…": "Memuat menu…",
    "Build navigation menus for your theme's header and footer.":
      "Buat menu navigasi untuk header dan footer tema Anda.",
    Content: "Konten",
    Menus: "Menu",
    "Add New": "Tambah Baru",
    "No menus yet.": "Belum ada menu.",
    "Create your first menu to get started.": "Buat menu pertama Anda untuk memulai.",
    Actions: "Tindakan",
    "Move to trash?": "Pindahkan ke sampah?",
    "Move to trash": "Pindahkan ke sampah",
    'Move "{title}" to trash?': "Pindahkan \"{title}\" ke sampah?",
    "This item changed since you loaded it. Reload and try again.": "Item ini berubah sejak Anda memuatnya. Segarkan dan coba lagi.",
  };

export const MENUS_EDITOR_I18N = {
    "Loading menu…": "Memuat menu…",
    "Menu slug": "Slug menu",
    Back: "Kembali",
    "New menu": "Menu baru",
    "Edit menu": "Edit menu",
    "Build this menu's items and where each one links to.": "Buat item menu ini dan tentukan tautan masing-masing.",
    "Menu title": "Judul menu",
    URL: "URL",
    Route: "Rute",
    Entry: "Entri",
    Term: "Istilah",
    "+ child": "+ anak",
    "+ Add item": "+ Tambah item",
    "This menu changed while you were editing. Your edits are still here. Copy them before reloading.": "Menu ini berubah saat Anda menyuntingnya. Suntingan Anda masih ada di sini. Salin sebelum memuat ulang.",
    "This menu is no longer available. Copy your edits before leaving.": "Menu ini tidak lagi tersedia. Salin suntingan Anda sebelum keluar.",
    "failed to load menu": "gagal memuat menu",
    "Remove \"{label}\"? This will also remove {count} nested item.": "Hapus \"{label}\"? {count} item di dalamnya juga akan dihapus.",
    "Remove \"{label}\"? This will also remove {count} nested items.": "Hapus \"{label}\"? {count} item di dalamnya juga akan dihapus.",
    "this item": "item ini",
  };

export const MENUS_ITEM_FIELDS_I18N = {
    "Route name": "Nama rute",
    "route name": "nama rute",
    "Entry ID": "ID entri",
    "entry id": "id entri",
    "Term ID": "ID istilah",
    "term id": "id istilah",
    "Taxonomy": "Taksonomi",
    "taxonomy": "taksonomi",
    "Item label": "Label item",
    "Link type": "Jenis tautan",
    "Move up": "Pindahkan ke atas",
    "Move item up": "Pindahkan item ke atas",
    "Move down": "Pindahkan ke bawah",
    "Move item down": "Pindahkan item ke bawah",
    "Add child item": "Tambah item anak",
    "Remove item": "Hapus item",
    "Choose a parent": "Pilih induk",
    "Move to parent": "Pindahkan ke induk",
    "Move to top level": "Pindahkan ke level teratas",
  };

export const MENUS_ITEM_ADVANCED_I18N = {
    "Copy HTML embed": "Salin sematan HTML",
    Options: "Opsi",
    HTML: "HTML",
    "Menu HTML": "HTML menu",
    "Menu editor mode": "Mode editor menu",
    "Copied!": "Disalin!",
    "Could not copy embed": "Tidak dapat menyalin sematan",
    Advanced: "Lanjutan",
    "CSS class": "Kelas CSS",
    Icon: "Ikon",
    Description: "Deskripsi",
    "Link rel": "Atribut rel tautan",
    "Open in new tab": "Buka di tab baru",
  };

export const PAGE_LINK_COPY = ["Halaman","Pilih halaman…","Halaman belum diterbitkan"] as const;

export const copy = {
  ...MENUS_LIST_I18N,
  ...MENUS_EDITOR_I18N,
  ...MENUS_ITEM_FIELDS_I18N,
  ...MENUS_ITEM_ADVANCED_I18N,
  "Page": PAGE_LINK_COPY[0], "Choose a page…": PAGE_LINK_COPY[1], "Page not published": PAGE_LINK_COPY[2],
};
