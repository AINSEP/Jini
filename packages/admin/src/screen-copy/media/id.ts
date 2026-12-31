
export const MEDIA_ADDONS_I18N = {
    Close: "Tutup", "Previous asset": "Aset sebelumnya", "Next asset": "Aset berikutnya", Media: "Media", "Loading media…": "Memuat media…", "Remote image URL": "URL gambar jarak jauh", "Import from URL": "Impor dari URL", "Importing…": "Mengimpor…", "Imported image alt text (optional)": "Teks alternatif gambar impor (opsional)", "Could not import media.": "Tidak dapat mengimpor media.",
    "Created by": "Dibuat oleh", Unknown: "Tidak diketahui", Provider: "Penyedia", Model: "Model", "Upload image": "Unggah gambar", Import: "Impor", "Enter an https:// image URL.": "Masukkan URL gambar https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "Item yang dipindahkan ke Sampah sekarang dihapus permanen setelah {days} hari. Item yang dibuang sebelumnya tetap mengikuti tanggal pada barisnya.", "Kept until deleted": "Disimpan sampai dihapus", "{days} days left": "{days} hari lagi", "Trash is empty.": "Sampah kosong.", "Media you trash appears here.": "Media yang Anda buang muncul di sini.", Restore: "Pulihkan", "failed to restore": "gagal memulihkan", "Long image": "Gambar panjang",
    "That media item wasn't found.": "Item media itu tidak ditemukan.", "Extra large": "Ekstra besar", "Size": "Ukuran", "Small": "Kecil", "Medium": "Sedang", "Large": "Besar", "Upload video": "Unggah video", "Upload image or video": "Unggah gambar atau video",
    "Video captions": "Teks video", "WebVTT file": "File WebVTT", "No captions": "Tanpa teks", "Could not load caption files.": "Tidak dapat memuat file teks video.", "Caption language": "Bahasa teks", "Caption label": "Label teks", "This file is too large to upload here. The limit is {limit} MiB.": "File ini terlalu besar untuk diunggah di sini. Batasnya {limit} MiB.", "more media could not be loaded": "media lainnya tidak dapat dimuat",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "Hapus permanen?",
    "Delete permanently": "Hapus permanen",
    "Permanently delete": "Hapus permanen",
    "This cannot be undone.": "Tindakan ini tidak dapat dibatalkan.",
    "Close editing": "Tutup pengeditan",
    "Edit metadata": "Edit metadata",
    Trash: "Sampah",
    Edit: "Edit",
    Replace: "Ganti",
    Remove: "Hapus",
    "Media unavailable": "Media tidak tersedia",
    "Broken media reference": "Referensi media rusak",
    "Edit this instance": "Edit instans ini",
    "Actions for \"{title}\"": "Tindakan untuk \"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "Mengedit",
    Title: "Judul",
    Alt: "Alt",
    Slug: "Slug",
    Caption: "Keterangan",
    Credit: "Kredit",
    "Width (px)": "Lebar (px)",
    "Height (px)": "Tinggi (px)",
    "CSS class (optional)": "Kelas CSS (opsional)",
    "File URL": "URL File",
    "Embed code": "Kode sematan",
    sha256: "sha256",
    Copied: "Disalin",
    Copy: "Salin",
    "Saving…": "Menyimpan…",
    Save: "Simpan",
    Cancel: "Batal",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "Pilih {title}",
    "{count} selected": "{count} dipilih",
    "Move to Trash": "Pindahkan ke Sampah",
    "failed to load media": "gagal memuat media",
    "upload failed": "gagal mengunggah",
    "delete failed": "gagal menghapus",
    "failed to save media metadata": "gagal menyimpan metadata media",
    "Drop the file to upload": "Lepaskan file untuk mengunggah",
    "This file type can't be uploaded here.": "Jenis file ini tidak dapat diunggah di sini.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "Atribut HTML (opsional)",
    "Event handler attributes like '{attribute}' are not allowed.": "Atribut event handler seperti '{attribute}' tidak diizinkan.",
    "'{attribute}' cannot use a javascript: value.": "'{attribute}' tidak boleh menggunakan nilai javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "'{attribute}' tidak boleh menggunakan nilai gaya yang tidak aman.",
    "Could not parse HTML attributes near '{fragment}'.": "Tidak dapat mengurai atribut HTML di dekat '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' bukan atribut HTML yang diizinkan.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "Konten",
    "Upload and manage image and video assets used across the site.":
      "Unggah dan kelola aset gambar dan video yang digunakan di seluruh situs.",
    All: "Semua",
    Images: "Gambar",
    Videos: "Video",
    "External Providers": "Penyedia Eksternal",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "Belum ada gambar.",
    "No videos yet.": "Belum ada video.",
    "Uploaded images appear here once you add them.": "Gambar yang diunggah akan muncul di sini.",
    "Uploaded videos appear here once you add them.": "Video yang diunggah akan muncul di sini.",
    "Some items have no detected type and aren't shown in this tab.": "Beberapa item tidak memiliki tipe yang terdeteksi dan tidak ditampilkan di tab ini.",
    "You can find them on the All tab.": "Anda dapat menemukannya di tab Semua.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "Urutkan berdasarkan",
    "Created (newest first)": "Dibuat (terbaru dahulu)",
    "Alphabetical (A–Z)": "Abjad (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "Sunting \"{title}\"",
    "View \"{title}\" larger": "Lihat \"{title}\" lebih besar",
    "native": "ukuran asli",
    "failed to read file": "gagal membaca file",
    "File to upload": "File yang akan diunggah",
    "Choose file": "Pilih file",
    "No file chosen": "Tidak ada file yang dipilih",
    "Alt text (optional)": "Teks alternatif (opsional)",
    "Uploading…": "Mengunggah…",
    Upload: "Unggah",
    "No media uploaded yet.": "Belum ada media yang diunggah.",
    "Use Upload image above to add your first file.": "Gunakan Unggah gambar di atas untuk menambahkan file pertama Anda.",
    "Preview not available": "Pratinjau tidak tersedia",
    "Untitled asset": "Aset tanpa judul",
    "Download original": "Unduh asli",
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
