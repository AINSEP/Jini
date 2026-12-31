
export const COLLECTIONS_LIST_I18N = {
    Content: "Konten",
    Collections: "Koleksi",
    "Content types you define, each with its own set of entries.":
      "Jenis konten yang Anda tentukan, masing-masing dengan kumpulan entrinya sendiri.",
    "New content type": "Jenis konten baru",
    Key: "Kunci",
    Fields: "Bidang",
    "Queryable fields": "Bidang yang dapat dikueri",
    Entries: "Entri",
    "Manage entries": "Kelola entri",
    "No Collections yet.": "Belum ada Koleksi.",
    "Create your first content type to start adding entries.":
      "Buat jenis konten pertama Anda untuk mulai menambahkan entri.",
    Deprecate: "Tandai usang",
    Delete: "Hapus permanen",
    Reactivate: "Aktifkan kembali",
    "Deprecate content type": "Tandai jenis konten sebagai usang",
    "Delete content type": "Hapus jenis konten secara permanen",
    "Actions for content type \"{label}\"": "Tindakan untuk jenis konten \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "Bidang",
    Required: "Wajib",
    "Use for filtering and sorting": "Gunakan untuk memfilter dan mengurutkan",
    "Remove field": "Hapus bidang",
    "Add field": "Tambah bidang",
    "Create content type": "Buat jenis konten",
    "Edit fields —": "Edit bidang —",
    "Save fields": "Simpan bidang",
    "Edit fields": "Edit bidang",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "Semua entri \"{label}\" di koleksi ini.",
    "New entry": "Entri baru",
    "No entries yet in {label}.": "Belum ada entri di {label}.",
    "Edit {label} entry": "Edit entri {label}",
    "New {label} entry": "Entri {label} baru",
    "Update this entry's title, fields, and body.": "Perbarui judul, bidang, dan isi entri ini.",
    "Entry title": "Judul entri",
    Publish: "Publikasikan",
    Unpublish: "Batalkan publikasi",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "gagal memuat entri",
    "failed to load content types": "gagal memuat jenis konten",
    "failed to load entry": "gagal memuat entri",
    "save failed": "gagal menyimpan",
    "Fix the invalid JSON before saving.": "Perbaiki JSON yang tidak valid sebelum menyimpan.",
    "Failed to create content type": "Gagal membuat jenis konten",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "Kunci harus diawali huruf kecil dan hanya boleh berisi huruf kecil, angka, dan garis bawah (maks. 64 karakter).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "Nama bidang harus diawali huruf kecil dan hanya boleh berisi huruf kecil, angka, dan garis bawah.",
    "Label is required.": "Label wajib diisi.",
    "At least one field is required.": "Setidaknya satu bidang wajib diisi.",
    "Failed to update fields": "Gagal memperbarui bidang",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "Sematkan", "Copy embed code": "Salin kode sematan", Copied: "Disalin" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "Memuat entri…", 'Unknown content type "{contentTypeKey}".': 'Jenis konten "{contentTypeKey}" tidak dikenal.', "Entry slug": "Slug entri", "Loading entry…": "Memuat entri…", "Entry not found.": "Entri tidak ditemukan.", Formatting: "Pemformatan", "Choose only the fields you need to filter or sort by.": "Pilih hanya bidang yang diperlukan untuk memfilter atau mengurutkan.", "e.g. {example}": "misalnya {example}", "e.g. Recipe": "misalnya Resep", "Remove this field from the new content type": "Hapus bidang ini dari jenis konten baru", "Remove this field from this content type": "Hapus bidang ini dari jenis konten ini", "Loading content types…": "Memuat jenis konten…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
