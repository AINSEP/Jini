
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "Belum ada taksonomi",
    "Copy HTML embed": "Salin sematan HTML",
    "Copied!": "Disalin!",
    "Could not copy embed": "Tidak dapat menyalin sematan",
    Content: "Konten",
    "Categories & Tags": "Kategori & Tag",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "Atur konten dengan taksonomi dan istilah — kategori, tag, dan hierarki khusus apa pun yang Anda tentukan.",
    "New taxonomy": "Taksonomi baru",
    "+ Add term": "+ Tambah istilah",
    "New term in {name}": "Istilah baru di {name}",
    "Term name": "Nama istilah",
    "(top level)": "(tingkat atas)",
    "Add term": "Tambah istilah",
    Hierarchical: "Hierarkis",
    "Create taxonomy": "Buat taksonomi",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "Gabungkan ke istilah lain",
    "Choose a term…": "Pilih istilah…",
    "Planning…": "Merencanakan…",
    "Plan merge": "Rencanakan penggabungan",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "Ini akan memindahkan {count} penetapan konten yang tumpang tindih ke istilah target dan menggabungkan",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "ke dalamnya. Mengonfirmasi akan menerbitkan token eksekusi sekali pakai — belum ada yang digabungkan.",
    "Confirming…": "Mengonfirmasi…",
    "Confirm merge": "Konfirmasi penggabungan",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "Dikonfirmasi. Menjalankan akan menggabungkan istilah sekarang — ini tidak dapat dibatalkan.",
    "Merging…": "Menggabungkan…",
    "Execute merge": "Jalankan penggabungan",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "Induk",
    Version: "Versi",
    Rename: "Ganti nama",
    "Delete term": "Hapus istilah",
    "Delete taxonomy": "Hapus taksonomi",
    "Move to trash?": "Pindahkan ke sampah?",
    "Move to trash": "Pindahkan ke sampah",
    'Move "{name}" to trash?': "Pindahkan \"{name}\" ke sampah?",
    'Move "{name}" and its terms to trash?': "Pindahkan \"{name}\" beserta istilahnya ke sampah?",
    "No terms yet.": "Belum ada istilah.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "Nama wajib diisi.",
    "Failed to create taxonomy": "Gagal membuat taksonomi",
    "Failed to create term": "Gagal membuat istilah",
    "Renamed.": "Nama diubah.",
    "Failed to rename term": "Gagal mengganti nama istilah",
    "failed to load taxonomies": "gagal memuat taksonomi",
    "Failed to delete term": "Gagal menghapus istilah",
    "Failed to delete taxonomy": "Gagal menghapus taksonomi",
    "Failed to plan the merge": "Gagal merencanakan penggabungan",
    "Failed to confirm the merge": "Gagal mengonfirmasi penggabungan",
    "Failed to execute the merge": "Gagal menjalankan penggabungan",
    "Actions for taxonomy \"{name}\"": "Tindakan untuk taksonomi \"{name}\"",
    "Actions for term \"{name}\"": "Tindakan untuk istilah \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "Lihat lainnya", "Show less": "Tampilkan lebih sedikit", "Search terms": "Cari istilah" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "Ketik nama, lalu tekan Enter" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "Centang kategori dan tag yang sesuai, lalu simpan.", "Save categories & tags": "Simpan kategori & tag", "Categories & tags saved.": "Kategori & tag disimpan.", "Failed to save categories & tags": "Gagal menyimpan kategori & tag", "Loading categories & tags…": "Memuat kategori & tag…", "Failed to load categories & tags": "Gagal memuat kategori & tag" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
