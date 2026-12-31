
export const TAXONOMY_SCREEN_I18N = {
    "No taxonomies yet": "هنوز رده‌بندی‌ای وجود ندارد",
    "Copy HTML embed": "کپی کد جاسازی HTML",
    "Copied!": "کپی شد!",
    "Could not copy embed": "کد جاسازی کپی نشد",
    Content: "محتوا",
    "Categories & Tags": "دسته‌بندی‌ها و برچسب‌ها",
    "Organize content with taxonomies and terms — categories, tags, and any custom hierarchy you define.":
      "محتوا را با طبقه‌بندی‌ها و اصطلاحات سازمان‌دهی کنید — دسته‌بندی‌ها، برچسب‌ها و هر سلسله‌مراتب سفارشی که تعریف می‌کنید.",
    "New taxonomy": "طبقه‌بندی جدید",
    "+ Add term": "+ افزودن اصطلاح",
    "New term in {name}": "اصطلاح جدید در {name}",
    "Term name": "نام اصطلاح",
    "(top level)": "(سطح بالا)",
    "Add term": "افزودن اصطلاح",
    Hierarchical: "سلسله‌مراتبی",
    "Create taxonomy": "ایجاد طبقه‌بندی",
  };

export const TAXONOMY_MERGE_I18N = {
    "Merge into another term": "ادغام با اصطلاح دیگر",
    "Choose a term…": "انتخاب اصطلاح…",
    "Planning…": "در حال برنامه‌ریزی…",
    "Plan merge": "برنامه‌ریزی ادغام",
    "This will move {count} overlapping content assignment(s) onto the target term and merge":
      "این کار {count} اختصاص محتوای همپوشان را به اصطلاح مقصد منتقل می‌کند و آن را با",
    "away. Confirming issues a one-time execution token — nothing is merged yet.":
      "ادغام می‌کند. تأیید یک توکن اجرای یک‌بارمصرف صادر می‌کند — هنوز چیزی ادغام نشده است.",
    "Confirming…": "در حال تأیید…",
    "Confirm merge": "تأیید ادغام",
    "Confirmed. Executing merges the terms now — this cannot be undone.":
      "تأیید شد. اجرا هم‌اکنون اصطلاحات را ادغام می‌کند — این کار قابل بازگشت نیست.",
    "Merging…": "در حال ادغام…",
    "Execute merge": "اجرای ادغام",
  };

export const TAXONOMY_DETAIL_I18N = {
    Parent: "والد",
    Version: "نسخه",
    Rename: "تغییر نام",
    "Delete term": "حذف اصطلاح",
    "Delete taxonomy": "حذف طبقه‌بندی",
    "Move to trash?": "به زباله‌دان منتقل شود؟",
    "Move to trash": "انتقال به زباله‌دان",
    'Move "{name}" to trash?': "\"{name}\" به زباله‌دان منتقل شود؟",
    'Move "{name}" and its terms to trash?': "\"{name}\" و اصطلاحات آن به زباله‌دان منتقل شود؟",
    "No terms yet.": "هنوز اصطلاحی وجود ندارد.",
  };

export const TAXONOMY_HOOKS_I18N = {
    "Name is required.": "نام الزامی است.",
    "Failed to create taxonomy": "ایجاد طبقه‌بندی ناموفق بود",
    "Failed to create term": "ایجاد اصطلاح ناموفق بود",
    "Renamed.": "نام تغییر یافت.",
    "Failed to rename term": "تغییر نام اصطلاح ناموفق بود",
    "failed to load taxonomies": "بارگذاری طبقه‌بندی‌ها ناموفق بود",
    "Failed to delete term": "حذف اصطلاح ناموفق بود",
    "Failed to delete taxonomy": "حذف طبقه‌بندی ناموفق بود",
    "Failed to plan the merge": "برنامه‌ریزی ادغام ناموفق بود",
    "Failed to confirm the merge": "تأیید ادغام ناموفق بود",
    "Failed to execute the merge": "اجرای ادغام ناموفق بود",
    "Actions for taxonomy \"{name}\"": "عملیات مربوط به طبقه‌بندی \"{name}\"",
    "Actions for term \"{name}\"": "عملیات مربوط به اصطلاح \"{name}\"",
  };

export const TAXONOMY_TERM_PICKER_REVEAL_I18N = { "See more": "بیشتر ببینید", "Show less": "نمایش کمتر", "Search terms": "جستجوی اصطلاحات" };

export const TAXONOMY_TERM_PICKER_ADD_I18N = { "Type a name, then press Enter": "یک نام بنویسید، سپس Enter را بزنید" };

export const TAXONOMY_TERM_PICKER_I18N = { "Tick the categories and tags that apply, then save.": "دسته‌بندی‌ها و برچسب‌های مرتبط را علامت بزنید، سپس ذخیره کنید.", "Save categories & tags": "ذخیره دسته‌بندی‌ها و برچسب‌ها", "Categories & tags saved.": "دسته‌بندی‌ها و برچسب‌ها ذخیره شد.", "Failed to save categories & tags": "ذخیره دسته‌بندی‌ها و برچسب‌ها ناموفق بود", "Loading categories & tags…": "در حال بارگذاری دسته‌بندی‌ها و برچسب‌ها…", "Failed to load categories & tags": "بارگذاری دسته‌بندی‌ها و برچسب‌ها ناموفق بود" };

export const copy = {
  ...TAXONOMY_SCREEN_I18N,
  ...TAXONOMY_MERGE_I18N,
  ...TAXONOMY_DETAIL_I18N,
  ...TAXONOMY_HOOKS_I18N,
  ...TAXONOMY_TERM_PICKER_I18N,
  ...TAXONOMY_TERM_PICKER_ADD_I18N,
  ...TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
