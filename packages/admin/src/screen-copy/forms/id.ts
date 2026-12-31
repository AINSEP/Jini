import * as keys from "./keys.js";
import { indexAlignedTranslations } from "../../screens/forms/index-aligned-translations.js";

export const FORMS_ATTRIBUTES_EXPLAINER_I18N = { Attribute: "Atribut", "e.g. Enter your work email": "misalnya Masukkan email kerja Anda", "Existing fields cannot be removed once created": "Bidang yang sudah ada tidak dapat dihapus setelah dibuat", "Loading submission…": "Memuat kiriman…", "Loading submissions…": "Memuat kiriman…", "Form sections": "Bagian formulir", "Loading form…": "Memuat formulir…", "Loading forms…": "Memuat formulir…" };

export const FORMS_EDITOR_CHROME_I18N = {
    "Unknown field": "Bidang tidak dikenal",

    "Created / Updated": "Dibuat / Diperbarui",
    "Created {created} · Updated {updated}": "Dibuat {created} · Diperbarui {updated}",
    "Created {date}": "Dibuat {date}",
    "Updated {date}": "Diperbarui {date}",
    "Builder": "Pembuat",
    "HTML": "HTML",
    "Form authoring mode": "Mode penyusunan formulir",
    "Form HTML": "HTML formulir",
    "Copy HTML embed": "Salin sematan HTML",
    "Copied!": "Disalin!",
    "Could not copy embed": "Tidak dapat menyalin sematan",
    "Send": "Kirim",
  };

export const FORMS_EDITOR_I18N = {
    "This form changed since you opened it. Reload it to see the latest version.": "Formulir ini berubah sejak Anda membukanya. Muat ulang untuk melihat versi terbaru.",
    "Reload form": "Muat ulang formulir",
    "Reloading discards your unsaved changes.": "Memuat ulang akan membuang perubahan Anda yang belum disimpan.",
    "Create form": "Buat formulir",
    Form: "Formulir",
    "Configure a new form's fields.": "Konfigurasikan bidang formulir baru.",
    "Configure this form's fields, or review its submissions.": "Konfigurasikan bidang formulir ini, atau tinjau kirimannya.",
    Submissions: "Kiriman",
    "Back to forms": "Kembali ke formulir",
    "Actions for form \"{name}\"": "Tindakan untuk formulir \"{name}\"",
  };

export const FORMS_FIELD_EDITOR_I18N = {
    "Move to trash?": "Pindahkan ke sampah?",
    "Move to trash": "Pindahkan ke sampah",
    Move: "Pindahkan",
    "to trash? It will disappear from the site and from this list.": "ke sampah? Ini akan hilang dari situs dan dari daftar ini.",
    "Field attributes —": "Atribut bidang —",
    "CSS classes": "Kelas CSS",
    "HTML attributes": "Atribut HTML",
    Value: "Nilai",
    Remove: "Hapus",
    "Add attribute": "Tambah atribut",
    ID: "ID",
    Type: "Jenis",
    Req: "Wajib",
    "Max length": "Panjang maks.",
    "Add field": "Tambah bidang",
  };

export const FIELD_SETTINGS_TRANSLATIONS = [
    "Teks pendek", "Paragraf", "Email", "Telepon", "Alamat situs", "Angka", "Penggeser", "Tanggal", "Waktu", "Tanggal dan waktu",
    "Dropdown", "Daftar pilihan ganda", "Tombol radio", "Kotak centang", "Kotak-kotak centang", "Sakelar", "Unggah file", "Nilai tersembunyi",
    "Teks", "Pilihan", "Angka dan tanggal", "Lainnya",
    "Pengaturan bidang —", "Pengaturan bidang \"{name}\"", "Kelas CSS dan atribut HTML", "Wajib", "Pengaturan", "Teks petunjuk",
    "Teks bantuan", "Ditampilkan di bawah bidang dan dibacakan pembaca layar.", "Opsi",
    "Label adalah yang dilihat pengunjung. Nilai adalah yang disimpan kiriman; nilai mengikuti label sampai Anda mengubahnya.",
    "Label opsi {n}", "Nilai opsi {n}", "Opsi {n} dipilih secara default", "Pindahkan opsi {n} ke atas", "Pindahkan opsi {n} ke bawah", "Hapus opsi {n}", "Tambah opsi",
    "Default", "Dicentang secara default", "Tidak ada", "Panjang", "Panjang minimum", "Min", "Maks", "Pola",
    "Opsional. Seluruh jawaban harus cocok, mis. [0-9]+ untuk angka saja. Grup, | dan pengulangan lebih dari sekali tidak didukung.",
    "Rentang", "Langkah", "File", "Biarkan semua tidak dicentang untuk menerima semua jenis aman: gambar, video, dan PDF.", "Gambar", "Video", "PDF", "Ukuran maks (MB)",
    "Panjang harus bilangan bulat.", "Minimum tidak boleh melebihi maksimum.", "Pola itu tidak didukung.", "Masukkan angka untuk min, maks, dan langkah.",
    "Langkah harus lebih dari 0.", "Tambahkan setidaknya satu opsi.", "Setiap opsi memerlukan label dan nilai unik.", "Nilai default harus berupa angka.", "Ukuran maks adalah 10 MB.",
  ];

export const FORMS_LEAVE_GUARD_TRANSLATIONS = ["Buang perubahan yang belum disimpan?", "Perubahan pada formulir ini belum disimpan.", "Buang perubahan", "Lanjutkan mengedit",
    "Kelas tidak dibatasi, mis. Tailwind md:col-span-2. Nama atribut harus aria-*, data-* atau atribut tata letak yang aman; penangan peristiwa seperti onclick ditolak."];

export const FORMS_LIST_I18N = {
    Back: "Kembali",
    Content: "Konten",
    Forms: "Formulir",
    "Manage the forms embedded across the site and their submissions.":
      "Kelola formulir yang disematkan di seluruh situs beserta kiriman datanya.",
    "New form": "Formulir baru",
    "No forms yet.": "Belum ada formulir.",
    "Create your first form to start collecting submissions.": "Buat formulir pertama Anda untuk mulai mengumpulkan kiriman.",
    Slug: "Slug",
    Fields: "Bidang",
    Notify: "Beritahu",
    off: "nonaktif",
  };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS = [
    "Ke mana jawaban dikirim",
    "Memuat penyedia formulir…",
    "Jawaban disimpan di kotak masuk situs ini.",
    "Jawaban diperiksa sesuai bidang formulir Anda.",
    "Perlindungan spam aktif.",
    "Bot dan kiriman berulang diblokir. Secara default, pengunjung dapat mengirim formulir hingga 5 kali per menit, dan paling cepat 1 detik setelah membukanya.",
    "Halaman yang Anda ekspor mungkin kurang terlindungi. Jika Anda menulis kode sematan sendiri, pertahankan bidang tersembunyi dari HTML yang disalin.",
    "Jika Anda mengubah ini, bidang dan jawaban sebelumnya tetap disimpan. Lalu terbitkan ulang setiap halaman yang menampilkan formulir ini.",
    "Formulir ini tidak dapat menerima jawaban karena penyedia formulirnya nonaktif atau gagal. Aktifkan pluginnya di Plugins, atau pilih penyedia formulir lain. Pilihan yang tersimpan tetap ada, dan perubahan lain tetap disimpan.",
  ];

export const FORMS_SUBMISSIONS_I18N = {
    "Back to submissions": "Kembali ke kiriman",
    "Submitted at": "Dikirim pada",
    "Schema hash": "Hash skema",
    "Technical details": "Detail teknis",
    "Source IP": "IP sumber",
    "Delete submission": "Hapus kiriman",
    "Confirm delete": "Konfirmasi hapus",
    "Delete permanently?": "Hapus permanen?",
    "This cannot be undone.": "Tindakan ini tidak dapat dibatalkan.",
    "It will disappear from this list. You can restore it from the Trash.": "Ini akan hilang dari daftar ini. Anda dapat memulihkannya dari Sampah.",
    View: "Lihat",
    "Load more": "Muat lebih banyak",
    "Loading…": "Memuat…",
    "No submissions yet.": "Belum ada kiriman.",
  };

export const copy = {
  ...FORMS_EDITOR_CHROME_I18N,
  ...FORMS_LIST_I18N,
  ...FORMS_FIELD_EDITOR_I18N,
  ...FORMS_SUBMISSIONS_I18N,
  ...FORMS_EDITOR_I18N,
  ...FORMS_ATTRIBUTES_EXPLAINER_I18N,
  ...indexAlignedTranslations({ keys: keys.FIELD_SETTINGS_KEYS, translations: { "id": FIELD_SETTINGS_TRANSLATIONS } })["id"],
  ...indexAlignedTranslations({ keys: keys.FORMS_LEAVE_GUARD_KEYS, translations: { "id": FORMS_LEAVE_GUARD_TRANSLATIONS } })["id"],
  ...indexAlignedTranslations({ keys: keys.FORMS_PROVIDER_SETTINGS_KEYS, translations: { "id": FORMS_PROVIDER_SETTINGS_TRANSLATIONS } })["id"],
};
