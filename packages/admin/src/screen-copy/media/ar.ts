
export const MEDIA_ADDONS_I18N = {
    Close: "إغلاق", "Previous asset": "الأصل السابق", "Next asset": "الأصل التالي", Media: "الوسائط", "Loading media…": "جارٍ تحميل الوسائط…", "Remote image URL": "رابط الصورة البعيدة", "Import from URL": "استيراد من رابط", "Importing…": "جارٍ الاستيراد…", "Imported image alt text (optional)": "النص البديل للصورة المستوردة (اختياري)", "Could not import media.": "تعذر استيراد الوسائط.",
    "Created by": "أنشأه", Unknown: "غير معروف", Provider: "المزوّد", Model: "النموذج", "Upload image": "رفع صورة", Import: "استيراد", "Enter an https:// image URL.": "أدخل رابط صورة يبدأ بـ https://.",
    "Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.": "تُحذف العناصر المنقولة الآن إلى سلة المهملات نهائيًا بعد {days} يومًا. تحتفظ العناصر السابقة بالتاريخ المعروض في صفها.", "Kept until deleted": "يُحتفظ به حتى يتم حذفه", "{days} days left": "متبقٍ {days} يومًا", "Trash is empty.": "سلة المهملات فارغة.", "Media you trash appears here.": "تظهر هنا الوسائط التي تنقلها إلى سلة المهملات.", Restore: "استعادة", "failed to restore": "تعذّرت الاستعادة", "Long image": "صورة طويلة",
    "That media item wasn't found.": "لم يتم العثور على عنصر الوسائط هذا.", "Extra large": "كبير جدًا", "Size": "الحجم", "Small": "صغير", "Medium": "متوسط", "Large": "كبير", "Upload video": "رفع فيديو", "Upload image or video": "رفع صورة أو فيديو",
    "Video captions": "ترجمة الفيديو", "WebVTT file": "ملف WebVTT", "No captions": "بلا ترجمة", "Could not load caption files.": "تعذّر تحميل ملفات الترجمة.", "Caption language": "لغة الترجمة", "Caption label": "تسمية الترجمة", "This file is too large to upload here. The limit is {limit} MiB.": "هذا الملف أكبر من أن يُرفع هنا. الحد الأقصى {limit} MiB.", "more media could not be loaded": "تعذّر تحميل المزيد من الوسائط",
  };

export const MEDIA_DIALOGS_BASE_I18N = {
    "Delete permanently?": "حذف نهائي؟",
    "Delete permanently": "حذف نهائي",
    "Permanently delete": "حذف نهائي",
    "This cannot be undone.": "لا يمكن التراجع عن هذا الإجراء.",
    "Close editing": "إغلاق التعديل",
    "Edit metadata": "تعديل البيانات الوصفية",
    Trash: "سلة المهملات",
    Edit: "تحرير",
    Replace: "استبدال",
    Remove: "إزالة",
    "Media unavailable": "الوسائط غير متاحة",
    "Broken media reference": "مرجع وسائط معطّل",
    "Edit this instance": "تحرير هذا المثيل",
    "Actions for \"{title}\"": "إجراءات لـ\"{title}\"",
  };

export const MEDIA_EDIT_PANEL_I18N = {
    Editing: "التعديل",
    Title: "العنوان",
    Alt: "النص البديل",
    Slug: "الرابط المختصر",
    Caption: "التسمية التوضيحية",
    Credit: "الاعتماد",
    "Width (px)": "العرض (بكسل)",
    "Height (px)": "الارتفاع (بكسل)",
    "CSS class (optional)": "فئة CSS (اختياري)",
    "File URL": "رابط الملف",
    "Embed code": "كود التضمين",
    sha256: "sha256",
    Copied: "تم النسخ",
    Copy: "نسخ",
    "Saving…": "جارٍ الحفظ…",
    Save: "حفظ",
    Cancel: "إلغاء",
  };

export const MEDIA_HOOKS_I18N = {
    "Select {title}": "تحديد {title}",
    "{count} selected": "تم تحديد {count}",
    "Move to Trash": "نقل إلى سلة المهملات",
    "failed to load media": "تعذّر تحميل الوسائط",
    "upload failed": "فشل الرفع",
    "delete failed": "فشل الحذف",
    "failed to save media metadata": "تعذّر حفظ البيانات الوصفية للوسائط",
    "Drop the file to upload": "أفلِت الملف لرفعه",
    "This file type can't be uploaded here.": "لا يمكن رفع هذا النوع من الملفات هنا.",
  };

export const MEDIA_HTML_ATTRIBUTES_I18N = {
    "HTML attributes (optional)": "سمات HTML (اختياري)",
    "Event handler attributes like '{attribute}' are not allowed.": "سمات معالج الأحداث مثل '{attribute}' غير مسموح بها.",
    "'{attribute}' cannot use a javascript: value.": "لا يمكن لـ '{attribute}' استخدام قيمة javascript:.",
    "'{attribute}' cannot use an unsafe style value.": "لا يمكن لـ '{attribute}' استخدام قيمة تنسيق غير آمنة.",
    "Could not parse HTML attributes near '{fragment}'.": "تعذّر تحليل سمات HTML بالقرب من '{fragment}'.",
    "'{attribute}' is not an allowed HTML attribute.": "'{attribute}' ليست سمة HTML مسموحًا بها.",
  };

export const MEDIA_LIBRARY_I18N = {
    Content: "المحتوى",
    "Upload and manage image and video assets used across the site.":
      "ارفع وأدر أصول الصور والفيديو المستخدمة في جميع أنحاء الموقع.",
    All: "الكل",
    Images: "الصور",
    Videos: "مقاطع الفيديو",
    "External Providers": "المزودون الخارجيون",
    // Type-filter tabs (`rules.ts`'s `filterMediaByTab`)
    "No images yet.": "لا توجد صور بعد.",
    "No videos yet.": "لا توجد مقاطع فيديو بعد.",
    "Uploaded images appear here once you add them.": "ستظهر الصور المرفوعة هنا.",
    "Uploaded videos appear here once you add them.": "ستظهر مقاطع الفيديو المرفوعة هنا.",
    "Some items have no detected type and aren't shown in this tab.": "بعض العناصر لم يتم التعرف على نوعها ولا تظهر في هذه التبويبة.",
    "You can find them on the All tab.": "يمكنك العثور عليها في تبويبة الكل.",
    // Order-by control (rules.ts's sortMediaByOrder)
    "Order by": "الترتيب حسب",
    "Created (newest first)": "الإنشاء (الأحدث أولاً)",
    "Alphabetical (A–Z)": "أبجديًا (A–Z)",
  };

export const MEDIA_TOOLBAR_BASE_I18N = {
    "Edit \"{title}\"": "تعديل «{title}»",
    "View \"{title}\" larger": "عرض «{title}» بحجم أكبر",
    "native": "الحجم الأصلي",
    "failed to read file": "تعذّرت قراءة الملف",
    "File to upload": "الملف المراد رفعه",
    "Choose file": "اختر ملفًا",
    "No file chosen": "لم يتم اختيار ملف",
    "Alt text (optional)": "النص البديل (اختياري)",
    "Uploading…": "جارٍ الرفع…",
    Upload: "رفع",
    "No media uploaded yet.": "لم يتم رفع أي وسائط بعد.",
    "Use Upload image above to add your first file.": "استخدم «رفع صورة» أعلاه لإضافة أول ملف.",
    "Preview not available": "المعاينة غير متاحة",
    "Untitled asset": "أصل بلا عنوان",
    "Download original": "تنزيل الأصل",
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
