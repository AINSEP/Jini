
export const COLLECTIONS_LIST_I18N = {
    Content: "محتوا",
    Collections: "مجموعه‌ها",
    "Content types you define, each with its own set of entries.":
      "انواع محتوایی که شما تعریف می‌کنید، هرکدام با مجموعه‌ای از ورودی‌های خاص خود.",
    "New content type": "نوع محتوای جدید",
    Key: "کلید",
    Fields: "فیلدها",
    "Queryable fields": "فیلدهای قابل جستجو",
    Entries: "ورودی‌ها",
    "Manage entries": "مدیریت ورودی‌ها",
    "No Collections yet.": "هنوز مجموعه‌ای وجود ندارد.",
    "Create your first content type to start adding entries.":
      "اولین نوع محتوای خود را ایجاد کنید تا افزودن ورودی‌ها را شروع کنید.",
    Deprecate: "علامت‌گذاری به‌عنوان منسوخ",
    Delete: "حذف دائمی",
    Reactivate: "فعال‌سازی مجدد",
    "Deprecate content type": "منسوخ کردن نوع محتوا",
    "Delete content type": "حذف دائمی نوع محتوا",
    "Actions for content type \"{label}\"": "عملیات مربوط به نوع محتوای \"{label}\"",
  };

export const COLLECTIONS_DIALOGS_I18N = {
    Field: "فیلد",
    Required: "اجباری",
    "Use for filtering and sorting": "استفاده برای فیلتر و مرتب‌سازی",
    "Remove field": "حذف فیلد",
    "Add field": "افزودن فیلد",
    "Create content type": "ایجاد نوع محتوا",
    "Edit fields —": "ویرایش فیلدها —",
    "Save fields": "ذخیره فیلدها",
    "Edit fields": "ویرایش فیلدها",
  };

export const COLLECTIONS_ENTRIES_I18N = {
    "All \"{label}\" entries in this collection.": "همه ورودی‌های \"{label}\" در این مجموعه.",
    "New entry": "ورودی جدید",
    "No entries yet in {label}.": "هنوز ورودی‌ای در {label} وجود ندارد.",
    "Edit {label} entry": "ویرایش ورودی {label}",
    "New {label} entry": "ورودی جدید {label}",
    "Update this entry's title, fields, and body.": "عنوان، فیلدها و متن این ورودی را به‌روزرسانی کنید.",
    "Entry title": "عنوان ورودی",
    Publish: "انتشار",
    Unpublish: "لغو انتشار",
  };

export const COLLECTIONS_HOOKS_I18N = {
    "failed to load entries": "بارگذاری ورودی‌ها ناموفق بود",
    "failed to load content types": "بارگذاری انواع محتوا ناموفق بود",
    "failed to load entry": "بارگذاری ورودی ناموفق بود",
    "save failed": "ذخیره ناموفق بود",
    "Fix the invalid JSON before saving.": "قبل از ذخیره، JSON نامعتبر را اصلاح کنید.",
    "Failed to create content type": "ایجاد نوع محتوا ناموفق بود",
    "Key must start with a lowercase letter and contain only lowercase letters, digits, and underscores (max 64 chars).": "کلید باید با یک حرف کوچک شروع شود و فقط شامل حروف کوچک، رقم‌ها و زیرخط باشد (حداکثر ۶۴ نویسه).",
    "Field name must start with a lowercase letter and contain only lowercase letters, digits, and underscores.": "نام فیلد باید با یک حرف کوچک شروع شود و فقط شامل حروف کوچک، رقم‌ها و زیرخط باشد.",
    "Label is required.": "برچسب الزامی است.",
    "At least one field is required.": "حداقل یک فیلد لازم است.",
    "Failed to update fields": "به‌روزرسانی فیلدها ناموفق بود",
  };

export const COLLECTIONS_EMBED_I18N = { Embed: "جای‌گذاری", "Copy embed code": "کپی کد جای‌گذاری", Copied: "کپی شد" };

export const COLLECTIONS_AUDIT_I18N = { "Loading entries…": "در حال بارگیری ورودی‌ها…", 'Unknown content type "{contentTypeKey}".': 'نوع محتوای «{contentTypeKey}» ناشناخته است.', "Entry slug": "نامک ورودی", "Loading entry…": "در حال بارگیری ورودی…", "Entry not found.": "ورودی پیدا نشد.", Formatting: "قالب‌بندی", "Choose only the fields you need to filter or sort by.": "فقط فیلدهای لازم برای فیلتر یا مرتب‌سازی را انتخاب کنید.", "e.g. {example}": "مثلاً {example}", "e.g. Recipe": "مثلاً دستور پخت", "Remove this field from the new content type": "این فیلد را از نوع محتوای جدید حذف کنید", "Remove this field from this content type": "این فیلد را از این نوع محتوا حذف کنید", "Loading content types…": "در حال بارگیری انواع محتوا…" };

export const copy = {
  ...COLLECTIONS_LIST_I18N,
  ...COLLECTIONS_DIALOGS_I18N,
  ...COLLECTIONS_ENTRIES_I18N,
  ...COLLECTIONS_HOOKS_I18N,
  ...COLLECTIONS_AUDIT_I18N,
  ...COLLECTIONS_EMBED_I18N,
};
