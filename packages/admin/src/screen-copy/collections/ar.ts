
export const COLLECTIONS_LIST_I18N = {
    Content: "المحتوى",
    Collections: "المجموعات",
    "Content types you define, each with its own set of entries.":
      "أنواع المحتوى التي تحدّدها، ولكل نوع مجموعة إدخالات خاصة به.",
    "New content type": "نوع محتوى جديد",
    Key: "المفتاح",
    Fields: "الحقول",
    "Queryable fields": "الحقول القابلة للاستعلام",
    Entries: "الإدخالات",
    "Manage entries": "إدارة الإدخالات",
    "No Collections yet.": "لا توجد مجموعات بعد.",
    "Create your first content type to start adding entries.":
      "أنشئ أول نوع محتوى لديك لتبدأ بإضافة الإدخالات.",
    Deprecate: "وضع علامة قديم",
    Delete: "حذف نهائي",
    Reactivate: "إعادة التفعيل",
    "Deprecate content type": "وضع علامة منسوخ على نوع المحتوى",
    "Delete content type": "حذف نوع المحتوى نهائيًا",
    "Actions for content type \"{label}\"": "إجراءات لنوع المحتوى \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "الحقل",
    Required: "مطلوب",
    "Use for filtering and sorting": "استخدام للتصفية والترتيب",
    "Remove field": "إزالة الحقل",
    "Add field": "إضافة حقل",
    "Create content type": "إنشاء نوع محتوى",
    "Edit fields —": "تعديل الحقول —",
    "Save fields": "حفظ الحقول",
    "Edit fields": "تعديل الحقول",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "جميع إدخالات \"{label}\" في هذه المجموعة.",
    "New entry": "إدخال جديد",
    "No entries yet in {label}.": "لا توجد إدخالات بعد في {label}.",
    "Edit {label} entry": "تعديل إدخال {label}",
    "New {label} entry": "إدخال {label} جديد",
    "Update this entry's title, fields, and body.": "حدِّث عنوان هذا الإدخال وحقوله ومحتواه.",
    "Entry title": "عنوان الإدخال",
    Publish: "نشر",
    Unpublish: "إلغاء النشر",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "تعذّر تحميل الإدخالات",
    "failed to load content types": "تعذّر تحميل أنواع المحتوى",
    "failed to load entry": "تعذّر تحميل الإدخال",
    "save failed": "تعذّر الحفظ",
    "Fix the invalid JSON before saving.": "أصلح JSON غير الصالح قبل الحفظ.",
    "Failed to create content type": "تعذّر إنشاء نوع المحتوى",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "يجب أن يبدأ المفتاح بحرف صغير وأن يحتوي فقط على أحرف صغيرة وأرقام وشرطات سفلية (بحد أقصى 64 حرفًا).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "يجب أن يبدأ اسم الحقل بحرف صغير وأن يحتوي فقط على أحرف صغيرة وأرقام وشرطات سفلية.",
    "Label is required.": "التسمية مطلوبة.",
    "At least one field is required.": "يلزم حقل واحد على الأقل.",
    "Failed to update fields": "تعذّر تحديث الحقول",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "التضمين", "Copy embed code": "نسخ كود التضمين", Copied: "تم النسخ" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "جارٍ تحميل الإدخالات…", 'Unknown content type "{contentTypeKey}".': 'نوع المحتوى "{contentTypeKey}" غير معروف.', "Entry slug": "المعرّف النصي للإدخال", "Loading entry…": "جارٍ تحميل الإدخال…", "Entry not found.": "لم يتم العثور على الإدخال.", Formatting: "التنسيق", "Choose only the fields you need to filter or sort by.": "اختر فقط الحقول التي تحتاجها للتصفية أو الترتيب.", "e.g. {example}": "مثلًا: {example}", "e.g. Recipe": "مثال: وصفة", "Remove this field from the new content type": "إزالة هذا الحقل من نوع المحتوى الجديد", "Remove this field from this content type": "إزالة هذا الحقل من نوع المحتوى هذا", "Loading content types…": "جارٍ تحميل أنواع المحتوى…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
